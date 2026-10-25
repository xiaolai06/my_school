"""Minimal delegation registry and typed robot business facade.

No business database, access token, model execution or implicit draft confirmation.
Backend services remain the data/permission authority. Cache is memory-only.
"""
from __future__ import annotations

import asyncio
from datetime import date

from .protocol import (
    TOOLS,
    canonical,
    check,
    dto,
    expired,
    identifier,
    payload,
    remaining,
)


class BusinessDenied(ValueError):
    pass


class SessionRegistry:
    def __init__(self):
        self.sessions = {}

    def install(self, session, status):
        dto('RobotBusinessSession', session)
        if session['state'] != 'active' or not 0 < remaining(session['expiresAt']) <= 901:
            raise BusinessDenied('Delegation must be active and bounded to 15 minutes')
        if status['stale'] or session['deviceSessionId'] != status['deviceSessionId'] or session['connectionEpoch'] != status['robot']['connectionEpoch']:
            raise BusinessDenied('Delegation targets a stale/different device')
        old = self.sessions.get(session['id'])
        if old:
            if canonical(old) == canonical(session):
                return False
            if old['state'] != 'active' or session['version'] <= old['version']:
                raise BusinessDenied('Delegation cannot be silently revived or downgraded')
        for item in self.sessions.values():
            if item['id'] != session['id'] and item['state'] == 'active' and not expired(item['expiresAt']):
                raise BusinessDenied('Explicitly revoke the previous shared-device user before takeover')
        self.sessions[session['id']] = dict(session)
        return True

    def require(self, session_id, tool, status):
        if tool not in TOOLS:
            raise BusinessDenied('Unknown business tool')
        session = self.sessions.get(session_id)
        if not session or session['state'] != 'active' or expired(session['expiresAt']):
            raise BusinessDenied('Business delegation is expired/revoked')
        if status['stale'] or status['deviceSessionId'] != session['deviceSessionId'] or status['robot']['connectionEpoch'] != session['connectionEpoch']:
            raise BusinessDenied('Business delegation connection changed')
        if TOOLS[tool]['scope'] not in session['scopes']:
            raise BusinessDenied('Tool scope not granted')
        return session

    def revoke(self, session_id, expected_version):
        value = self.sessions.get(session_id)
        if not value:
            raise BusinessDenied('Business delegation not found')
        if value['state'] == 'revoked' and expected_version == value['version'] - 1:
            return value
        if value['version'] != expected_version:
            raise BusinessDenied('Delegation version changed')
        value.update(state='revoked', version=value['version'] + 1)
        return value


class BusinessClient:
    def __init__(self, send, current_epoch):
        self.send = send
        self.current_epoch = current_epoch
        self.pending = {}
        self.cache = {}
        self.revoked = set()

    async def request(self, session_id, tool, arguments=None):
        if session_id in self.revoked:
            raise BusinessDenied('Delegation was revoked')
        if len(self.pending) >= 8:
            raise BusinessDenied('Business request queue is full')
        arguments = {} if arguments is None else arguments
        definition = TOOLS.get(tool)
        if not definition:
            raise BusinessDenied('Unknown tool')
        check(definition['arguments'], arguments)
        if tool == 'calendar.list':
            span = (date.fromisoformat(arguments['to']) - date.fromisoformat(arguments['from'])).days
            if not 0 < span <= 90:
                raise BusinessDenied('Calendar window must be 1–90 days')
        request_id = identifier('rpc')
        future = asyncio.get_running_loop().create_future()
        epoch = self.current_epoch()
        if not epoch:
            raise BusinessDenied('No confirmed connection epoch')
        self.pending[request_id] = (future, session_id, tool, epoch)
        try:
            await self.send('business.request', {'requestId': request_id, 'businessSessionId': session_id, 'tool': tool, 'arguments': arguments}, epoch)
            result = await asyncio.wait_for(future, 8.0)
            if not result['ok']:
                raise BusinessDenied(result['error']['code'])
            if expired(result['validUntil']) or session_id in self.revoked or epoch != self.current_epoch():
                raise BusinessDenied('Business result expired or context changed')
            # Informational memory-only projection; queries always revalidate backend.
            self.cache[(session_id, tool)] = result
            return result['result']
        finally:
            self.pending.pop(request_id, None)

    def respond(self, data, epoch):
        payload('business.response', data)
        pending = self.pending.get(data['requestId'])
        if not pending:
            return
        future, session_id, tool, expected_epoch = pending
        if data['tool'] != tool or epoch != expected_epoch or session_id in self.revoked:
            raise BusinessDenied('Response identity mismatch')
        if not future.done():
            future.set_result(data)

    def invalidate(self, data):
        payload('business.invalidate', data)
        self.clear(data['businessSessionId'])

    def clear(self, session_id):
        self.cache = {key: value for key, value in self.cache.items() if key[0] != session_id}

    def revoke(self, session_id):
        self.revoked.add(session_id)
        self.clear(session_id)
        for future, session, _, _ in self.pending.values():
            if session == session_id and not future.done():
                future.set_exception(BusinessDenied('Delegation was revoked'))

    def close(self):
        self.cache.clear()
        for future, _, _, _ in self.pending.values():
            if not future.done():
                future.set_exception(BusinessDenied('Worker channel closed'))


class RobotFeatures:
    """14-contract tool facade for a voice/interaction orchestrator to call.

Input is explicit structured intent, not a permissive natural-language parser.
Tasks/money/diary/calendar/start-focus return drafts, never auto-confirm writes.
"""
    def __init__(self, client: BusinessClient):
        self.client = client

    async def today(self, session):
        return await self.client.request(session, 'campus.today.read')

    async def tasks(self, session, view='today', limit=10):
        return await self.client.request(session, 'tasks.list', {'view': view, 'limit': limit})

    async def task(self, session, task_id):
        return await self.client.request(session, 'tasks.get', {'taskId': task_id})

    async def create_task_draft(self, session, values):
        return await self.client.request(session, 'tasks.create_draft', values)

    async def complete_task_draft(self, session, task_id, version):
        return await self.client.request(session, 'tasks.complete_draft', {'taskId': task_id, 'expectedVersion': version})

    async def active_focus(self, session):
        return await self.client.request(session, 'focus.get_active')

    async def start_focus_draft(self, session, values):
        return await self.client.request(session, 'focus.start_draft', values)

    async def pause_focus(self, session, focus_id, version):
        return await self.client.request(session, 'focus.pause', {'focusSessionId': focus_id, 'expectedVersion': version})

    async def finish_focus(self, session, focus_id, version):
        return await self.client.request(session, 'focus.finish', {'focusSessionId': focus_id, 'expectedVersion': version})

    async def calendar(self, session, start, end):
        return await self.client.request(session, 'calendar.list', {'from': start, 'to': end})

    async def create_calendar_draft(self, session, values):
        return await self.client.request(session, 'calendar.create_draft', values)

    async def create_ledger_draft(self, session, values):
        return await self.client.request(session, 'ledger.create_draft', values)

    async def create_journal_draft(self, session, values):
        return await self.client.request(session, 'journal.create_draft', values)

    async def acknowledge_reminder(self, session, occurrence_id, version):
        return await self.client.request(session, 'reminders.ack', {'occurrenceId': occurrence_id, 'expectedVersion': version})
