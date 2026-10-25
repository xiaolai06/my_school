/** Reproducible journal-only amendment. Does not regenerate unrelated contracts. */
import { readFileSync, writeFileSync } from 'node:fs';
const apiPath = 'contracts/api/v1/openapi.json';
const catalogPath = 'contracts/api/v1/operation-catalog.json';
function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new Error(`Invalid contract: ${path}`, { cause: error }); }
}
const api = readJson(apiPath);
const catalog = readJson(catalogPath);
const schemas = api.components.schemas;
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const text = maxLength => ({ type: 'string', minLength: 1, maxLength });
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const array = (items, maxItems = 100) => ({ type: 'array', items, maxItems });
const count = { type: 'integer', minimum: 0 };
const metadata = {
  kind: { type: 'string', enum: ['diary', 'note'], default: 'diary' },
  localTime: nullable({ type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }),
  location: nullable(text(120)), weather: nullable(text(50)), mood: nullable({ ...text(20), description: 'Preset mood code (including good/neutral/low) or a custom mood label; null means not recorded.' }), coverMediaId: nullable(ref('Id')),
};
for (const name of ['JournalCreate', 'JournalPatch', 'JournalEntry']) {
  Object.assign(schemas[name].properties, metadata);
  if (name === 'JournalEntry') schemas[name].required = [...new Set([...schemas[name].required, ...Object.keys(metadata)])];
}
schemas.JournalVersion.properties.snapshot = ref('JournalCreate');
schemas.JournalVersion.required = [...new Set([...schemas.JournalVersion.required, 'snapshot'])];
schemas.JournalPreferences = object({ version: ref('Version'), favoriteTags: { ...array(text(50), 30), uniqueItems: true } });
schemas.JournalPreferencesPatch = object({ expectedVersion: ref('Version'), favoriteTags: { ...array(text(50), 30), uniqueItems: true } });
schemas.JournalOverview = object({
  month: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' }, timezone: { const: 'Asia/Shanghai' },
  diaryCount: count, noteCount: count, recordedDays: count,
  days: array(object({ date: ref('DateOnly'), diaryCount: count, noteCount: count }), 31),
  tags: array(object({ tag: text(50), count }), 100), preferences: ref('JournalPreferences'),
  moods: array(object({ mood: text(20), count }), 100),
  memories: array(ref('JournalEntry'), 10),
  storage: object({ usedBytes: count, quotaBytes: count, maxImageBytes: count }),
});
schemas.JournalMedia = object({
  id: ref('Id'), ownerUserId: ref('Id'), createdAt: ref('UtcTime'), filename: text(255),
  mimeType: { const: 'image/webp' }, sizeBytes: count,
  width: { type: 'integer', minimum: 1, maximum: 2400 }, height: { type: 'integer', minimum: 1, maximum: 2400 },
});
const query = (name, schema) => ({ name, in: 'query', required: false, schema });
const filters = [query('month', schemas.JournalOverview.properties.month), query('date', ref('DateOnly')),
  query('dateFrom', ref('DateOnly')), query('dateTo', ref('DateOnly')),
  query('kind', { type: 'string', enum: ['all', 'diary', 'note'], default: 'all' }), query('tag', text(50)), query('mood', text(20)),
  query('q', { type: 'string', maxLength: 100 }), query('deleted', { type: 'string', enum: ['false', 'true'], default: 'false' })];
