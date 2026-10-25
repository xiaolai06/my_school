// Recovery evidence is separate from an old command's execution outcome.
import { readFileSync, writeFileSync } from 'node:fs';

const path = 'contracts/api/v1/openapi.json';
const api = JSON.parse(readFileSync(path, 'utf8'));
const schemas = api.components.schemas;
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
schemas.CommandResourceRelease = object({
  commandId: ref('Id'), connectionEpoch: ref('Id'), previousWorkerGeneration: ref('Id'), workerGeneration: ref('Id'),
  state: { const: 'released' }, source: { type: 'string', enum: ['confirmed_sdk_stop', 'confirmed_worker_terminal', 'simulated_reset'] },
  observedAt: ref('UtcTime'),
});
schemas.CommandResourceReleaseQueryInput = object({
  deviceSessionId: ref('Id'), connectionEpoch: ref('Id'), workerGeneration: ref('Id'),
  commandIds: { type: 'array', items: ref('Id'), minItems: 1, maxItems: 100, uniqueItems: true },
});
schemas.CommandResourceReleaseBatch = object({
  deviceSessionId: ref('Id'), connectionEpoch: ref('Id'), workerGeneration: ref('Id'),
  items: { type: 'array', items: ref('CommandResourceRelease'), maxItems: 100 },
});
schemas.DeviceCommand.properties.resourceRelease = {
  ...ref('CommandResourceRelease'), description: 'Confirmed lease release after an Application change; does not claim the old action succeeded.',
};
schemas.WorkerSnapshot.properties.lastError = {
  anyOf: [object({ code: { type: 'string', maxLength: 80 }, message: { type: 'string', maxLength: 500 } }), { type: 'null' }],
};
const operation = {
  operationId: 'connectorCommandResourceReleases', tags: ['robot-transport'],
  summary: 'Read persisted cleanup evidence for earlier Application commands on the current connection',
  security: [{ BackendToConnector: [] }],
  requestBody: { required: true, content: { 'application/json': { schema: ref('CommandResourceReleaseQueryInput') } } },
  responses: { '200': { description: 'Fresh connection and worker identity with bounded release evidence', content: { 'application/json': { schema: ref('CommandResourceReleaseBatch') } } } },
  'x-implementation': 'implemented', 'x-stage': 'P1', 'x-exposure': 'none', 'x-idempotency': 'not_required',
  'x-authorization': 'Authenticated backend ingress; exact current device session, connection epoch and worker generation.',
};
api.paths['/internal/command-resource-releases'] = { post: operation };
writeFileSync(path, JSON.stringify(api, null, 2) + '\n');
const catalogPath = 'contracts/api/v1/operation-catalog.json';
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
const row = { operationId: operation.operationId, method: 'POST', path: '/internal/command-resource-releases', module: 'robot-transport',
  requestSchema: 'CommandResourceReleaseQueryInput', dataSchema: 'CommandResourceReleaseBatch', status: 200, stage: 'P1', exposure: 'none',
  implementation: 'implemented', idempotency: 'not_required', authorization: operation['x-authorization'] };
const index = catalog.findIndex(value => value.operationId === row.operationId);
if (index === -1) catalog.push(row); else catalog[index] = row;
writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n');
console.log('Synchronized robot resource recovery contracts.');
