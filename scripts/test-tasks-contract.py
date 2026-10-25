"""Task planning contract and actual isolated API DTO evidence; no real user data."""
import runpy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
h = runpy.run_path(str(ROOT / 'contracts/validate.py'))
api = h['load'](ROOT / 'contracts/api/v1/openapi.json')
catalog = h['load'](ROOT / 'contracts/api/v1/operation-catalog.json')
uri = h['API_URI']
registry = h['Registry']().with_resource(uri, h['Resource'].from_contents(api, default_specification=h['DRAFT202012']))
for name in ('Task', 'TaskCreate', 'TaskPatch'):
    for field in ('startsAt', 'priorityMode', 'category', 'references'):
        assert field in api['components']['schemas'][name]['properties'], (name, field)
operations = 0
for row in catalog:
    if row['operationId'] not in ('taskRemindersList', 'taskReminderSet', 'taskReminderAcknowledge'):
        continue
    operation = api['paths'][row['path']][row['method'].lower()]
    assert operation['x-implementation'] == row['implementation'] == 'implemented'
    assert (ROOT / operation['x-implementation-evidence']).is_file()
    if row['method'] != 'GET':
        assert operation['x-idempotency'] == 'required'
        assert any(p['name'] == 'Idempotency-Key' and p.get('required') for p in operation['parameters'])
    operations += 1
assert operations == 3
cases = h['load'](ROOT / 'contracts/examples/cases.json')['cases']
count = 0
for case in cases:
    if not case['id'].startswith('tasks-plans-'):
        continue
    validator = h['Draft202012Validator']({'$ref': case['schemaRef']}, registry=registry, format_checker=h['FormatChecker']())
    assert validator.is_valid(case['value']) == case['expectedValid'], case['id']
    count += 1
assert count == 8
actual_path = ROOT / 'tmp/validation/tasks-ui/service-dtos.json'
actual_count = 0
if actual_path.is_file():
    for case in h['load'](actual_path):
        validator = h['Draft202012Validator']({'$ref': f"{uri}#/components/schemas/{case['schema']}"}, registry=registry, format_checker=h['FormatChecker']())
        errors = list(validator.iter_errors(case['value']))
        assert not errors, (case['schema'], [error.message for error in errors[:3]])
        actual_count += 1
print(f'Tasks planning contract PASS: {operations} reminder actions, 4 additive Task fields, {count} fixtures, {actual_count} real service DTOs.')