const list = api.paths['/api/v1/journal-entries'].get;
list.parameters = [...list.parameters.filter(p => !filters.some(f => f.name === p.name)), ...filters];
list.description = 'Private stable date/localTime/id descending cursor; cursor bound to owner and all filters. Empty query covers all dates. Inclusive dateFrom/dateTo supports cross-month weeks; start must not exceed end. Dates supported: 2000–2100.';
const template = api.paths['/api/v1/journal-entries/{id}'];
function operation(path, method, operationId, dataSchema, requestSchema = null, parameters = []) {
  const base = structuredClone(method === 'get' ? template.get : template.patch);
  base.operationId = operationId; base.summary = operationId;
  base.parameters = [...base.parameters.filter(p => p.in !== 'path'), ...parameters];
  base.responses['200'].content['application/json'].schema = ref(`${operationId}Response`);
  if (requestSchema) base.requestBody.content['application/json'].schema = ref(requestSchema);
  else delete base.requestBody;
  schemas[`${operationId}Response`] = object({ ok: { const: true }, data: ref(dataSchema), meta: ref('ResponseMeta') });
  api.paths[path] ??= {}; api.paths[path][method] = base;
  const row = { operationId, method: method.toUpperCase(), path, module: 'journal', requestSchema, dataSchema, status: 200,
    stage: 'P2', exposure: 'public', implementation: 'implemented', idempotency: method === 'get' ? 'not_required' : 'required', authorization: 'owner only, default private' };
  const index = catalog.findIndex(item => item.operationId === operationId);
  if (index >= 0) catalog[index] = row; else catalog.push(row);
}
operation('/api/v1/journal-overview', 'get', 'journalOverviewGet', 'JournalOverview', null, [query('month', schemas.JournalOverview.properties.month)]);
operation('/api/v1/journal-preferences', 'get', 'journalPreferencesGet', 'JournalPreferences');
operation('/api/v1/journal-preferences', 'patch', 'journalPreferencesUpdate', 'JournalPreferences', 'JournalPreferencesPatch');
const idParam = { name: 'id', in: 'path', required: true, schema: ref('Id') };
operation('/api/v1/journal-media/{id}', 'get', 'journalMediaGet', 'JournalMedia', null, [idParam]);
operation('/api/v1/journal-media/{id}/content', 'get', 'journalMediaContentGet', 'JournalMedia', null, [idParam]);
api.paths['/api/v1/journal-media/{id}/content'].get.responses['200'].content = { 'image/webp': { schema: { type: 'string', format: 'binary' } } };
catalog.find(row => row.operationId === 'journalMediaContentGet').dataSchema = null;
api.paths['/api/v1/journal-media/{id}/content'].get.description = 'Bearer-authenticated private image bytes. No public/static image URL. EXIF stripped, decoded and normalized to WebP.';
for (const row of catalog.filter(row => row.module === 'journal')) {
  const op = api.paths[row.path][row.method.toLowerCase()];
  op['x-implementation'] = row.implementation = 'implemented';
  op['x-implementation-evidence'] = 'apps/server/src/modules/journal/journal.test.ts';
}
for (const path of ['/api/v1/uploads', '/api/v1/uploads/{id}', '/api/v1/uploads/{id}/content', '/api/v1/uploads/{id}/complete']) {
  for (const op of Object.values(api.paths[path])) {
    op.description = 'Journal implementation only: purpose=journal_attachment, personal scope, JPEG/PNG/WebP <=8MiB, <=24MP, static image; other purposes remain planned. Reserve -> exact hash binary PUT -> CAS complete; ready upload id is journal mediaId. 24h expiry before first reference; 500MiB private owner quota.';
    op['x-implementation-scope'] = 'journal_attachment';
  }
}
api.info['x-journal-revision'] = '2026-10-03: custom moods, mood filtering and owner-scoped mood counts; existing mood codes remain supported';
writeFileSync(apiPath, JSON.stringify(api, null, 2) + '\n');
writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n');
const casesPath = 'contracts/examples/cases.json';
const cases = readJson(casesPath);
const sample = { journalDate: '2026-10-02', title: '图书馆的一天', content: '# 今天\n- [x] 完成实验', format: 'markdown', kind: 'diary', localTime: '18:30', location: '图书馆', weather: '晴', tags: ['学习', '自定义标签'], mood: 'good', mediaIds: [], coverMediaId: null };
const examples = [
  { id: 'journal-metadata-create', schemaRef: 'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/JournalCreate', expectedValid: true, value: sample, operationId: 'journalsCreate' },
  { id: 'journal-invalid-time', schemaRef: 'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/JournalCreate', expectedValid: false, value: { ...sample, localTime: '25:00' } },
  { id: 'journal-note-create', schemaRef: 'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/JournalCreate', expectedValid: true, value: { ...sample, kind: 'note', title: '' } },
  { id: 'journal-custom-mood', schemaRef: 'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/JournalCreate', expectedValid: true, value: { ...sample, mood: '有点想家' } },
  { id: 'journal-mood-too-long', schemaRef: 'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/JournalCreate', expectedValid: false, value: { ...sample, mood: '心'.repeat(21) } },
];
for (const example of examples) { const index = cases.cases.findIndex(c => c.id === example.id); if (index >= 0) cases.cases[index] = example; else cases.cases.push(example); }
writeFileSync(casesPath, JSON.stringify(cases, null, 2) + '\n');
// Human documentation is maintained in the root README.
console.log("Journal contract amendment applied; unrelated operations preserved.");
