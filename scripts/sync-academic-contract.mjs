// Merge the academic module's additive v1.1 fields/routes into the canonical OpenAPI.
// This script preserves unrelated modules and regenerates the operation catalogue.
import { readFileSync, writeFileSync } from 'node:fs';
const path = 'contracts/api/v1/openapi.json';
let spec;
try { spec = JSON.parse(readFileSync(path, 'utf8')); } catch (error) { throw new Error('Cannot read canonical OpenAPI JSON', { cause: error }); }
const schemas = spec.components.schemas;
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const string = maxLength => ({ type: 'string', maxLength });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const base = { id: ref('Id'), version: ref('Version'), createdAt: ref('UtcTime'), updatedAt: ref('UtcTime') };
const array = (items, maxItems = 100) => ({ type: 'array', items, maxItems });
for (const name of ['Project','ProjectCreate','ProjectPatch']) {
  schemas[name].properties.tags = array({ ...string(30), minLength: 1 }, 12);
  schemas[name].properties.memberIds = { ...array(ref('Id')), uniqueItems: true };
}
for (const name of ['CourseCreate','CoursePatch']) schemas[name].properties.rules = array(ref('CourseRuleCreate'), 20);
for (const field of ['teacherNote','location']) { schemas.CourseCreate.properties[field].minLength = 1; if (!schemas.CourseCreate.required.includes(field)) schemas.CourseCreate.required.push(field); }
for (const name of ['ProjectCreate','TaskCreate']) { schemas[name].required = schemas[name].required.filter(field => field !== 'scope'); schemas[name].properties.scope = { ...ref('Scope'), default: { kind: 'personal', organizationId: null } }; }
for (const name of ['Task','TaskCreate','TaskPatch']) schemas[name].properties.kind = { type: 'string', enum: ['task','project_task','assignment','exam'], ...(name === 'TaskCreate' ? { default: 'task' } : {}) };
schemas.AcademicPerson = object({ id: ref('Id'), name: { ...string(150), minLength: 1 }, avatarUrl: { type: ['string','null'] }, organizationIds: array(ref('Id')) });
schemas.Invitation.properties.organizationName = { ...string(150), minLength: 1 };
schemas.ContactCreate = object({ identifier: { ...string(200), minLength: 1 } });
schemas.Contact = object({ ...base, requesterUserId: ref('Id'), recipientUserId: ref('Id'), state: { type: 'string', enum: ['pending','accepted','declined','revoked'] }, person: ref('AcademicPerson') });
for (const name of ['Contact','AcademicPerson']) schemas[`${name}Page`] = object({ items: array(ref(name), 100), nextCursor: { anyOf: [ref('Cursor'), { type: 'null' }] }, hasMore: { type: 'boolean' } });
const extra = [
  ['GET','/api/v1/course-rules','academicRulesList',null,'CourseRulePage','courses'],
  ['GET','/api/v1/people','academicPeopleList',null,'AcademicPersonPage','people'],
  ['GET','/api/v1/projects/{id}/members','projectMembersList',null,'AcademicPersonPage','projects'],
  ['GET','/api/v1/courses/{courseId}/exceptions/{id}','courseExceptionsGet',null,'CourseException','courses'],
  ['GET','/api/v1/contacts','contactsList',null,'ContactPage','people'],
  ['POST','/api/v1/contacts','contactsCreate','ContactCreate','Contact','people'],
  ['POST','/api/v1/contacts/{id}/accept','contactsAccept','VersionInput','Contact','people'],
  ['POST','/api/v1/contacts/{id}/decline','contactsDecline','VersionInput','Contact','people'],
  ['DELETE','/api/v1/contacts/{id}','contactsDelete','VersionInput','Deleted','people'],
];
for (const [method, path, operationId, input, output, tag] of extra) {
  const template = structuredClone(spec.paths[method === 'GET' ? '/api/v1/tasks' : '/api/v1/tasks/{id}'][method.toLowerCase()] ?? spec.paths['/api/v1/tasks'].post);
  template.operationId = operationId; template.summary = operationId; template.tags = [tag]; template['x-authorization'] = 'active session; own accepted contacts/active organization memberships only'; template['x-stage'] = 'P2';
  template.parameters = (template.parameters ?? []).filter(p => p.in === 'header');
  for (const match of path.matchAll(/\{([^}]+)\}/g)) template.parameters.push({ name: match[1], in: 'path', required: true, schema: ref('Id') });
  if (method === 'GET') template.parameters.push({ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }, { name: 'cursor', in: 'query', schema: ref('Cursor') });
  if (input) template.requestBody = { required: true, content: { 'application/json': { schema: ref(input) } } }; else delete template.requestBody;
  const response = `${operationId}Response`; schemas[response] = object({ ok: { const: true }, data: ref(output), meta: ref('ResponseMeta') });
  for (const code of Object.keys(template.responses)) if (/^2/.test(code)) delete template.responses[code];
  template.responses[method === 'POST' && operationId.endsWith('Create') ? '201' : method === 'POST' && operationId === 'contactsCreate' ? '201' : '200'] = { description: 'Typed success', content: { 'application/json': { schema: ref(response) } } };
  template['x-implementation'] = 'implemented'; template['x-implementation-evidence'] = 'apps/server/src/modules/academics/service.test.ts'; template['x-idempotency'] = method === 'GET' ? 'not_required' : 'required';
  spec.paths[path] ??= {}; spec.paths[path][method.toLowerCase()] = template;
}
for (const [path, operations] of Object.entries(spec.paths)) for (const [method, operation] of Object.entries(operations)) {
  if (!operation.operationId) continue;
  const implemented = /^\/api\/v1\/(terms|courses|course-occurrences|projects|tasks)(\/|$)/.test(path) && !path.includes('milestones') && !/\/(submit|review)$/.test(path);
  const team = ['/api/v1/organizations','/api/v1/organizations/{id}','/api/v1/organizations/{organizationId}/members','/api/v1/organizations/{organizationId}/invitations','/api/v1/invitations','/api/v1/invitations/{id}/accept'].includes(path) && !(path === '/api/v1/organizations/{id}' && method !== 'get') && !(path.includes('/invitations') && path.includes('/organizations') && method !== 'post');
  if (implemented || team) { operation['x-implementation'] = 'implemented'; operation['x-implementation-evidence'] = 'apps/server/src/modules/academics/service.test.ts'; }
  if (method === 'get' && ['/api/v1/courses','/api/v1/projects','/api/v1/tasks','/api/v1/course-occurrences','/api/v1/course-rules','/api/v1/people'].includes(path)) {
    for (const [name, schema] of Object.entries({ termId: ref('Id'), courseId: ref('Id'), projectId: ref('Id'), parentId: ref('Id'), kind: schemas.Task.properties.kind, q: string(100) })) if (!(operation.parameters ?? []).some(p => p.name === name)) (operation.parameters ??= []).push({ name, in: 'query', required: false, schema });
  }
}
spec.info.version = '1.1.0';
if (!spec.info.description.includes('Academic v1.1:')) spec.info.description += '\nAcademic v1.1: explicit project members/tags; Task.kind separates assignment/exam/project_task; SourceRef.task is a validated parent-task relationship; atomic CourseCreate/Patch.rules. Contacts require recipient acceptance. Shared projects retain permission only while accepted contact/common-team or explicit organization membership remains active. HTTP mutations write a durable academic outbox; unified event delivery is a subsequent integration.';
writeFileSync(path, JSON.stringify(spec, null, 2) + '\n');
const catalog = [];
for (const [path, operations] of Object.entries(spec.paths)) for (const [method, operation] of Object.entries(operations)) {
  if (!operation.operationId) continue;
  const status = Number(Object.keys(operation.responses).find(code => /^2\d\d$/.test(code)));
  const responseRef = operation.responses[status]?.content?.['application/json']?.schema?.$ref;
  const response = responseRef ? schemas[responseRef.split('/').at(-1)] : null;
  const request = operation.requestBody?.content?.['application/json']?.schema?.$ref;
  catalog.push({ operationId: operation.operationId, method: method.toUpperCase(), path, module: operation.tags?.[0], requestSchema: request?.split('/').at(-1) ?? null, dataSchema: response?.properties?.data?.$ref?.split('/').at(-1) ?? null, status, stage: operation['x-stage'], exposure: operation['x-exposure'] ?? 'none', implementation: operation['x-implementation'], idempotency: operation['x-idempotency'], authorization: operation['x-authorization'] });
}
writeFileSync('contracts/api/v1/operation-catalog.json', JSON.stringify(catalog, null, 2) + '\n');
const casesPath = 'contracts/examples/cases.json';
let cases;
try { cases = JSON.parse(readFileSync(casesPath,'utf8')); } catch (error) { throw new Error('Cannot read canonical fixture cases', { cause:error }); }
const sampleCourse = { termId:'academic_term_case',name:'课程示例',teacherNote:'任课老师',location:'A301',rules:[{weekday:1,startLocalTime:'08:00',endLocalTime:'09:40',startWeek:1,endWeek:16,weekParity:'all',location:''}] };
const sampleProject = { name:'项目示例',scope:{kind:'personal',organizationId:null},tags:['课程实践'],memberIds:['academic_user_case'] };
const sampleTask = { title:'课程考试',kind:'exam',scope:{kind:'personal',organizationId:null},courseId:'academic_course_case',dueAt:'2026-10-05T01:00:00Z',source:{kind:'course',id:'academic_course_case'} };
const academicCases = [
  ['atomic-course','CourseCreate',true,sampleCourse,'coursesCreate'],
  ['bad-weekday','CourseCreate',false,{...sampleCourse,rules:[{...sampleCourse.rules[0],weekday:8}]},'coursesCreate'],
  ['missing-teacher','CourseCreate',false,{...sampleCourse,teacherNote:''},'coursesCreate'],
  ['project-members','ProjectCreate',true,sampleProject,'projectsCreate'],
  ['duplicate-members','ProjectCreate',false,{...sampleProject,memberIds:['academic_user_case','academic_user_case']},'projectsCreate'],
  ['exam-task','TaskCreate',true,sampleTask,'tasksCreate'],
  ['bad-task-kind','TaskCreate',false,{...sampleTask,kind:'imaginary_kind'},'tasksCreate'],
  ['spoof-owner','TaskCreate',false,{...sampleTask,ownerUserId:'other_user'},'tasksCreate'],
].map(([id,schema,expectedValid,value,operationId])=>({id:`academic-${id}`,schemaRef:`https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/${schema}`,expectedValid,value,operationId}));
cases.cases = [...cases.cases.filter(item=>!item.id.startsWith('academic-')),...academicCases];
writeFileSync(casesPath,JSON.stringify(cases,null,2)+'\n');
console.log(`Academic contract merged: ${catalog.length} operations, ${Object.keys(schemas).length} schemas, ${academicCases.length} fixtures`);
