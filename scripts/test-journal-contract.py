"""Journal-only contract regression; synthetic values, no server/env/database/network."""
# Validation-only dependencies; intentionally not installed into the robot SDK interpreter.
# pyright: reportMissingImports=false
import json
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

ROOT = Path(__file__).resolve().parents[1]
URI = 'https://orulink.local/contracts/api/v1/openapi.json'
try:
    spec = json.loads((ROOT / 'contracts/api/v1/openapi.json').read_text(encoding='utf-8'))
except (OSError, ValueError) as exc:
    raise SystemExit('Cannot read the journal contract JSON') from exc
registry = Registry().with_resource(URI, Resource.from_contents(spec, default_specification=DRAFT202012))
count = 0


def verify(name, value, valid=True):
    global count
    validator = Draft202012Validator({'$ref': f'{URI}#/components/schemas/{name}'}, registry=registry, format_checker=FormatChecker())
    errors = list(validator.iter_errors(value))
    assert (not errors) == valid, f'{name}: {[error.message for error in errors]}'
    count += 1


sample = {
    'journalDate': '2026-10-03', 'title': '校园', 'content': '# 今天\n- [x] 实验', 'format': 'markdown',
    'kind': 'diary', 'localTime': '18:30', 'location': '图书馆', 'weather': '自填天气', 'tags': ['学习'],
    'mood': 'good', 'mediaIds': ['jimg_example'], 'coverMediaId': 'jimg_example',
}
entity = {'id': 'jrnl_example', 'version': 1, 'createdAt': '2026-10-03T10:30:00.000Z', 'updatedAt': '2026-10-03T10:30:00.000Z'}
entry = {**entity, **sample, 'ownerUserId': 'user_example', 'deletedAt': None}
verify('JournalCreate', sample)
verify('JournalCreate', {**sample, 'mood': 'relaxed'})
verify('JournalCreate', {**sample, 'mood': '有点想家'})
verify('JournalCreate', {**sample, 'mood': '心' * 21}, False)
verify('JournalCreate', {'journalDate': '2026-10-03', 'content': '最小兼容输入', 'format': 'markdown'})
verify('JournalCreate', {**sample, 'kind': 'note', 'title': '', 'localTime': None, 'location': None, 'weather': None})
verify('JournalCreate', {**sample, 'ownerUserId': 'forged'}, False)
verify('JournalCreate', {**sample, 'localTime': '25:00'}, False)
verify('JournalCreate', {**sample, 'journalDate': '2026-02-30'}, False)
verify('JournalCreate', {**sample, 'tags': ['重复', '重复']}, False)
verify('JournalCreate', {**sample, 'content': ''}, False)
verify('JournalPatch', {'expectedVersion': 1, 'location': None})
verify('JournalPatch', {'expectedVersion': 1}, False)
verify('JournalEntry', entry)
verify('JournalPage', {'items': [entry], 'nextCursor': None, 'hasMore': False})
verify('JournalVersion', {**entity, 'id': 'jver_example', 'journalId': entry['id'], 'content': sample['content'], 'title': sample['title'], 'source': 'manual', 'snapshot': sample})
preferences = {'version': 1, 'favoriteTags': ['自定义']}
verify('JournalPreferences', preferences)
verify('JournalPreferencesPatch', {'expectedVersion': 1, 'favoriteTags': ['自定义']})
verify('JournalMedia', {'id': 'jimg_example', 'ownerUserId': 'user_example', 'createdAt': entity['createdAt'], 'filename': '测试.png', 'mimeType': 'image/webp', 'sizeBytes': 100, 'width': 24, 'height': 16})
verify('JournalOverview', {'month': '2026-10', 'timezone': 'Asia/Shanghai', 'diaryCount': 1, 'noteCount': 0, 'recordedDays': 1, 'days': [{'date': '2026-10-03', 'diaryCount': 1, 'noteCount': 0}], 'tags': [{'tag': '学习', 'count': 1}], 'moods': [{'mood': 'good', 'count': 1}], 'preferences': preferences, 'memories': [], 'storage': {'usedBytes': 100, 'quotaBytes': 524288000, 'maxImageBytes': 8388608}})
verify('UploadCreate', {'purpose': 'journal_attachment', 'filename': '测试.png', 'mimeType': 'image/png', 'sizeBytes': 100, 'sha256': 'a' * 64, 'scope': {'kind': 'personal', 'organizationId': None}, 'targetId': None})
verify('Upload', {**entity, 'id': 'jimg_example', 'ownerUserId': 'user_example', 'purpose': 'journal_attachment', 'state': 'ready', 'sizeBytes': 100, 'sha256': 'a' * 64, 'expiresAt': '2026-10-04T10:30:00.000Z', 'contentUrl': '/api/v1/uploads/jimg_example/content', 'maxBytes': 8388608})
filters = {parameter['name'] for parameter in spec['paths']['/api/v1/journal-entries']['get']['parameters'] if parameter['in'] == 'query'}
assert filters == {'cursor', 'limit', 'month', 'date', 'dateFrom', 'dateTo', 'kind', 'tag', 'mood', 'q', 'deleted'}
assert 'image/webp' in spec['paths']['/api/v1/journal-media/{id}/content']['get']['responses']['200']['content']
for operations in spec['paths'].values():
    for method, operation in operations.items():
        if operation.get('tags') != ['journal']:
            continue
        assert (ROOT / operation['x-implementation-evidence']).is_file()
        assert operation['x-implementation'] == 'implemented'
        if method in {'post', 'patch', 'delete'}:
            assert any(p['in'] == 'header' and p['name'] == 'Idempotency-Key' and p['required'] for p in operation['parameters'])
print(f'PASS journal schemas: {count} positive/negative cases + query/header/private binary/evidence checks')
print('Not a whole-system implementation/deployment or device verification.')
