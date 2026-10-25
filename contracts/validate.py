"""Validate design JSON and fixtures offline. Never imports the SDK or business server.

Requires jsonschema/referencing in a validation-only Python environment.
This is not a runtime/API/firmware test or a complete OpenAPI specification validator.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import urldefrag, urljoin

try:
    from jsonschema import Draft202012Validator, FormatChecker
    from referencing import Registry, Resource
    from referencing.jsonschema import DRAFT202012
except ImportError as exc:
    raise SystemExit('Validation dependencies missing; use the documented validation environment, not the SDK environment.') from exc

ROOT = Path(__file__).resolve().parents[1]
API_URI = 'https://orulink.local/contracts/api/v1/openapi.json'
WIRE_URI = 'https://orulink.local/contracts/robot/v1/messages.schema.json'


def no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'Duplicate JSON key: {key}')
        result[key] = value
    return result


def load(path: Path):
    try:
        return json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=no_duplicate_keys)
    except (OSError, UnicodeError, ValueError) as exc:
        raise ValueError(f'Cannot read valid contract JSON: {path.name}') from exc


def pointer(document, fragment: str):
    if not fragment:
        return document
    if not fragment.startswith('/'):
        raise ValueError('Only JSON Pointer references are allowed')
    node = document
    try:
        for part in fragment[1:].split('/'):
            key = part.replace('~1', '/').replace('~0', '~')
            node = node[int(key)] if isinstance(node, list) else node[key]
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise ValueError(f'Unresolved JSON Pointer: {fragment}') from exc
    return node


def references(node, base_uri, documents, found):
    if isinstance(node, dict):
        if '$ref' in node:
            absolute = urljoin(base_uri, node['$ref'])
            uri, fragment = urldefrag(absolute)
            if uri not in documents:
                raise ValueError(f'Unexpected/unregistered external reference: {absolute}')
            pointer(documents[uri], fragment)
            found.add(absolute)
        for value in node.values():
            references(value, base_uri, documents, found)
    elif isinstance(node, list):
        for value in node:
            references(value, base_uri, documents, found)


def validate_sdk(root: Path, baseline):
    errors = []
    for relative, expected in baseline['sourceSha256'].items():
        path = root / relative
        if not path.is_file():
            errors.append(f'Missing SDK source: {relative}')
        elif hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            errors.append(f'SDK baseline mismatch: {relative}')
    init = root / '__init__.py'
    if init.is_file():
        match = re.search(r'__version__\s*=\s*[\"\x27]([^\"\x27]+)', init.read_text(encoding='utf-8'))
        if match is None or match.group(1) != baseline['sdkVersion']:
            errors.append('SDK __version__ differs from the recorded baseline')
    if errors:
        raise ValueError('; '.join(errors))
    print(f'SDK source fingerprint: PASS ({baseline["sdkVersion"]}); not a firmware/compatibility verdict')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sdk-root', type=Path, help='Optional read-only installed watcherobot package directory; no imports or device actions.')
    args = parser.parse_args()
    paths = {
        API_URI: ROOT / 'contracts/api/v1/openapi.json',
        WIRE_URI: ROOT / 'contracts/robot/v1/messages.schema.json',
    }
    documents = {uri: load(path) for uri, path in paths.items()}
    api = documents[API_URI]
    wire = documents[WIRE_URI]
    catalog = load(ROOT / 'contracts/api/v1/operation-catalog.json')
    tools = load(ROOT / 'contracts/robot/v1/tool-catalog.json')
    baseline = load(ROOT / 'contracts/robot/v1/sdk-baseline.json')
    fixtures = load(ROOT / 'contracts/examples/cases.json')['cases']
    if api['openapi'] != '3.1.0' or api['info']['version'] not in {'1.0.0', '1.1.0'} or api.get('x-contract-version') != 1:
        raise ValueError('Unexpected contract version')
    refs = set()
    for uri, document in documents.items():
        references(document, uri, documents, refs)
    references(tools, urljoin(WIRE_URI, 'tool-catalog.json'), documents, refs)
    for schema in api['components']['schemas'].values():
        Draft202012Validator.check_schema(schema)
    Draft202012Validator.check_schema(wire)
    resources = [(uri, Resource.from_contents(value, default_specification=DRAFT202012)) for uri, value in documents.items()]
    # No retrieve callback is installed: validation cannot fetch Internet schemas.
    registry = Registry().with_resources(resources)
    ids = []
    ops = {}
    for path, path_item in api['paths'].items():
        for method, operation in path_item.items():
            if method not in {'get', 'post', 'put', 'patch', 'delete', 'options', 'head'}:
                continue
            key = operation['operationId']
            ids.append(key)
            ops[key] = operation
            expected_paths = set(re.findall(r'\{([^}]+)\}', path))
            actual_paths = {p['name'] for p in operation['parameters'] if p['in'] == 'path' and p.get('required')}
            if expected_paths != actual_paths:
                raise ValueError(f'Unbound path parameters: {key}')
            parameter_keys = [(p['in'], p['name'].lower()) for p in operation['parameters']]
            if len(parameter_keys) != len(set(parameter_keys)):
                raise ValueError(f'Duplicate parameters: {key}')
            if not operation.get('responses'):
                raise ValueError(f'Missing responses: {key}')
            for security in operation['security']:
                for name in security:
                    if name not in api['components']['securitySchemes']:
                        raise ValueError(f'Unknown security scheme: {key}/{name}')
            if path.startswith('/api/v1/') and method in {'post', 'patch', 'delete'} and operation['x-idempotency'] != 'required':
                raise ValueError(f'Unprotected v1 write replay: {key}')
            if operation['x-idempotency'] == 'required' and not any(p['in'] == 'header' and p['name'] == 'Idempotency-Key' and p['required'] for p in operation['parameters']):
                raise ValueError(f'Missing idempotency header: {key}')
            if operation['x-implementation'] == 'implemented' and not path.startswith('/api/auth/'):
                evidence = operation.get('x-implementation-evidence', '')
                if not evidence.startswith('apps/server/src/modules/') or not evidence.endswith('.test.ts') or not (ROOT / evidence).is_file():
                    raise ValueError(f'Implementation label lacks local test evidence: {key}')
    if len(ids) != len(set(ids)):
        raise ValueError('Duplicate operationId')
    if set(ids) != {row['operationId'] for row in catalog}:
        raise ValueError('Operation catalog drift')
    for row in catalog:
        op = api['paths'][row['path']][row['method'].lower()]
        if row['operationId'] != op['operationId'] or row['stage'] != op['x-stage']:
            raise ValueError(f'Catalog route/stage drift: {row["operationId"]}')
    failures = []
    fixture_ids = set()
    for fixture in fixtures:
        if fixture['id'] in fixture_ids:
            raise ValueError('Duplicate fixture ID')
        fixture_ids.add(fixture['id'])
        validator = Draft202012Validator({'$ref': fixture['schemaRef']}, registry=registry, format_checker=FormatChecker())
        errors = list(validator.iter_errors(fixture['value']))
        actual = not errors
        if actual != fixture['expectedValid']:
            failures.append(f'{fixture["id"]}: expected={fixture["expectedValid"]}, actual={actual}; ' + '; '.join(error.message[:300] for error in errors[:2]))
        if 'operationId' in fixture and fixture['operationId'] not in ops:
            failures.append(f'Fixture operation not found: {fixture["id"]}')
    identity = {'sdkVersion': baseline['sdkVersion'], 'sourceSha256': baseline['sourceSha256']}
    fingerprint = hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
    if fingerprint != baseline['fingerprintSha256'] or baseline['sdkVersion'] != '0.1.10':
        raise ValueError('Recorded SDK fingerprint/version inconsistent')
    if failures:
        raise ValueError('\n'.join(failures))
    if args.sdk_root:
        validate_sdk(args.sdk_root.resolve(), baseline)
    print(f'Routes: {len(api["paths"])}; operations: {len(ids)}; component schemas: {len(api["components"]["schemas"])}')
    print(f'References: {len(refs)}; worker kinds: {len(wire["oneOf"])}; tools: {len(tools)}')
    print(f'Fixtures: {len(fixtures)} ({sum(f["expectedValid"] for f in fixtures)} accepted / {sum(not f["expectedValid"] for f in fixtures)} rejected as expected)')
    print('Implementation labels:', dict(Counter(row['implementation'] for row in catalog)))
    print('PASS: Draft2020-12 schema definitions, references, operation/catalog rules and synthetic fixtures.')
    print('Not run: complete OpenAPI meta-validator, API servers, SDK execution, Runtime, database, firmware or physical tests.')


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(f'Contract validation FAILED: {exc}', file=sys.stderr)
        raise SystemExit(1) from exc
