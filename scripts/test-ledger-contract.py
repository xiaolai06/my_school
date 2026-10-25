"""Ledger-scoped verification of the unified OpenAPI (not a second API contract).

Requires the existing contracts/validation-requirements.txt environment.
Optionally checks real service DTOs exported by npm run test:ledger-ui.
Other modules being developed do not disable ledger evidence checks.
"""
import runpy
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

ROOT = Path(__file__).resolve().parents[1]
helpers = runpy.run_path(str(ROOT / 'contracts/validate.py'))
load = helpers['load']
api_uri = helpers['API_URI']
api = load(ROOT / 'contracts/api/v1/openapi.json')
catalog = load(ROOT / 'contracts/api/v1/operation-catalog.json')
cases = load(ROOT / 'contracts/examples/cases.json')['cases']
registry = Registry().with_resource(api_uri, Resource.from_contents(api, default_specification=DRAFT202012))
rows = [row for row in catalog if row['module'] == 'ledger']
operations = 0
for row in rows:
    operation = api['paths'][row['path']][row['method'].lower()]
    assert operation['operationId'] == row['operationId']
    assert operation['x-implementation'] == row['implementation']
    if row['implementation'] != 'implemented':
        continue
    operations += 1
    evidence = operation.get('x-implementation-evidence', '')
    assert evidence.startswith('apps/server/src/modules/ledger/') and evidence.endswith('.test.ts')
    assert (ROOT / evidence).is_file(), f"Missing ledger evidence: {row['operationId']}"
    if row['method'] != 'GET':
        assert operation['x-idempotency'] == 'required'
        assert any(p['in'] == 'header' and p['name'] == 'Idempotency-Key' and p.get('required') for p in operation['parameters'])
    for key in (row.get('requestSchema'), row.get('dataSchema')):
        if key:
            Draft202012Validator.check_schema(api['components']['schemas'][key])
            helpers['references'](api['components']['schemas'][key], api_uri, {api_uri: api}, set())

fixtures = 0
for case in cases:
    if not case['id'].startswith('ledger-'):
        continue
    validator = Draft202012Validator({'$ref': case['schemaRef']}, registry=registry, format_checker=FormatChecker())
    valid = validator.is_valid(case['value'])
    assert valid == case['expectedValid'], f"Fixture mismatch: {case['id']}"
    fixtures += 1

actual = ROOT / 'tmp/validation/ledger-ui/service-dtos.json'
actual_count = 0
if actual.is_file():
    for case in load(actual):
        validator = Draft202012Validator({'$ref': f"{api_uri}#/components/schemas/{case['schema']}"}, registry=registry, format_checker=FormatChecker())
        errors = list(validator.iter_errors(case['value']))
        assert not errors, f"Real service DTO mismatch {case['schema']}: " + '; '.join(error.message for error in errors[:3])
        actual_count += 1
print(f'Ledger contract PASS: {operations} implemented operations, {fixtures} positive/negative fixtures, {actual_count} real isolated service DTO snapshots.')
print('Scope: unified ledger definitions and evidence only; does not certify unrelated modules or production deployment.')
