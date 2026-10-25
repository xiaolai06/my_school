// Add the bounded manual controls and setup permission projection, preserving other modules.
import { readFileSync, writeFileSync } from 'node:fs';
import { commandInputSchema } from '../packages/shared/dist/index.js';

const path = 'contracts/api/v1/openapi.json';
const api = JSON.parse(readFileSync(path, 'utf8'));
const schemas = api.components.schemas;
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
for (const name of ['CommandInput', 'CommandDispatch']) {
  const choices = schemas[name].oneOf;
  const base = choices.find(value => value.properties.type.const === 'behavior.play');
  for (const type of ['motion.play', 'expression.set']) {
    const input = commandInputSchema.options.find(value => value.shape.type.value === type);
    const preset = input.shape.payload.shape.preset.options;
    const shape = structuredClone(base);
    shape.properties.type = { const: type };
    shape.properties.payload = object({ preset: { type: 'string', enum: preset }, ...(type === 'motion.play' ? { repeat: { const: 1 },amplitude:{type:'string',enum:['gentle','normal','wide'],default:'normal'} } : {}) });
    if(type==='motion.play')shape.properties.payload.required=['preset','repeat'];
    const index = choices.findIndex(value => value.properties.type.const === type);
    if (index === -1) choices.push(shape); else choices[index] = shape;
  }
}
for (const schema of Object.values(schemas)) {
  const kinds = schema?.properties?.type?.enum;
  if (kinds?.includes('behavior.play')) for (const type of ['motion.play', 'expression.set']) if (!kinds.includes(type)) kinds.push(type);
}
schemas.DeviceStatus.properties.management = object({ canPair: { type: 'boolean' }, canManageApplication: { type: 'boolean' }, canGrant: { type: 'boolean' } });
schemas.DeviceStatus.properties.management.description = 'Trusted backend device-admin permissions; independent of control grants. Older responses may omit this projection.';
schemas.DeviceCommand.properties.actionLabel = { type: 'string', maxLength: 40, description: 'Server-selected label for a bounded manual preset; never supplied as arbitrary SDK code.' };
schemas.DeviceOperationsList = object({ items: { type: 'array', items: ref('DeviceOperation'), maxItems: 10 }, nextCursor: { type: 'null' }, hasMore: { const: false } });
schemas.DeviceOperationsListResponse = object({ ok: { const: true }, data: ref('DeviceOperationsList'), meta: ref('ResponseMeta') });
api.paths['/api/v1/device-operations'] = { get: {
  operationId: 'deviceOperationsList', tags: api.paths['/api/v1/device-operations/{id}'].get.tags, security: [{ BearerAuth: [] }],
  summary: 'Recover the current account’s recent pairing and application operations without replaying them',
  responses: { '200': { description: 'Recent owned operations', content: { 'application/json': { schema: ref('DeviceOperationsListResponse') } } } },
  'x-implementation': 'implemented',
  'x-stage': 'P1', 'x-exposure': 'none', 'x-idempotency': 'not_required', 'x-authorization': 'Active account; returns only owned setup operations.',
} };
for (const route of ['/api/v1/devices/pairings', '/api/v1/device-operations/{id}', '/api/v1/device-operations/{id}/cancel', '/api/v1/devices/application/start', '/api/v1/devices/application/stop', '/api/v1/devices/commands']) {
  for (const operation of Object.values(api.paths[route] ?? {})) operation['x-implementation'] = 'implemented';
}
writeFileSync(path, JSON.stringify(api, null, 2) + '\n');
const catalogPath = 'contracts/api/v1/operation-catalog.json';
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
for (const [route, methods] of Object.entries(api.paths)) for (const [method, operation] of Object.entries(methods)) {
  if (!['/api/v1/device-operations','/api/v1/devices/pairings','/api/v1/device-operations/{id}','/api/v1/device-operations/{id}/cancel','/api/v1/devices/application/start','/api/v1/devices/application/stop','/api/v1/devices/commands'].includes(route)) continue;
  const row = { operationId: operation.operationId, method: method.toUpperCase(), path: route, module: operation.tags?.[0],
    requestSchema: operation.requestBody?.content?.['application/json']?.schema?.$ref?.split('/').at(-1) ?? null,
    dataSchema: route === '/api/v1/device-operations' ? 'DeviceOperationsList' : route === '/api/v1/devices/commands' ? 'DeviceCommand' : 'DeviceOperation',
    status: Number(Object.keys(operation.responses).find(value => /^2/.test(value))), stage: operation['x-stage'], exposure: operation['x-exposure'] ?? 'none', implementation: operation['x-implementation'], idempotency: operation['x-idempotency'], authorization: operation['x-authorization'] };
  const index = catalog.findIndex(value => value.operationId === row.operationId);
  if (index === -1) catalog.push(row); else catalog[index] = row;
}
writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n');
console.log('Synchronized bounded manual controls and device setup contracts.');
