"""Validate the resource amendment in the unified OpenAPI, plus real isolated UI DTOs."""
import runpy
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

ROOT = Path(__file__).resolve().parents[1]
helpers = runpy.run_path(str(ROOT / 'contracts/validate.py'))
load = helpers['load']
uri = helpers['API_URI']
api = load(ROOT / 'contracts/api/v1/openapi.json')
catalog = load(ROOT / 'contracts/api/v1/operation-catalog.json')
registry = Registry().with_resource(uri, Resource.from_contents(api, default_specification=DRAFT202012))
operations = 0
for row in catalog:
    if row['module'] != 'resources':
        continue
    operation = api['paths'][row['path']][row['method'].lower()]
    assert operation['operationId'] == row['operationId']
    assert operation['x-implementation'] == row['implementation']
    if row['implementation'] != 'implemented':
        continue
    operations += 1
    evidence = operation.get('x-implementation-evidence', '')
    assert evidence.startswith('apps/server/src/modules/resources/') and evidence.endswith('.test.ts')
    assert (ROOT / evidence).is_file(), f'Missing resource test evidence: {row["operationId"]}'
    if row['method'] in {'POST', 'PATCH', 'DELETE'}:
        assert operation['x-idempotency'] == 'required'
        assert any(p['in'] == 'header' and p['name'] == 'Idempotency-Key' and p.get('required') for p in operation['parameters'])
    for key in (row.get('requestSchema'), row.get('dataSchema')):
        if key and key != 'binary':
            Draft202012Validator.check_schema(api['components']['schemas'][key])
            helpers['references'](api['components']['schemas'][key], uri, {uri: api}, set())

fixtures = 0
for case in load(ROOT / 'contracts/examples/cases.json')['cases']:
    if not case['id'].startswith('resources-'):
        continue
    validator = Draft202012Validator({'$ref': case['schemaRef']}, registry=registry, format_checker=FormatChecker())
    assert validator.is_valid(case['value']) == case['expectedValid'], f'Fixture mismatch: {case["id"]}'
    fixtures += 1
actual_count = 0
actual = ROOT / 'tmp/validation/resources-ui/service-dtos.json'
if actual.is_file():
    for case in load(actual):
        validator = Draft202012Validator({'$ref': f'{uri}#/components/schemas/{case["schema"]}'}, registry=registry, format_checker=FormatChecker())
        errors = list(validator.iter_errors(case['value']))
        assert not errors, f'Real DTO mismatch {case["schema"]}: ' + '; '.join(error.message for error in errors[:3])
        actual_count += 1
print(f'Resources contract PASS: {operations} implemented operations, {fixtures} positive/negative fixtures, {actual_count} real isolated DTO snapshots.')
print('Scope: personal metadata, virtual folders, honors, bookmarks and private display images. No original-document upload or deployment verification.')
