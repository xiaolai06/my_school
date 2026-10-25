"""Academic-scoped checks of the canonical OpenAPI and real isolated service DTOs."""
import runpy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
helpers = runpy.run_path(str(ROOT / 'contracts/validate.py'))
load = helpers['load']
Draft202012Validator = helpers['Draft202012Validator']
FormatChecker = helpers['FormatChecker']
Registry = helpers['Registry']
Resource = helpers['Resource']
DRAFT202012 = helpers['DRAFT202012']
uri = helpers['API_URI']
api = load(ROOT / 'contracts/api/v1/openapi.json')
catalog = load(ROOT / 'contracts/api/v1/operation-catalog.json')
fixtures = load(ROOT / 'contracts/examples/cases.json')['cases']
registry = Registry().with_resource(uri, Resource.from_contents(api, default_specification=DRAFT202012))
evidence = 'apps/server/src/modules/academics/service.test.ts'
operations = 0
for row in catalog:
    operation = api['paths'][row['path']][row['method'].lower()]
    if operation.get('x-implementation-evidence') != evidence:
        continue
    assert (ROOT / evidence).is_file()
    assert operation['x-implementation'] == row['implementation'] == 'implemented'
    assert operation['operationId'] == row['operationId']
    if row['method'] != 'GET':
        assert operation['x-idempotency'] == 'required'
        assert any(parameter['name'] == 'Idempotency-Key' and parameter['in'] == 'header' and parameter.get('required') for parameter in operation['parameters'])
    for name in (row.get('requestSchema'), row.get('dataSchema')):
        if name:
            Draft202012Validator.check_schema(api['components']['schemas'][name])
            helpers['references'](api['components']['schemas'][name], uri, {uri: api}, set())
    operations += 1
assert operations >= 35, 'Missing academic CRUD operations/evidence'
count = 0
for case in fixtures:
    if not case['id'].startswith('academic-'):
        continue
    validator = Draft202012Validator({'$ref': case['schemaRef']}, registry=registry, format_checker=FormatChecker())
    assert validator.is_valid(case['value']) == case['expectedValid'], case['id']
    count += 1
assert count >= 8
actual_path = ROOT / 'tmp/validation/academics-ui/service-dtos.json'
actual_count = 0
if actual_path.is_file():
    for case in load(actual_path):
        validator = Draft202012Validator({'$ref': f"{uri}#/components/schemas/{case['schema']}"}, registry=registry, format_checker=FormatChecker())
        errors = list(validator.iter_errors(case['value']))
        assert not errors, f"Real DTO mismatch {case['schema']}: " + '; '.join(error.message for error in errors[:3])
        actual_count += 1
print(f'Academic contract PASS: {operations} implemented operations, {count} positive/negative fixtures, {actual_count} real service DTOs.')
print('Scope: academic contracts and local test evidence; no production data or physical hardware certification.')
