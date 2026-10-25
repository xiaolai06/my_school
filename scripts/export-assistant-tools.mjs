/** Export documentation from the registered schemas. Never invokes business tools or model providers. */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ASSISTANT_MODULES } from '../packages/shared/src/index.ts';
import { openDatabase, createDatabaseAccess } from '../apps/server/src/db/index.ts';
import { AssistantService } from '../apps/server/src/modules/assistant/service.ts';

// An empty transient schema connection supplies constructor dependencies only.
// The default connection is lazy and never opened; account data and keys are not read.
const connection = openDatabase(':memory:');
try {
  const service = new AssistantService(createDatabaseAccess(connection), { startSchedulers: false });
  const tools = service.registry.infos(new Set(ASSISTANT_MODULES));
  const modules = Object.fromEntries(ASSISTANT_MODULES.map(module => [module, tools.filter(tool => tool.module === module).length]));
  const catalog = {
    catalogVersion: 1,
    generatedAt: new Date().toISOString(),
    status: 'registered_source_schema',
    note: 'Schema inventory only. Runtime availability comes from authenticated GET /api/v1/assistant/tools. Load authorized groups, not this entire inventory, into a model request. No model or business operation is executed by this exporter.',
    count: tools.length,
    modules,
    tools: tools.map(({ available, unavailableReason, ...tool }) => ({
      ...tool,
      confirmation: tool.mode === 'draft' ? 'human_interface_only' : service.registry.get(tool.name).directAllowed?'personal_direct_shared_requires_confirmation':'none',
      execution: tool.name.startsWith('actions.undo')?'compensating_database_transaction':service.registry.get(tool.name).effects==='device'?'independent_device_command':tool.mode==='action'?'direct_personal_write_or_confirmed_shared_write':tool.name==='actions.revise_draft'?'draft_revision_only':tool.name.startsWith('work.')?'conversation_plan_only':tool.mode !== 'draft' ? 'read_only' : 'confirmed_database_transaction',
    })),
  };
  const folder = resolve(import.meta.dirname, '../contracts/assistant/v1');
  mkdirSync(folder, { recursive: true });
  writeFileSync(resolve(folder, 'tools.registered.json'), JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ artifact: 'contracts/assistant/v1/tools.registered.json', count: tools.length, modules }));
} finally {
  connection.close();
}
