import { randomUUID, createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  JOURNAL_MAX_IMAGE_BYTES, JOURNAL_QUOTA_BYTES, journalUploadSchema,
  type JournalMedia, type JournalUpload, type JournalUploadInput,
} from '@orulink/shared';
import type { DatabaseAccess } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';

interface UploadRow {
  id: string; owner_id: string; version: number; state: 'reserved' | 'uploaded' | 'ready' | 'consumed';
  created_at: string; updated_at: string; expires_at: string; filename: string; mime_type: string;
  size_bytes: number; sha256: string; bytes: Uint8Array | null; media_dto: string | null;
}
const invalid = (message: string): never => { throw new ApiError('MEDIA_INVALID', { message }); };
const stamp = (row: UploadRow, now: number): JournalUpload => ({
  id: row.id, version: row.version, ownerUserId: row.owner_id, purpose: 'journal_attachment',
  createdAt: row.created_at, updatedAt: row.updated_at,
  state: row.state !== 'consumed' && row.expires_at <= new Date(now).toISOString() ? 'expired' : row.state,
  sizeBytes: row.size_bytes, sha256: row.sha256, expiresAt: row.expires_at,
  contentUrl: `/api/v1/uploads/${row.id}/content`, maxBytes: JOURNAL_MAX_IMAGE_BYTES,
});

/** Decode (not just magic bytes), reject animation and strip all EXIF/GPS metadata. */
export async function normalizeJournalImage(bytes: Buffer, mimeType: string): Promise<{ bytes: Buffer; width: number; height: number }> {
  if (bytes.length > JOURNAL_MAX_IMAGE_BYTES) throw new ApiError('UPLOAD_TOO_LARGE');
  try {
    const signatures: Record<string, boolean> = {
      'image/jpeg': bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
      'image/png': bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      'image/webp': bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP',
    };
    const magicMatches = Object.hasOwn(signatures, mimeType) && signatures[mimeType];
    if (!magicMatches) invalid('图片魔数与声明类型不一致；SVG、HTML 和其他文件不会进入解码器');
    const image = sharp(bytes, { limitInputPixels: 24_000_000, failOn: 'warning', animated: false });
    const meta = await image.metadata();
    const expected = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' }[mimeType];
    if (!expected || meta.format !== expected || !meta.width || !meta.height || meta.width * meta.height > 24_000_000 || (meta.pages ?? 1) > 1) invalid('只支持 2400 万像素以内的静态 JPEG、PNG、WebP 图片');
    const output = await image.rotate().resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer({ resolveWithObject: true });
    if (output.data.length > JOURNAL_MAX_IMAGE_BYTES) throw new ApiError('UPLOAD_TOO_LARGE');
    return { bytes: output.data, width: output.info.width, height: output.info.height };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    return invalid('图片无法完整解码，请重新选择有效图片');
  }
}

