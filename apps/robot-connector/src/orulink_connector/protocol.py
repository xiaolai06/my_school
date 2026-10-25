"""Fail-closed, dependency-free validation of this repository's contract subset.

Not a general JSON Schema implementation. New assertion keywords must be added
explicitly (and tested) rather than silently skipped. No SDK/network imports.
"""
from __future__ import annotations

import json
import math
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[4]


def loads(content):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('Duplicate JSON field')
            result[key] = value
        return result

    def invalid(_):
        raise ValueError('Non-finite JSON number')

    def finite_float(text):
        try:
            number = float(text)
        except (ValueError, TypeError) as exc:
            raise ValueError('Invalid JSON number') from exc
        if not math.isfinite(number):
            raise ValueError('Non-finite JSON number')
        return number

    try:
        return json.loads(content, object_pairs_hook=pairs, parse_constant=invalid, parse_float=finite_float)
    except (ValueError, TypeError, UnicodeDecodeError) as exc:
        raise ValueError('Invalid serialized JSON') from exc


try:
    API = loads((ROOT / 'contracts/api/v1/openapi.json').read_text(encoding='utf-8'))
    WIRE = loads((ROOT / 'contracts/robot/v1/messages.schema.json').read_text(encoding='utf-8'))
    TOOLS = loads((ROOT / 'contracts/robot/v1/tool-catalog.json').read_text(encoding='utf-8'))
except (OSError, ValueError) as exc:
    raise RuntimeError('Versioned contracts missing or invalid; refusing startup') from exc

WORKER_KINDS = frozenset({
    'worker.hello', 'worker.ready', 'worker.heartbeat', 'worker.draining',
    'device.snapshot', 'command.accepted', 'command.authorize', 'command.started',
    'command.result', 'command.cancel-status', 'artifact.ready', 'input.event', 'business.request',
})
CONNECTOR_KINDS = frozenset({
    'command.submit', 'command.cancel', 'command.authorization',
    'business.response', 'business.invalidate', 'session.revoked',
})
ASSERTIONS = frozenset({
    '$ref', 'type', 'const', 'enum', 'oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else',
    'properties', 'required', 'additionalProperties', 'minProperties', 'maxProperties',
    'items', 'minItems', 'maxItems', 'uniqueItems', 'minLength', 'maxLength', 'pattern', 'format',
    'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
})
ANNOTATIONS = frozenset({
    '$schema', '$id', '$defs', 'title', 'description', 'default', 'examples', 'example',
    'readOnly', 'writeOnly', 'deprecated', 'discriminator',
})


def utc() -> str:
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def future(seconds: float) -> str:
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def remaining(value: str) -> float:
    instant = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if instant.tzinfo is None:
        raise ValueError('Timestamp needs timezone')
    return (instant - datetime.now(timezone.utc)).total_seconds()


def expired(value: str) -> bool:
    return remaining(value) <= 0


def identifier(prefix: str) -> str:
    return f'{prefix}_{uuid4().hex}'


def canonical(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)


def equal(a, b):
    # JSON bool is not JSON number (Python considers True == 1).
    if isinstance(a, bool) != isinstance(b, bool):
        return False
    return a == b


def resolve(reference, document):
    origin, _, fragment = reference.partition('#')
    if not origin:
        target = document
    elif origin.endswith('/openapi.json'):
        target = API
    elif origin.endswith('/messages.schema.json'):
        target = WIRE
    else:
        raise ValueError('Unregistered external schema')
    source = target
    for part in fragment.strip('/').split('/') if fragment else []:
        target = target[part.replace('~1', '/').replace('~0', '~')]
    return target, source


def matches(schema, value, document):
    try:
        check(schema, value, document)
        return True
    except (ValueError, TypeError, KeyError):
        return False


