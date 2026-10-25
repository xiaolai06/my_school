"""Synthetic backend adapter for tests/demo ONLY; no server/database/SDK import.

It is not a production fallback. Header marker causes the real-mode bridge to
reject fixture permits/results. Content itself is marked [模拟].
"""
from __future__ import annotations

import copy
import hashlib
from datetime import datetime, timezone

import httpx

from .protocol import (
    ROOT,
    TOOLS,
    canonical,
    check,
    dto,
    error,
    future,
    identifier,
    loads,
    payload,
    success,
    utc,
)


class FixtureBackend:
    def __init__(self):
        cases = loads((ROOT / 'contracts/examples/cases.json').read_text(encoding='utf-8'))['cases']
        self.examples = {c['id']: c['value'] for c in cases if c['expectedValid']}
        self.commands = {}
        self.requests = {}
        self.calls = []
        self.events = {}
        self.task = copy.deepcopy(self.examples['task-object'])
        self.task.update(title='[模拟]提交实验报告', ownerUserId='fixture_user', createdAt=utc(), updatedAt=utc())
        self.focus = copy.deepcopy(self.examples['focus-response']['data'])
        self.focus.update(ownerUserId='fixture_user', startedAt=utc(), createdAt=utc(), updatedAt=utc(), serverNow=utc(), plannedEndAt=future(1500))
        self.reminder = {'id': 'fixture_occurrence', 'version': 1, 'createdAt': utc(), 'updatedAt': utc(), 'reminderId': 'fixture_reminder', 'occurrenceAt': utc(), 'expiresAt': future(600), 'state': 'delivered', 'acknowledgedAt': None, 'deviceCommandId': None}

    def register(self, command):
        dto('CommandDispatch', command)
        self.commands[command['commandId']] = copy.deepcopy(command)

    def arguments(self, tool):
        names = {'tasks.create_draft': 'task-create', 'focus.start_draft': 'focus-create', 'calendar.create_draft': 'all-day-event', 'ledger.create_draft': 'ledger-expense-minor-units', 'journal.create_draft': 'journal-create'}
        if tool in names:
            return copy.deepcopy(self.examples[names[tool]])
        if tool == 'tasks.get':
            return {'taskId': self.task['id']}
        if tool == 'tasks.complete_draft':
            return {'taskId': self.task['id'], 'expectedVersion': self.task['version']}
        if tool in {'focus.pause', 'focus.finish'}:
            return {'focusSessionId': self.focus['id'], 'expectedVersion': self.focus['version']}
        if tool == 'calendar.list':
            return {'from': '2026-10-02', 'to': '2026-10-09'}
        if tool == 'reminders.ack':
            return {'occurrenceId': self.reminder['id'], 'expectedVersion': self.reminder['version']}
        return {}

    def tool_result(self, tool, values):
        if tool == 'campus.today.read':
            return {'date': datetime.now(timezone.utc).date().isoformat(), 'timezone': 'Asia/Shanghai', 'taskIds': [self.task['id']], 'courseOccurrenceIds': [], 'calendarOccurrenceIds': [], 'text': '[模拟数据] 今日实验报告待办；没有连接学校/个人业务数据库。', 'validUntil': future(30)}
        if tool == 'tasks.list':
            return {'items': [copy.deepcopy(self.task)], 'nextCursor': None, 'hasMore': False}
        if tool == 'tasks.get':
            if values['taskId'] != self.task['id']:
                raise ValueError('Fixture task not found')
            return copy.deepcopy(self.task)
        if tool == 'focus.get_active':
            return copy.deepcopy(self.focus) if self.focus['state'] in {'running', 'paused'} else None
        if tool in {'focus.pause', 'focus.finish'}:
            if values['focusSessionId'] != self.focus['id'] or values['expectedVersion'] != self.focus['version']:
                raise ValueError('Fixture focus CAS failed')
            self.focus.update(state='paused' if tool == 'focus.pause' else 'finalizing', version=self.focus['version'] + 1, updatedAt=utc(), serverNow=utc())
            return copy.deepcopy(self.focus)
        if tool == 'calendar.list':
            return {'items': [], 'nextCursor': None, 'hasMore': False}
        if tool == 'reminders.ack':
            if values['occurrenceId'] != self.reminder['id'] or values['expectedVersion'] != self.reminder['version']:
                raise ValueError('Fixture reminder CAS failed')
            self.reminder.update(version=self.reminder['version'] + 1, acknowledgedAt=utc(), updatedAt=utc())
            return copy.deepcopy(self.reminder)
        action_types = {'tasks.create_draft': 'task.create', 'tasks.complete_draft': 'task.complete', 'focus.start_draft': 'focus.start', 'calendar.create_draft': 'calendar.create', 'ledger.create_draft': 'ledger.transaction.create', 'journal.create_draft': 'journal.create'}
        action = {'type': action_types[tool], 'input': values}
        return {'id': identifier('fixture_draft'), 'version': 1, 'createdAt': utc(), 'updatedAt': utc(), 'ownerUserId': 'fixture_user', 'conversationId': None, 'action': action, 'contentHash': hashlib.sha256(canonical(action).encode()).hexdigest(), 'expiresAt': future(300), 'state': 'pending', 'summary': '[模拟] 仅草稿；必须在Web确认，未写正式业务数据'}

    def business(self, data):
        dto('BusinessRequestPayload', data)
        request_id = data['requestId']
        digest = canonical(data)
        if request_id in self.requests:
            if self.requests[request_id][0] != digest:
                raise ValueError('Request ID conflict')
            return self.requests[request_id][1]
        tool = data['tool']
        check(TOOLS[tool]['arguments'], data['arguments'])
        result = self.tool_result(tool, data['arguments'])
        check(TOOLS[tool]['result'], result)
        response = {'requestId': request_id, 'tool': tool, 'ok': True, 'result': result, 'validUntil': future(30)}
        payload('business.response', response)
        self.requests[request_id] = (digest, response)
        return response

    def handle(self, request):
        self.calls.append(request.url.path)
        headers = {'X-ORULINK-Data-Mode': 'fixture'}
        try:
            data = loads(request.content)
            if request.url.path.endswith('/authorize-execution'):
                dto('PermitRequest', data)
                command = self.commands.get(data['commandId'])
                if not command or command['workerGeneration'] != data['workerGeneration'] or command['connectionEpoch'] != data['connectionEpoch']:
                    raise ValueError('Unknown fixture command')
                result = {'commandId': data['commandId'], 'allowed': True, 'connectionEpoch': data['connectionEpoch'], 'grantRevision': command['grantRevision'], 'expiresAt': future(5), 'error': None}
            elif request.url.path == '/internal/v1/robot/events/batches':
                dto('WorkerBatch', data)
                accepted, duplicate = [], []
                for event in data['events']:
                    key = event['messageId']
                    if key in self.events:
                        if canonical(event) != canonical(self.events[key]):
                            raise ValueError('Event ID conflict')
                        duplicate.append(key)
                    else:
                        self.events[key] = event
                        accepted.append(key)
                result = {'acceptedMessageIds': accepted, 'duplicateMessageIds': duplicate, 'rejected': []}
            elif request.url.path == '/internal/v1/robot/business/requests':
                result = self.business(data)
            else:
                return httpx.Response(404, headers=headers, json={'ok': False, 'error': error('NOT_FOUND', 'Fixture route not found'), 'meta': success(None)['meta']})
            return httpx.Response(200, headers=headers, json=success(result))
        except (ValueError, KeyError, TypeError):
            return httpx.Response(409, headers=headers, json={'ok': False, 'error': error('VERSION_CONFLICT', 'Fixture input rejected'), 'meta': success(None)['meta']})

    def client(self):
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handle), trust_env=False)