export class JournalMediaService {
  constructor(readonly db: DatabaseAccess, readonly now: () => number = Date.now) {}
  private row(owner: string, id: string): UploadRow {
    const row = this.db.queryOne<UploadRow>('SELECT * FROM journal_uploads WHERE id=? AND owner_id=?', id, owner);
    if (!row) throw new ApiError('NOT_FOUND');
    return row;
  }
  storage(owner: string) {
    const used = this.db.queryOne<{ total: number }>('SELECT COALESCE(SUM(MAX(size_bytes, COALESCE(length(bytes),0))),0) AS total FROM journal_uploads WHERE owner_id=?', owner)?.total ?? 0;
    return { usedBytes: used, quotaBytes: JOURNAL_QUOTA_BYTES, maxImageBytes: JOURNAL_MAX_IMAGE_BYTES };
  }
  reserve(owner: string, input: JournalUploadInput): JournalUpload {
    const result = journalUploadSchema.safeParse(input);
    if (!result.success) throw new ApiError('VALIDATION_FAILED', { status: 422, message: result.error.issues[0]?.message });
    return this.db.withTransaction(() => {
      if (this.storage(owner).usedBytes + input.sizeBytes > JOURNAL_QUOTA_BYTES) throw new ApiError('STORAGE_QUOTA_EXCEEDED');
      if (input.targetId && !this.db.queryOne('SELECT id FROM journal_entries WHERE id=? AND owner_id=? AND deleted_at IS NULL', input.targetId, owner)) throw new ApiError('NOT_FOUND');
      const id = `jimg_${randomUUID()}`; const now = new Date(this.now()).toISOString();
      const expires = new Date(this.now() + 86_400_000).toISOString();
      this.db.execute(`INSERT INTO journal_uploads(id,owner_id,state,created_at,updated_at,expires_at,filename,mime_type,size_bytes,sha256)
        VALUES (?,?,'reserved',?,?,?,?,?,?,?)`, id, owner, now, now, expires, input.filename, input.mimeType, input.sizeBytes, input.sha256);
      return this.getUpload(owner, id);
    });
  }
  getUpload(owner: string, id: string): JournalUpload { return stamp(this.row(owner, id), this.now()); }
  private live(row: UploadRow): void {
    if (row.state !== 'consumed' && row.expires_at <= new Date(this.now()).toISOString()) throw new ApiError('NOT_FOUND', { message: '图片上传已过期，请重新上传' });
  }
  async put(owner: string, id: string, bytes: Buffer, sha256: string, reauthorize: () => void = () => {}): Promise<JournalUpload> {
    reauthorize(); // Recheck after transport, including completed-upload retries.
    const initial = this.row(owner, id); this.live(initial);
    if (!Buffer.isBuffer(bytes) || bytes.length !== initial.size_bytes || sha256 !== initial.sha256 || createHash('sha256').update(bytes).digest('hex') !== initial.sha256) invalid('上传大小或 SHA-256 与预留信息不一致');
    if (initial.state !== 'reserved') return stamp(initial, this.now()); // Same upload/hash is the binary retry key.
    const image = await normalizeJournalImage(bytes, initial.mime_type);
    reauthorize(); // A session revoked while decoding cannot finish a write.
    return this.db.withTransaction(() => {
      const current = this.row(owner, id); this.live(current);
      if (current.state !== 'reserved') return stamp(current, this.now());
      const extra = Math.max(0, image.bytes.length - current.size_bytes);
      if (this.storage(owner).usedBytes + extra > JOURNAL_QUOTA_BYTES) throw new ApiError('STORAGE_QUOTA_EXCEEDED');
      const media: JournalMedia = { id, ownerUserId: owner, createdAt: current.created_at, filename: current.filename,
        mimeType: 'image/webp', sizeBytes: image.bytes.length, width: image.width, height: image.height };
      this.db.execute(`UPDATE journal_uploads SET state='uploaded',version=version+1,updated_at=?,bytes=?,media_dto=? WHERE id=? AND owner_id=? AND state='reserved'`,
        new Date(this.now()).toISOString(), image.bytes, JSON.stringify(media), id, owner);
      return this.getUpload(owner, id);
    });
  }
  complete(owner: string, id: string, expectedVersion: number): JournalUpload {
    return this.db.withTransaction(() => {
      const row = this.row(owner, id); this.live(row);
      if (row.version !== expectedVersion) throw new ApiError('VERSION_CONFLICT');
      if (row.state === 'reserved' || !row.bytes || !row.media_dto) invalid('图片字节尚未校验成功');
      if (row.state === 'uploaded') this.db.execute("UPDATE journal_uploads SET state='ready',version=version+1,updated_at=? WHERE id=? AND owner_id=?", new Date(this.now()).toISOString(), id, owner);
      return this.getUpload(owner, id);
    });
  }
  checkReference(owner: string, id: string): void {
    const row = this.row(owner, id); this.live(row);
    if (!['ready', 'consumed'].includes(row.state) || !row.bytes || !row.media_dto) invalid('日记只能引用已经完成上传的本人图片');
  }
  reference(owner: string, journalId: string, version: number, ids: string[]): void {
    for (const id of ids) {
      this.checkReference(owner, id);
      this.db.execute('INSERT INTO journal_media_refs VALUES (?,?,?)', journalId, version, id);
      this.db.execute("UPDATE journal_uploads SET state='consumed',version=version+1,updated_at=? WHERE id=? AND owner_id=? AND state='ready'", new Date(this.now()).toISOString(), id, owner);
    }
  }
  private readable(owner: string, id: string): UploadRow {
    const row = this.row(owner, id);
    const activeRef = this.db.queryOne(`SELECT r.media_id FROM journal_media_refs r JOIN journal_entries j ON j.id=r.journal_id
      WHERE r.media_id=? AND j.owner_id=? AND j.deleted_at IS NULL LIMIT 1`, id, owner);
    if (!activeRef) {
      this.live(row);
      // Consumed images with only deleted entry references are not downloadable from trash.
      if (row.state !== 'ready') throw new ApiError('NOT_FOUND');
    }
    if (!row.media_dto || !row.bytes) throw new ApiError('NOT_FOUND');
    return row;
  }
  get(owner: string, id: string): JournalMedia {
    const row = this.readable(owner, id);
    try { return JSON.parse(row.media_dto as string) as JournalMedia; }
    catch { throw new ApiError('INTERNAL_ERROR'); }
  }
  content(owner: string, id: string): Buffer { return Buffer.from(this.readable(owner, id).bytes as Uint8Array); }
  /** Lazy owner-scoped GC: 30-day trash, 24h unattached uploads; history references protect files. */
  purge(owner: string): void {
    this.db.withTransaction(() => {
      this.db.execute('DELETE FROM journal_entries WHERE owner_id=? AND deleted_at IS NOT NULL AND deleted_at<=?', owner, new Date(this.now() - 30 * 86_400_000).toISOString());
      this.db.execute(`DELETE FROM journal_uploads WHERE owner_id=? AND expires_at<=? AND NOT EXISTS
        (SELECT 1 FROM journal_media_refs r WHERE r.media_id=journal_uploads.id)`, owner, new Date(this.now()).toISOString());
      this.db.execute('DELETE FROM journal_idempotency WHERE owner_id=? AND created_at<=?', owner, new Date(this.now() - 7 * 86_400_000).toISOString());
    });
  }
}