def check(schema, value, document=None) -> None:
    document = API if document is None else document
    if isinstance(schema, bool):
        if schema:
            return
        raise ValueError('Forbidden value')
    for key in schema:
        if key not in ASSERTIONS and key not in ANNOTATIONS and not key.startswith('x-'):
            raise ValueError('Unsupported schema assertion: ' + key)
    if '$ref' in schema:
        target, source = resolve(schema['$ref'], document)
        check(target, value, source)
    for variant in schema.get('allOf', []):
        check(variant, value, document)
    for alternatives in ('oneOf', 'anyOf'):
        if alternatives in schema:
            count = sum(matches(v, value, document) for v in schema[alternatives])
            if count == 0 or (alternatives == 'oneOf' and count != 1):
                raise ValueError('Value does not match schema alternatives')
    if 'not' in schema and matches(schema['not'], value, document):
        raise ValueError('Forbidden schema branch')
    if 'if' in schema:
        branch = 'then' if matches(schema['if'], value, document) else 'else'
        if branch in schema:
            check(schema[branch], value, document)
    if 'const' in schema and not equal(value, schema['const']):
        raise ValueError('Unexpected constant')
    if 'enum' in schema and not any(equal(value, v) for v in schema['enum']):
        raise ValueError('Unknown enum value')
    kind = schema.get('type')
    types = {'object': dict, 'array': list, 'string': str, 'integer': int, 'boolean': bool, 'null': type(None)}
    if kind in types and type(value) is not types[kind]:
        raise ValueError('Incorrect value type')
    if kind == 'number' and type(value) not in (int, float):
        raise ValueError('Incorrect number type')
    if isinstance(value, dict):
        if not set(schema.get('required', [])) <= value.keys():
            raise ValueError('Required field missing')
        props = schema.get('properties', {})
        for key, item in value.items():
            if key in props:
                check(props[key], item, document)
            elif isinstance(schema.get('additionalProperties'), bool) and not schema['additionalProperties']:
                raise ValueError('Unknown field')
            elif isinstance(schema.get('additionalProperties'), dict):
                check(schema['additionalProperties'], item, document)
        if len(value) < schema.get('minProperties', 0) or len(value) > schema.get('maxProperties', math.inf):
            raise ValueError('Property count outside bounds')
    if isinstance(value, list):
        if len(value) < schema.get('minItems', 0) or len(value) > schema.get('maxItems', math.inf):
            raise ValueError('Array outside bounds')
        if schema.get('uniqueItems') and len({canonical(v) for v in value}) != len(value):
            raise ValueError('Duplicate array values')
        for item in value:
            check(schema.get('items', {}), item, document)
    if isinstance(value, str):
        if len(value) < schema.get('minLength', 0) or len(value) > schema.get('maxLength', math.inf):
            raise ValueError('String outside bounds')
        if 'pattern' in schema and not re.search(schema['pattern'], value):
            raise ValueError('String pattern mismatch')
        fmt = schema.get('format')
        if fmt == 'date-time':
            instant = datetime.fromisoformat(value.replace('Z', '+00:00'))
            if instant.tzinfo is None or 'T' not in value:
                raise ValueError('Invalid date-time')
        elif fmt == 'date':
            date.fromisoformat(value)
        elif fmt == 'email' and not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', value):
            raise ValueError('Invalid email')
        elif fmt in ('uri', 'uri-reference') and not urlsplit(value).scheme and fmt == 'uri':
            raise ValueError('Invalid URI')
        elif fmt not in (None, 'date-time', 'date', 'email', 'uri', 'uri-reference', 'binary'):
            raise ValueError('Unsupported format')
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if not math.isfinite(value) or value < schema.get('minimum', -math.inf) or value > schema.get('maximum', math.inf):
            raise ValueError('Number outside bounds')
        if 'exclusiveMinimum' in schema and value <= schema['exclusiveMinimum']:
            raise ValueError('Number outside bounds')
        if 'exclusiveMaximum' in schema and value >= schema['exclusiveMaximum']:
            raise ValueError('Number outside bounds')
        if 'multipleOf' in schema and value % schema['multipleOf'] != 0:
            raise ValueError('Number outside multiple')


def dto(name: str, value) -> None:
    check(API['components']['schemas'][name], value)


def payload(kind: str, value) -> None:
    name = kind.replace('.', '_').replace('-', '_')
    check(WIRE['$defs'][name]['properties']['data'], value, WIRE)


def frame(value, sender=None) -> None:
    if not isinstance(value, dict) or not isinstance(value.get('kind'), str):
        raise ValueError('Missing frame kind')
    kind = value['kind']
    allowed = WORKER_KINDS if sender == 'worker' else CONNECTOR_KINDS if sender == 'connector' else WORKER_KINDS | CONNECTOR_KINDS
    if kind not in allowed:
        raise ValueError('Unknown/wrong-direction frame')
    check(WIRE['$defs'][kind.replace('.', '_').replace('-', '_')], value, WIRE)


def success(data, request_id=None):
    return {'ok': True, 'data': data, 'meta': {'contractVersion': 1, 'requestId': request_id or identifier('req'), 'serverTime': utc(), 'eventCursor': None}}


def error(code: str, message: str):
    return {'code': code, 'message': message[:500]}
