/** Add tagged, fictional records using the same journal/media services as HTTP. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { journalCreateSchema } from '@orulink/shared';

export async function seedJournalShowcase(service, owner) {
  if (!service.db.queryOne('SELECT id FROM users WHERE id=?', owner)) throw new Error('Owner does not exist');
  const fixtures = JSON.parse(readFileSync(new URL('./fixtures/journal-showcase.json', import.meta.url), 'utf8'));
  // Validate the whole file before the first database write.
  const inputs = fixtures.map(({ key, photoScene, ...input }) => ({ key, photoScene, input: journalCreateSchema.parse(input) }));
  let created = 0; let skipped = 0; let enriched = 0;
  for (const { key, photoScene, input } of inputs) {
    const operation = 'showcase-entry-v1'; const idempotency = `showcase_v1_${key}`;
    const imported = service.db.queryOne('SELECT response FROM journal_idempotency WHERE owner_id=? AND operation=? AND key=?', owner, operation, idempotency);
    const current = imported ? service.get(owner, JSON.parse(imported.response).id) : null;
    if (current && (!photoScene || current.mediaIds.length || current.version !== 1 || current.deletedAt || !current.tags.includes('示例存档'))) { skipped++; continue; }
    if (photoScene) {
      const filename = photoScene === 'library' ? 'library.webp' : 'lake.webp';
      const bytes = readFileSync(new URL(`./fixtures/journal-images/${filename}`, import.meta.url));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const mediaInput = { purpose: 'journal_attachment', filename: `sample-${key}.webp`, mimeType: 'image/webp', sizeBytes: bytes.length, sha256,
        scope: { kind: 'personal', organizationId: null }, targetId: null };
      const reserved = service.write(owner, `showcase_photo_${key}`, 'showcase-photo-v1', mediaInput, () => service.media.reserve(owner, mediaInput));
      const uploaded = await service.media.put(owner, reserved.id, bytes, sha256);
      const ready = service.media.complete(owner, reserved.id, uploaded.version);
      input.mediaIds = [ready.id]; input.coverMediaId = ready.id;
    }
    if (current) {
      const cover = { expectedVersion: current.version, mediaIds: input.mediaIds, coverMediaId: input.coverMediaId };
      service.write(owner, `showcase_cover_${key}`, 'showcase-cover-v1', cover, () => service.update(owner, current.id, cover)); enriched++;
    } else { service.write(owner, idempotency, operation, input, () => service.create(owner, input)); created++; }
  }
  return { created, skipped, enriched, total: inputs.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const owner = process.argv[process.argv.indexOf('--owner') + 1];
  if (!process.argv.includes('--owner') || !owner) throw new Error('Usage: node --import tsx scripts/seed-journal-showcase.mjs --owner EXISTING_USER_ID');
  const [{ JournalService }, { closeDb }, { config }] = await Promise.all([
    import('../apps/server/src/modules/journal/service.ts'), import('../apps/server/src/db/index.ts'), import('../apps/server/src/env.ts'),
  ]);
  if (config.isProduction) throw new Error('Showcase fixtures are for a local development database.');
  try { console.log(JSON.stringify(await seedJournalShowcase(new JournalService(), owner))); }
  finally { closeDb(); }
}
