"""Read-only observations and bounded, explicitly requested official controls.

No SDK imports, daemon spawning, arbitrary application selection or port killing.
"""
from __future__ import annotations

import asyncio
import time

import httpx

from .config import Settings
from .protocol import identifier, loads, utc


class RuntimeUnavailable(ValueError):
    pass


class RuntimeConflict(ValueError):
    pass


class RuntimeAdapter:
    OBSERVATION_GRACE_SECONDS = 12

    def __init__(self, settings: Settings, client=None):
        self.settings = settings
        self.identity = None
        self.epoch = None
        self.session_id = None
        self.application = {}
        self.device = {}
        self.runtime_identity = None
        self.last_confirmed_at = 0.0
        self.last_observed_at = None
        self.observation_interrupted = False
        self.lock = asyncio.Lock()
        self.client = client or httpx.AsyncClient(timeout=3.0, follow_redirects=False, trust_env=False)

    async def request(self, method, path, payload=None):
        response = await self.client.request(method, self.settings.runtime_url + path, json=payload)
        response.raise_for_status()
        if len(response.content) > 65536:
            raise ValueError('Oversized Runtime response')
        result = loads(response.content)
        if not isinstance(result, dict):
            raise ValueError('Invalid Runtime response')
        return result

    async def observe(self):
        async with self.lock:
            try:
                status = await self.request('GET', '/daemon/status')
                devices = await self.request('GET', '/daemon/devices')
                runtime, device = status['runtime'], devices['device']
                if runtime.get('instance_group') != 'default' or runtime.get('sdk_version') != '0.1.10' or runtime.get('management_protocol') != 1 or runtime.get('application_protocol') != 1:
                    raise ValueError('Unsupported Runtime identity or protocol')
                if not isinstance(runtime.get('instance_id'), str) or not runtime['instance_id'] or not runtime.get('started_at'):
                    raise ValueError('Missing Runtime identity')
                if not isinstance(device, dict) or not isinstance(device.get('online'), bool):
                    raise ValueError('Invalid device slot')
                if not isinstance(status.get('application', {}), dict):
                    raise ValueError('Invalid application slot')
                self.runtime_identity = (runtime['instance_id'], runtime['started_at'], runtime.get('launch_id'))
                self.application = status.get('application', {})
                self.device = device
                connected = device.get('state') == 'connected' and device['online']
                identity = (*self.runtime_identity, device.get('request_id')) if connected else None
                if identity != self.identity:
                    self.epoch = identifier('ce') if connected else None
                    self.session_id = identifier('ds') if connected else None
                self.identity = identity
                now = utc()
                self.last_confirmed_at = time.monotonic()
                self.last_observed_at = now
                if self.observation_interrupted:
                    print('RUNTIME_OBSERVATION recovered: device identity rechecked', flush=True)
                self.observation_interrupted = False
                raw_state = device.get('state')
                state = 'connected' if connected else raw_state if raw_state in {'idle', 'discovering', 'connecting', 'reconnecting', 'disconnected'} else 'discovering' if raw_state in {'scanning', 'pairing'} else 'disconnected'
                return {
                    'runtime': {'state': 'draining' if runtime.get('draining') else 'ready', 'sdkVersion': '0.1.10', 'buildId': runtime.get('build_id') or None, 'launchId': runtime.get('launch_id') or None, 'observedAt': now, 'stale': False},
                    'robot': {'state': state, 'connectionEpoch': self.epoch, 'observedAt': now, 'stale': False},
                    'deviceSessionId': self.session_id, 'lastError': None,
                }
            except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
                transient = isinstance(exc, httpx.TransportError) or (
                    isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in {429, 500, 502, 503, 504})
                retain_identity = bool(transient and self.identity and
                                       time.monotonic() - self.last_confirmed_at < self.OBSERVATION_GRACE_SECONDS)
                if self.observation_interrupted and self.identity and not retain_identity:
                    print('RUNTIME_OBSERVATION identity invalidated: grace expired or observation rejected', flush=True)
                if not self.observation_interrupted:
                    print('RUNTIME_OBSERVATION unavailable: ' + type(exc).__name__ +
                          ('; controls paused, identity awaiting confirmation' if retain_identity else '; identity invalidated'), flush=True)
                self.observation_interrupted = True
                if not retain_identity:
                    self.identity = self.epoch = self.session_id = self.runtime_identity = None
                self.application = {}
                self.device = {}
                return {
                    'runtime': {'state': 'unavailable', 'sdkVersion': None, 'buildId': None, 'launchId': None, 'observedAt': None, 'stale': True},
                    'robot': {'state': 'unknown', 'connectionEpoch': self.epoch, 'observedAt': self.last_observed_at if retain_identity else None, 'stale': True},
                    'deviceSessionId': self.session_id, 'lastError': {'code': 'RUNTIME_UNAVAILABLE', 'message':
                        '本机 SDK 状态暂时无法确认，控制已暂停；正在重新检查连接' if retain_identity else
                        '本机 SDK 状态无法确认，请检查 Runtime 并重新启动校园应用'},
                }

    async def control(self, path: str, payload: dict):
        if path not in {'/daemon/devices/pair', '/daemon/devices/pair/cancel', '/daemon/application/start', '/daemon/application/stop'}:
            raise RuntimeConflict('Unknown/disabled control operation')
        status = await self.observe()
        if status['runtime']['state'] != 'ready':
            raise RuntimeUnavailable('Runtime is not ready')
        if '/application/' in path and self.application.get('current_app') != self.settings.app_id:
            raise RuntimeConflict('Select the fixed campus application through the official CLI first')
        if path == '/daemon/application/start' and self.application.get('state') == 'running':
            # Starting our already running slot is a reconciliation request.
            # Readiness is still confirmed separately by the worker snapshot.
            return {'application': self.application}
        if path == '/daemon/devices/pair' and self.device.get('state') not in {'idle', 'failed', 'cancelled', 'expired', 'disconnected'}:
            raise RuntimeConflict('Device slot is occupied; do not pair again')
        try:
            return await self.request('POST', path, payload)
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code == 409:
                raise RuntimeConflict('Official Runtime rejected the operation') from exc
            raise RuntimeUnavailable('Official Runtime control failed') from exc

    async def close(self):
        await self.client.aclose()
