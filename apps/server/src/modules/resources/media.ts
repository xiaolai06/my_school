import { createHash, randomUUID } from 'node:crypto';
import { RESOURCE_MAX_IMAGE_BYTES, RESOURCE_IMAGE_QUOTA_BYTES, type ResourceImage, type ResourceImageUpload, type ResourceImageUploadInput } from '@orulink/shared';
import type { DatabaseAccess } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';
import { normalizeJournalImage } from '../journal/media.js';

interface ImageRow {
  id: string; owner_id: string; version: number; state: 'reserved' | 'uploaded' | 'ready' | 'consumed';
  created_at: string; updated_at: string; expires_at: string; filename: string; mime_type: string;
  size_bytes: number; sha256: string; bytes: Uint8Array | null; image_dto: string | null;
}
/** Same verified raster decoder as journal: full decode, no SVG/animation, strips EXIF/GPS. */
export class ResourceImageService {
  constructor(readonly db: DatabaseAccess, readonly now: () => number = Date.now) {}
  private timestamp() { return new Date(this.now()).toISOString(); }
  private row(owner: string, id: string): ImageRow {
    const row = this.db.queryOne<ImageRow>('SELECT * FROM resource_image_uploads WHERE owner_id=? AND id=?', owner, id);
    if (!row) throw new ApiError('NOT_FOUND');
    return row;
  }
  private live(row: ImageRow) {
    if (row.state !== 'consumed' && row.expires_at <= this.timestamp()) throw new ApiError('NOT_FOUND', { message: '展示图片上传已过期，请重新选择' });
  }
  getUpload(owner: string, id: string): ResourceImageUpload {
    const row = this.row(owner, id);
    return { id, ownerUserId: owner, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at,
      state: row.state !== 'consumed' && row.expires_at <= this.timestamp() ? 'expired' : row.state,
      sizeBytes: row.size_bytes, sha256: row.sha256, expiresAt: row.expires_at, contentUrl: `/api/v1/resource-image-uploads/${id}/content`, maxBytes: RESOURCE_MAX_IMAGE_BYTES };
  }
  private used(owner: string): number {
    return this.db.queryOne<{ total: number }>('SELECT COALESCE(SUM(MAX(size_bytes,COALESCE(length(bytes),0))),0) AS total FROM resource_image_uploads WHERE owner_id=?', owner)?.total ?? 0;
  }
  reserve(owner: string, input: ResourceImageUploadInput): ResourceImageUpload {
    return this.db.withTransaction(() => {
      if (this.used(owner) + input.sizeBytes > RESOURCE_IMAGE_QUOTA_BYTES) throw new ApiError('STORAGE_QUOTA_EXCEEDED', { message: '展示图片空间已满（128 MB），请移除不需要的图片' });
      const id = `rimg_${randomUUID()}`, at = this.timestamp();
      this.db.execute(`INSERT INTO resource_image_uploads(id,owner_id,state,created_at,updated_at,expires_at,filename,mime_type,size_bytes,sha256)
        VALUES (?,?,'reserved',?,?,?,?,?,?,?)`, id, owner, at, at, new Date(this.now() + 86400000).toISOString(), input.filename, input.mimeType, input.sizeBytes, input.sha256);
      return this.getUpload(owner, id);
    });
  }
  async put(owner: string, id: string, bytes: Buffer, hash: string, reauthorize: () => void): Promise<ResourceImageUpload> {
    reauthorize();
    const initial = this.row(owner, id); this.live(initial);
    if (!Buffer.isBuffer(bytes) || bytes.length !== initial.size_bytes || hash !== initial.sha256 || createHash('sha256').update(bytes).digest('hex') !== initial.sha256) throw new ApiError('MEDIA_INVALID', { message: '图片字节大小或 SHA-256 与预留信息不一致' });
    if (initial.state !== 'reserved') return this.getUpload(owner, id);
    const image = await normalizeJournalImage(bytes, initial.mime_type);
    reauthorize(); // Logout/revocation while decoding cannot finish this upload.
    return this.db.withTransaction(() => {
      const current = this.row(owner, id); this.live(current);
      if (current.state !== 'reserved') return this.getUpload(owner, id);
      if (this.used(owner) + Math.max(0, image.bytes.length - current.size_bytes) > RESOURCE_IMAGE_QUOTA_BYTES) throw new ApiError('STORAGE_QUOTA_EXCEEDED');
      const dto: ResourceImage = { id, ownerUserId: owner, createdAt: current.created_at, filename: current.filename, mimeType: 'image/webp', sizeBytes: image.bytes.length, width: image.width, height: image.height };
      this.db.execute("UPDATE resource_image_uploads SET state='uploaded',version=version+1,updated_at=?,bytes=?,image_dto=? WHERE id=? AND owner_id=? AND state='reserved'", this.timestamp(), image.bytes, JSON.stringify(dto), id, owner);
      return this.getUpload(owner, id);
    });
  }
  complete(owner: string, id: string, expectedVersion: number): ResourceImageUpload {
    const row = this.row(owner, id); this.live(row);
    if (row.version !== expectedVersion) throw new ApiError('VERSION_CONFLICT');
    if (!row.bytes || !row.image_dto || row.state === 'reserved') throw new ApiError('MEDIA_INVALID', { message: '展示图片尚未上传或未通过校验' });
    if (row.state === 'uploaded') this.db.execute("UPDATE resource_image_uploads SET state='ready',version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?", this.timestamp(), owner, id, expectedVersion);
    return this.getUpload(owner, id);
  }
  check(owner: string, id: string): void {
    const row = this.row(owner, id); this.live(row);
    if (!['ready', 'consumed'].includes(row.state) || !row.bytes || !row.image_dto) throw new ApiError('MEDIA_INVALID', { message: '只能引用已经完成上传的本人展示图片' });
  }
  replaceReferences(owner: string, entityId: string, ids: string[]): void {
    const previous = this.db.getDb().prepare('SELECT image_id FROM resource_image_refs WHERE entity_id=?').all(entityId) as { image_id: string }[];
    for (const id of ids) this.check(owner, id);
    this.db.execute('DELETE FROM resource_image_refs WHERE entity_id=?', entityId);
    for (const id of ids) {
      this.db.execute('INSERT INTO resource_image_refs VALUES (?,?)', entityId, id);
      this.db.execute("UPDATE resource_image_uploads SET state='consumed',version=version+1,updated_at=? WHERE id=? AND owner_id=? AND state='ready'", this.timestamp(), id, owner);
    }
    // No obsolete-version copies: after the last reference is removed, delete the image bytes.
    for (const { image_id: id } of previous) this.db.execute('DELETE FROM resource_image_uploads WHERE owner_id=? AND id=? AND NOT EXISTS(SELECT 1 FROM resource_image_refs WHERE image_id=?)', owner, id, id);
  }
  private readable(owner: string, id: string): ImageRow {
    const row = this.row(owner, id); this.live(row);
    if (!['ready', 'consumed'].includes(row.state) || !row.bytes || !row.image_dto) throw new ApiError('NOT_FOUND');
    if (row.state === 'consumed' && !this.db.queryOne('SELECT image_id FROM resource_image_refs r JOIN resource_records e ON e.id=r.entity_id WHERE r.image_id=? AND e.owner_id=?', id, owner)) throw new ApiError('NOT_FOUND');
    return row;
  }
  get(owner: string, id: string): ResourceImage {
    try { return JSON.parse(this.readable(owner, id).image_dto as string) as ResourceImage; }
    catch (error) { if (error instanceof ApiError) throw error; throw new ApiError('INTERNAL_ERROR'); }
  }
  content(owner: string, id: string): Buffer { return Buffer.from(this.readable(owner, id).bytes as Uint8Array); }
  purge(owner: string): void {
    this.db.execute('DELETE FROM resource_image_uploads WHERE owner_id=? AND expires_at<=? AND NOT EXISTS(SELECT 1 FROM resource_image_refs WHERE image_id=resource_image_uploads.id)', owner, this.timestamp());
    this.db.execute('DELETE FROM resource_idempotency WHERE owner_id=? AND created_at<=?', owner, new Date(this.now() - 7 * 86400000).toISOString());
  }
}
