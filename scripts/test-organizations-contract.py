"""Offline organization-scoped contract/evidence checks; no SDK, server or production data access."""
import runpy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
helpers = runpy.run_path(str(ROOT / 'contracts/validate.py'))
load = helpers['load']
uri = helpers['API_URI']
api = load(ROOT / 'contracts/api/v1/openapi.json')
catalog = load(ROOT / 'contracts/api/v1/operation-catalog.json')
fixtures = load(ROOT / 'contracts/examples/cases.json')['cases']
registry = helpers['Registry']().with_resource(uri, helpers['Resource'].from_contents(api, default_specification=helpers['DRAFT202012']))
Validator = helpers['Draft202012Validator']
checker = helpers['FormatChecker']()
evidence_paths = {'apps/server/src/modules/organizations/service.test.ts', 'apps/server/src/modules/organizations/brand.test.ts'}
count = 0
for row in catalog:
    operation = api['paths'][row['path']][row['method'].lower()]
    evidence = operation.get('x-implementation-evidence')
    if evidence not in evidence_paths:
        continue
    assert (ROOT / evidence).is_file()
    assert operation['x-implementation'] == row['implementation'] == 'implemented'
    assert operation['operationId'] == row['operationId']
    if row['operationId'] == 'organizationApplicationsReview':
        assert 'owner only' in operation['x-authorization']
        assert 'retries' in operation['x-authorization']
    if row['method'] in {'POST', 'PATCH', 'DELETE'}:
        assert operation['x-idempotency'] == 'required'
        assert any(parameter['name'] == 'Idempotency-Key' and parameter['in'] == 'header' and parameter.get('required') for parameter in operation['parameters'])
    for name in (row.get('requestSchema'), row.get('dataSchema')):
        if name:
            Validator.check_schema(api['components']['schemas'][name])
            helpers['references'](api['components']['schemas'][name], uri, {uri: api}, set())
    count += 1
assert count >= 49, 'Missing organization routes or evidence'
examples = 0
for case in fixtures:
    if not case['id'].startswith('organization-'):
        continue
    validator = Validator({'$ref': case['schemaRef']}, registry=registry, format_checker=checker)
    assert validator.is_valid(case['value']) == case['expectedValid'], case['id']
    examples += 1
assert examples >= 22
# Mandatory real DTO evidence, produced by npm run test:organizations in an isolated memory DB.
actual_files = [ROOT / 'tmp/validation/organizations/service-dtos.json', ROOT / 'tmp/validation/organizations/brand-dtos.json']
assert all(path.is_file() for path in actual_files), 'Run npm run test:organizations first; missing isolated real DTO evidence is not a pass'
actual_count = 0
for case in [case for path in actual_files for case in load(path)]:
    validator = Validator({'$ref': f"{uri}#/components/schemas/{case['schema']}"}, registry=registry, format_checker=checker)
    errors = list(validator.iter_errors(case['value']))
    assert not errors, f"Real {case['schema']} mismatch: " + '; '.join(error.message for error in errors[:3])
    actual_count += 1
assert actual_count >= 15
print(f'Organization contract PASS: {count} scoped operations, {examples} positive/negative fixtures, {actual_count} real isolated service DTOs.')
print('Scope: local contracts and test evidence. Web-only personal reminders; no background/robot/public organization delivery certification.')
