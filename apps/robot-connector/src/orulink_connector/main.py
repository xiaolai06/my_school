"""Contract-driven loopback bridge for official Runtime and one managed worker."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import secrets
import subprocess
import time
from contextlib import asynccontextmanager, suppress
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

from .business import BusinessDenied, SessionRegistry
from .config import Settings
from .protocol import (
    ROOT,
    canonical,
    dto,
    error,
    expired,
    frame,
    future,
    identifier,
    loads,
    remaining,
    success,
    utc,
)
from .runtime_adapter import RuntimeAdapter, RuntimeConflict, RuntimeUnavailable
from .storage import Store
from .voice_bridge import VoiceBridge, register_voice
from .motion_config import read_centers, save_centers, target_identity


async def body(request: Request, maximum=65536):
    content = bytearray()
    async for chunk in request.stream():
        content.extend(chunk)
        if len(content) > maximum:
            raise HTTPException(413, 'Request is too large')
    return bytes(content)


async def json_body(request: Request, name: str):
    if request.headers.get('content-type', '').split(';')[0] != 'application/json':
        raise HTTPException(415, 'Expected application/json')
    try:
        value = loads(await body(request))
        dto(name, value)
        return value
    except (ValueError, TypeError, KeyError, RecursionError) as exc:
        raise HTTPException(422, 'Invalid versioned request') from exc


def bootstrap_file(root, value):
    """Protect our newly allocated secret file; never repair the old app ACL."""
    path, temporary = root / 'worker-bootstrap.json', root / 'worker-bootstrap.part'
    if path.is_symlink() or temporary.is_symlink():
        raise ValueError('Unsafe bootstrap path')
    temporary.touch(mode=0o600, exist_ok=True)
    if os.name == 'nt':
        system = os.environ['SYSTEMROOT']
        who = subprocess.run([system + '\\System32\\whoami.exe', '/user', '/fo', 'csv', '/nh'], capture_output=True, text=True, check=True, timeout=5)
        sid = who.stdout.strip().split(',')[-1].strip('"')
        subprocess.run([system + '\\System32\\icacls.exe', str(temporary), '/inheritance:r', '/grant:r', '*' + sid + ':F', '*S-1-5-18:F'], check=True, capture_output=True, timeout=5)
    else:
        temporary.chmod(0o600)
    temporary.write_text(json.dumps(value), encoding='utf-8')
    temporary.replace(path)


class Bridge:
    def __init__(self, settings: Settings, runtime=None, backend_client=None):
        self.settings = settings
        self.store = Store(settings.root)
        self.worker_store = Store(settings.root / 'worker', recover=False)
        self.runtime = runtime or RuntimeAdapter(settings)
        self.client = backend_client or httpx.AsyncClient(timeout=3.0, follow_redirects=False, trust_env=False)
        self.generation = identifier('cg')
        self.worker_token = secrets.token_urlsafe(48)
        self.worker_generation: str | None = None
        self.ws: WebSocket | None = None
        self.snapshot: dict[str, Any] | None = None
        self.last_seen = 0.0
        self.sequence = 0
        self.send_lock = asyncio.Lock()
        self.admission_lock = asyncio.Lock()
        self.control_lock = asyncio.Lock()
        self.observation_lock = asyncio.Lock()
        self.observation_synced = False
        self.last_observation = 0.0
        self.rpc_slots = asyncio.Semaphore(4)
        self.observation: dict[str, Any] | None = None
        self.sessions = SessionRegistry()
        self.boot_expires = future(900)
        self.tasks = set()
        self.context_text = None
        self.last_delivery_error = None
        self.baseline = loads((ROOT / 'contracts/robot/v1/sdk-baseline.json').read_text(encoding='utf-8'))
        self.voice = VoiceBridge(self)
        self.command_busy = False
        self.delivery_wakeup = asyncio.Event()

    def spawn(self, coroutine):
        task = asyncio.create_task(coroutine)
        self.tasks.add(task)
        def finished(result):
            self.tasks.discard(result)
            if not result.cancelled():
                failure = result.exception()
                if failure:
                    logging.getLogger(__name__).error('Connector background task ended: %s', type(failure).__name__)
        task.add_done_callback(finished)

    def write_bootstrap(self):
        expires_at = future(900)
        host = '[' + self.settings.host + ']' if ':' in self.settings.host else self.settings.host
        bootstrap_file(self.settings.root, {
            'url': f'ws://{host}:{self.settings.port}/internal/worker', 'token': self.worker_token,
            'appId': self.settings.app_id, 'expiresAt': expires_at, 'dataRoot': str(self.settings.root), 'mode': self.settings.mode,
            'voiceModelDir': os.environ.get('ORULINK_VOICE_MODEL_DIR') or str(ROOT / '.data/robot-voice/models'),
            'motionCenter': self.settings.motion_center,
        })
        # Publish the new deadline only after the protected file was replaced.
        self.boot_expires = expires_at

    async def renew_bootstrap(self):
        """Keep CLI restarts usable while this authenticated connector is alive."""
        failed = False
        while True:
            await asyncio.sleep(60)
            if remaining(self.boot_expires) > 300:
                continue
            try:
                # Serialize with application_start. Windows ACL work must not
                # block worker heartbeats or the microphone lease watchdog.
                async with self.control_lock:
                    await asyncio.to_thread(self.write_bootstrap)
                failed = False
            except (OSError, ValueError, subprocess.SubprocessError):
                if not failed:
                    logging.getLogger(__name__).warning(
                        'Campus application startup credentials could not be refreshed; check the connector data directory or restart the connector.'
                    )
                failed = True

    def write_context(self):
        if self.observation is None:
            raise ValueError('Observation not initialized')
        value = {'connectorGeneration': self.generation, 'connectionEpoch': self.observation['robot']['connectionEpoch'], 'deviceSessionId': self.observation['deviceSessionId'], 'motionTarget':target_identity(self.runtime),
                 'observationFresh': not self.observation['runtime']['stale'] and self.observation['runtime']['state'] == 'ready' and not self.observation['robot']['stale'] and self.observation['robot']['state'] == 'connected',
                 'observedAt': self.observation['robot']['observedAt']}
        text = canonical(value)
        if text != self.context_text:
            path = self.settings.root / 'connection-context.json'
            temporary = self.settings.root / 'connection-context.part'
            if path.is_symlink() or temporary.is_symlink():
                raise ValueError('Unsafe connection context path')
            temporary.write_text(text, encoding='utf-8')
            # Windows readers can briefly prevent atomic replacement. Retry
            # the file operation, never retry a physical robot command here.
            for attempt in range(5):
                try:
                    temporary.replace(path)
                    break
                except PermissionError:
                    if attempt == 4:
                        raise
                    time.sleep(0.025 * (attempt + 1))
            self.context_text = text

    async def observe(self):
        async with self.observation_lock:
            try:
                result = await self._observe()
            except Exception:
                self.observation_synced = False
                raise
            self.last_observation = time.monotonic()
            self.observation_synced = True
            return result

    async def _observe(self):
        previous = self.observation['robot']['connectionEpoch'] if self.observation else None
        if self.settings.mode == 'simulated':
            if self.observation is None:
                self.observation = {'runtime': {'state': 'ready', 'sdkVersion': '0.1.10', 'buildId': 'simulated', 'launchId': self.generation, 'observedAt': utc(), 'stale': False}, 'robot': {'state': 'connected', 'connectionEpoch': identifier('ce'), 'observedAt': utc(), 'stale': False}, 'deviceSessionId': identifier('ds'), 'lastError': None}
            self.observation['runtime']['observedAt'] = utc()
            self.observation['robot']['observedAt'] = utc()
        else:
            self.observation = await self.runtime.observe()
        await asyncio.to_thread(self.write_context)
        if previous and previous != self.observation['robot']['connectionEpoch']:
            for item in self.sessions.sessions.values():
                if item['state'] == 'active':
                    item['state'] = 'revoked'
            if self.ws:
                reason = 'runtime_observation_lost' if self.observation['robot']['state'] == 'unknown' else 'device_connection_changed'
                print('WORKER_DISCONNECT ' + reason + ': fresh device identity could not be retained', flush=True)
                await self.ws.close(code=1001, reason=reason)
        return self.observation

    def status(self):
        fresh = bool(self.ws and self.snapshot and time.monotonic() - self.last_seen < 6)
        if self.snapshot and not -3 <= -remaining(self.snapshot['observedAt']) <= 6:
            fresh = False
        observed = self.observation or {'runtime': {'state': 'unknown', 'sdkVersion': None, 'buildId': None, 'launchId': None, 'observedAt': None, 'stale': True}, 'robot': {'state': 'unknown', 'connectionEpoch': None, 'observedAt': None, 'stale': True}, 'deviceSessionId': None, 'lastError': None}
        observed = loads(canonical(observed))
        if not self.observation_synced or time.monotonic() - self.last_observation > 8:
            observed['runtime']['stale'] = True
            observed['robot']['stale'] = True
            observed['lastError'] = error('STATUS_STALE', '设备连接状态尚未同步，控制已暂停；正在重新检查')
        ready = bool(fresh and self.snapshot and self.snapshot['sdkChannelState'] == 'ready'
                     and not observed['robot']['stale'] and not observed['runtime']['stale'])
        result = {
            'connectorId': self.settings.connector_id, 'mode': self.settings.mode,
            'identityScope': 'local_session', 'hardwareDeviceId': None,
            'connector': {'state': 'ready', 'generation': self.generation, 'observedAt': utc(), 'stale': False},
            **observed,
            'application': {'state': 'ready' if ready else 'unknown' if self.ws else 'not_running', 'workerGeneration': self.worker_generation,
                            'sdkVersion': '0.1.10' if fresh else None, 'observedAt': self.snapshot['observedAt'] if self.snapshot else None, 'stale': not fresh},
            'capabilities': self.snapshot['capabilities'] if fresh and self.snapshot else [],
            'observedAt': observed['robot']['observedAt'], 'stale': not ready or observed['robot']['stale'],
        }
        if fresh and self.snapshot and self.snapshot.get('lastError') and not result.get('lastError'):
            result['lastError'] = self.snapshot['lastError']
        if self.snapshot:
            for name in ('telemetry', 'motion'):
                if name in self.snapshot:
                    result[name] = loads(canonical(self.snapshot[name]))
            if 'motion' in result:
                result['motion']['stale'] = not fresh or observed['robot']['stale']
            if 'telemetry' in result:
                result['telemetry']['battery']['stale'] = not fresh or observed['robot']['stale'] or not result['telemetry']['battery']['supported']
        dto('PhysicalStatus', result)
        return result

    async def send(self, kind, data, epoch):
        async with self.send_lock:
            if not self.ws:
                raise ValueError('Worker is not connected')
            self.sequence += 1
            value = {'contractVersion': 1, 'messageId': identifier('msg'), 'sequence': self.sequence,
                     'workerGeneration': self.worker_generation, 'connectionEpoch': epoch, 'sentAt': utc(), 'kind': kind, 'data': data}
            frame(value, 'connector')
            await self.ws.send_json(value)

    async def backend(self, path, data, schema):
        if not self.settings.backend_token:
            raise ValueError('Backend ingress authentication is not configured')
        async with self.client.stream('POST', self.settings.backend_url + path, json=data, headers={'Authorization': 'Bearer ' + self.settings.backend_token}) as response:
            response.raise_for_status()
            if self.settings.mode == 'real' and response.headers.get('x-orulink-data-mode') == 'fixture':
                raise ValueError('Fixture backend may never authorize real hardware')
            content = bytearray()
            async for chunk in response.aiter_bytes():
                content.extend(chunk)
                if len(content) > 65536:
                    raise ValueError('Backend response is too large')
            envelope = loads(bytes(content))
        if not isinstance(envelope, dict) or not envelope.get('ok') or 'meta' not in envelope:
            raise ValueError('Backend rejected/versioned response missing')
        dto('ResponseMeta', envelope['meta'])
        dto(schema, envelope['data'])
        return envelope['data']

    def collect_worker_events(self):
        for value in self.worker_store.pending():
            frame(value, 'worker')
            if value['kind'].startswith('command.') or value['kind'] == 'artifact.ready':
                cid = value['data']['commandId']
                known = self.store.command(cid)
                if not known or known['dispatch']['workerGeneration'] != value['workerGeneration'] or known['dispatch']['connectionEpoch'] != value['connectionEpoch']:
                    raise ValueError('Unowned worker journal evidence')
                if value['kind'] == 'command.result':
                    result = value['data']
                    self.store.state(cid, result['execution']['state'], result)
                elif value['kind'] == 'command.started' and known['state'] == 'accepted':
                    self.store.state(cid, 'running')
            self.store.spool(value)
            self.worker_store.ack([value['messageId']])  # Same-host durable handoff, not SDK replay.

    async def authorize(self, data, epoch):
        row = self.store.command(data['commandId'])
        if not row or row['dispatch']['workerGeneration'] != data['workerGeneration'] or row['dispatch']['connectionEpoch'] != epoch:
            raise ValueError('Unknown execution ownership')
        try:
            permit = await self.backend('/internal/v1/robot/commands/' + data['commandId'] + '/authorize-execution', data, 'Permit')
        except (httpx.HTTPError, ValueError, KeyError):
            permit = {'commandId': data['commandId'], 'allowed': False, 'connectionEpoch': epoch, 'grantRevision': row['dispatch']['grantRevision'], 'expiresAt': future(1), 'error': error('CONNECTOR_UNAVAILABLE', 'Execution authority unavailable')}
        await self.send('command.authorization', permit, epoch)

    async def business_request(self, data, epoch):
        try:
            async with self.rpc_slots:
                session = self.sessions.require(data['businessSessionId'], data['tool'], self.status())
                if session['connectionEpoch'] != epoch:
                    raise BusinessDenied('Wrong business epoch')
                response = await self.backend('/internal/v1/robot/business/requests', data, 'BusinessResponsePayload')
                if response['requestId'] != data['requestId'] or response['tool'] != data['tool']:
                    raise BusinessDenied('Backend response identity mismatch')
                self.sessions.require(data['businessSessionId'], data['tool'], self.status())
        except (httpx.HTTPError, ValueError, KeyError):
            response = {'requestId': data['requestId'], 'tool': data['tool'], 'ok': False, 'error': error('DEVICE_NOT_AUTHORIZED', 'Delegation denied, expired, or backend unavailable')}
        await self.send('business.response', response, epoch)

    async def deliver_events(self):
        # Command completion should reach the page independently of slower
        # Runtime observations. Durable event IDs make retries idempotent.
        while True:
            self.delivery_wakeup.clear()
            try:
                self.collect_worker_events()
                pending = self.store.pending()
            except Exception as exc:
                self.last_delivery_error = 'BACKEND_UNAVAILABLE'
                logging.getLogger(__name__).warning('Robot event collection will retry: %s', type(exc).__name__)
                await asyncio.sleep(2)
                continue
            if pending:
                try:
                    ack = await self.backend('/internal/v1/robot/events/batches', {'contractVersion': 1, 'connectorGeneration': self.generation, 'events': pending}, 'WorkerAck')
                    ids = ack['acceptedMessageIds'] + ack['duplicateMessageIds'] + [v['messageId'] for v in ack['rejected']]
                    if len(set(ids)) != len(ids) or not set(ids) <= {v['messageId'] for v in pending}:
                        raise ValueError('Invalid event acknowledgement')
                    self.store.ack(ids)
                    self.last_delivery_error = 'BACKEND_EVENT_REJECTED' if ack['rejected'] else None
                except Exception as exc:
                    self.last_delivery_error = 'BACKEND_UNAVAILABLE'
                    logging.getLogger(__name__).warning('Robot event delivery will retry: %s', type(exc).__name__)
                    # Keep the durable batch and bound retries during outages.
                    await asyncio.sleep(1)
            try:
                await asyncio.wait_for(self.delivery_wakeup.wait(), timeout=2)
            except TimeoutError:
                pass

    async def loops(self):
        while True:
            try:
                await self.observe()
            except Exception as exc:
                self.observation_synced = False
                logging.getLogger(__name__).warning('Connection observation will retry: %s', type(exc).__name__)
            try:
                if self.ws and time.monotonic() - self.last_seen >= 6:
                    print('WORKER_DISCONNECT worker_heartbeat_timeout', flush=True)
                    await self.ws.close(code=1011, reason='worker_heartbeat_timeout')
                self.collect_worker_events()
                self.store.collect_expired()
                self.worker_store.collect_expired()
                for item in self.sessions.sessions.values():
                    if item['state'] == 'active' and expired(item['expiresAt']):
                        item['state'] = 'expired'
                        if self.ws:
                            await self.send('session.revoked', {'businessSessionId': item['id'], 'reason': 'expired'}, item['connectionEpoch'])
            except Exception as exc:
                logging.getLogger(__name__).warning('Connector maintenance will retry: %s', type(exc).__name__)
            await asyncio.sleep(2)

    async def close(self):
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        if self.ws:
            with suppress(RuntimeError):
                await self.ws.close(code=1001, reason='connector_stopping')
        self.store.close()
        self.worker_store.close()
        await self.client.aclose()
        await self.runtime.close()


def operation(operation_id, kind, state, expiry=None):
    now = utc()
    return {'id': operation_id, 'version': 1, 'createdAt': now, 'updatedAt': now, 'kind': kind, 'state': state, 'deviceSessionId': None, 'expiresAt': expiry or future(90), 'error': None}


def create_app(settings: Settings | None = None, *, runtime=None, backend_client=None, background=True, bootstrap=True):
    configured = settings or Settings.from_environment()
    bridge: Bridge

    @asynccontextmanager
    async def lifespan(app):
        nonlocal bridge
        bridge = Bridge(configured, runtime, backend_client)
        app.state.bridge = bridge
        if bootstrap and configured.token and configured.backend_token:
            bridge.write_bootstrap()
        await bridge.observe()
        if background:
            bridge.spawn(bridge.loops())
            bridge.spawn(bridge.deliver_events())
            if bootstrap and configured.token and configured.backend_token:
                bridge.spawn(bridge.renew_bootstrap())
        try:
            yield
        finally:
            await bridge.close()

    app = FastAPI(title='ORULINK Runtime Bridge', docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request, exc):
        codes = {401: 'UNAUTHORIZED', 404: 'NOT_FOUND', 409: 'VERSION_CONFLICT', 413: 'UPLOAD_TOO_LARGE', 415: 'VALIDATION_FAILED', 422: 'VALIDATION_FAILED', 503: 'CONNECTOR_UNAVAILABLE'}
        result = {'ok': False, 'error': error(codes.get(exc.status_code, 'INTERNAL_ERROR'), 'Private request rejected'), 'meta': success(None)['meta']}
        return JSONResponse(result, status_code=exc.status_code)

    @app.exception_handler(ValueError)
    async def invalid(request, exc):
        return await http_error(request, HTTPException(409, 'Invalid/stale request'))

    @app.exception_handler(RuntimeUnavailable)
    async def unavailable(request, exc):
        return await http_error(request, HTTPException(503, 'Runtime unavailable'))

    @app.exception_handler(RuntimeConflict)
    async def conflict(request, exc):
        return await http_error(request, HTTPException(409, 'Runtime conflict'))

    @app.exception_handler(Exception)
    async def internal(request, exc):
        return await http_error(request, HTTPException(503, 'Private bridge unavailable'))

    @app.middleware('http')
    async def authentication(request, call_next):
        if request.url.path.startswith('/internal/'):
            if not configured.token:
                return await http_error(request, HTTPException(503, 'Authentication not configured'))
            token = bridge.worker_token if request.url.path.startswith('/internal/voice/worker/') else configured.token
            if not secrets.compare_digest(request.headers.get('authorization', '').encode(), ('Bearer ' + token).encode()):
                return await http_error(request, HTTPException(401, 'Invalid credentials'))
        return await call_next(request)

    @app.get('/health')
    async def health():
        status = bridge.status()
        return success({'status': 'ok', 'phase': 'integrated', 'version': '0.2.0', 'hardwareReady': configured.mode == 'real' and not status['stale'] and status['robot']['state'] == 'connected'})

    @app.get('/internal/status')
    async def status():
        return success(bridge.status())

    @app.post('/internal/commands', status_code=202)
    async def submit(request: Request):
        command = (await json_body(request, 'PrivateCommand'))['command']
        known = bridge.store.command(command['commandId'])
        if known:
            bridge.store.claim(command)  # Conflicting parameters must fail, even for expired duplicates.
            return success({'commandId': command['commandId'], 'state': 'duplicate', 'error': None})
        if bridge.voice.active():
            raise HTTPException(409, 'Voice session owns hardware; stop voice before manual commands')
        snapshot = bridge.status()
        if snapshot['stale'] or snapshot['robot']['state'] != 'connected' or command['deviceSessionId'] != snapshot['deviceSessionId'] or command['connectionEpoch'] != snapshot['robot']['connectionEpoch'] or command['workerGeneration'] != bridge.worker_generation or expired(command['expiresAt']):
            raise HTTPException(409, 'Stale target/expired command')
        if not any(c['name'] == command['type'] and c['state'] in {'advertised', 'verified'} for c in snapshot['capabilities']):
            raise HTTPException(409, 'Capability not advertised')
        bridge.store.claim(command)
        bridge.command_busy = True
        try:
            await bridge.send('command.submit', {'command': command}, command['connectionEpoch'])
        except Exception as exc:
            bridge.store.state(command['commandId'], 'unknown')
            raise HTTPException(503, 'Delivery unknown; do not replay') from exc
        return success({'commandId': command['commandId'], 'state': 'accepted', 'error': None})

    @app.put('/internal/motion/settings')
    async def motion_settings(request: Request):
        data = await json_body(request, 'MotionSettingsInput')
        async with bridge.control_lock:
            snapshot = bridge.status()
            if (snapshot['stale'] or snapshot['deviceSessionId'] != data['deviceSessionId']
                    or bridge.voice.active() or bridge.command_busy):
                raise HTTPException(409, 'Hardware target is busy or stale')
            if not snapshot.get('motion', {}).get('supported'):
                raise HTTPException(409, 'Motion is not advertised by this firmware')
            target = target_identity(bridge.runtime)
            centers, version, source = read_centers(bridge.settings.root, target, bridge.settings.motion_center)
            desired = (data['panCenter'], data['tiltCenter'])
            if version == data['expectedVersion'] + 1 and centers == desired and source == 'saved':
                return success({'version':version,'panCenter':desired[0],'tiltCenter':desired[1]})
            if version != data['expectedVersion']:
                raise HTTPException(409, 'Motion settings changed')
            saved = save_centers(bridge.settings.root, target, version, *desired)
            return success({'version':saved['version'],'panCenter':desired[0],'tiltCenter':desired[1]})

    @app.post('/internal/command-resource-releases')
    async def command_resource_releases(request: Request):
        value = await json_body(request, 'CommandResourceReleaseQueryInput')
        physical = bridge.status()
        if physical['stale'] or physical['application']['state'] != 'ready' or any(
                value[key] != expected for key, expected in (
                    ('deviceSessionId', physical['deviceSessionId']),
                    ('connectionEpoch', physical['robot']['connectionEpoch']),
                    ('workerGeneration', bridge.worker_generation))):
            raise HTTPException(409, 'Recovery observations are stale or target changed')
        proofs = []
        for command_id in value['commandIds']:
            row = bridge.store.command(command_id)
            proof = bridge.worker_store.resource_release(command_id)
            if not row or not proof:
                continue
            if proof['source'] == 'simulated_reset' and bridge.settings.mode != 'simulated':
                continue
            dispatch = row['dispatch']
            if (dispatch['deviceSessionId'] != value['deviceSessionId']
                    or dispatch['connectionEpoch'] != value['connectionEpoch']
                    or dispatch['workerGeneration'] == bridge.worker_generation
                    or proof['previousWorkerGeneration'] != dispatch['workerGeneration']
                    or proof['connectionEpoch'] != dispatch['connectionEpoch']
                    or proof['commandId'] != command_id):
                continue
            dto('CommandResourceRelease', proof)
            proofs.append(proof)
        result = {**{key: value[key] for key in ('deviceSessionId', 'connectionEpoch', 'workerGeneration')}, 'items': proofs}
        dto('CommandResourceReleaseBatch', result)
        return success(result)

    @app.get('/internal/commands/{command_id}')
    async def get_command(command_id: str):
        bridge.collect_worker_events()
        row = bridge.store.command(command_id)
        if not row:
            raise HTTPException(404, 'Command not found')
        dto('ConnectorCommandStatus', row)
        return success(row)

    @app.get('/internal/face-tracking/{command_id}')
    async def face_tracking_preview(command_id: str):
        if not command_id.startswith('cmd_') or len(command_id) > 96 or not all(c.isalnum() or c in '_-' for c in command_id):
            raise HTTPException(422, 'Invalid tracking command')
        row = bridge.store.command(command_id)
        physical = bridge.status()
        if (not row or row['dispatch']['type'] != 'face_tracking.run' or row['state'] != 'running'
                or physical['stale'] or row['dispatch']['connectionEpoch'] != physical['robot']['connectionEpoch']
                or row['dispatch']['workerGeneration'] != bridge.worker_generation):
            raise HTTPException(409, 'Tracking target is not active')
        path = bridge.worker_store.root / ('face_' + command_id + '.json')
        if not path.exists():
            return success({'commandId':command_id,'waiting':True})
        if path.is_symlink() or path.stat().st_size > 65536:
            raise HTTPException(422, 'Invalid preview')
        data = loads(path.read_text(encoding='utf-8'))
        if data.get('commandId') != command_id or remaining(data['observedAt']) < -2:
            return success({'commandId':command_id,'waiting':True})
        return success(data)

    def camera_target(command_id):
        if not command_id.startswith('cmd_') or len(command_id) > 96 or not all(c.isalnum() or c in '_-' for c in command_id):
            raise HTTPException(422, 'Invalid camera command')
        row, physical = bridge.store.command(command_id), bridge.status()
        if (not row or row['dispatch']['type'] != 'camera.run' or row['state'] != 'running'
                or physical['stale'] or row['dispatch']['connectionEpoch'] != physical['robot']['connectionEpoch']
                or row['dispatch']['workerGeneration'] != bridge.worker_generation):
            raise HTTPException(409, 'Camera target is not active')
        return row

    @app.get('/internal/camera/{command_id}')
    async def camera_preview(command_id: str):
        camera_target(command_id)
        path = bridge.worker_store.root / ('camera_' + command_id + '.json')
        if not path.exists():
            return success({'commandId':command_id,'waiting':True})
        if path.is_symlink() or path.stat().st_size > 65536:
            raise HTTPException(422, 'Invalid camera preview')
        data = loads(path.read_text(encoding='utf-8'))
        if data.get('commandId') != command_id or remaining(data['observedAt']) < -2:
            return success({'commandId':command_id,'waiting':True})
        return success(data)

    @app.post('/internal/camera/{command_id}/finish')
    async def camera_finish(command_id: str):
        camera_target(command_id)
        path = bridge.worker_store.root / ('camera_' + command_id + '.finish')
        if path.is_symlink():
            raise HTTPException(422, 'Invalid finish marker')
        path.write_text('finish', encoding='utf-8')
        return success({'commandId':command_id,'finishing':True})

    @app.post('/internal/commands/{command_id}/cancel', status_code=202)
    async def cancel(command_id: str, request: Request):
        value = await json_body(request, 'VersionInput')
        row = bridge.store.command(command_id)
        if not row:
            raise HTTPException(404, 'Command not found')
        if value['expectedVersion'] != row['version']:
            raise HTTPException(409, 'Private journal version changed')
        if row['state'] in {'succeeded', 'failed', 'cancelled'}:
            return success({'commandId': command_id, 'state': 'duplicate', 'error': None})
        dispatch = row['dispatch']
        if dispatch['workerGeneration'] != bridge.worker_generation or dispatch['connectionEpoch'] != bridge.status()['robot']['connectionEpoch']:
            raise HTTPException(409, 'Cannot cancel a different worker/epoch')
        await bridge.send('command.cancel', {'commandId': command_id}, dispatch['connectionEpoch'])
        return success({'commandId': command_id, 'state': 'accepted', 'error': None})

    @app.get('/internal/artifacts/{artifact_id}/content')
    async def artifact(artifact_id: str):
        try:
            metadata, content = bridge.worker_store.content(artifact_id)
        except (ValueError, OSError) as exc:
            raise HTTPException(404, 'Artifact unavailable') from exc
        return Response(content, media_type=metadata['mimeType'], headers={'X-Content-Sha256': metadata['sha256'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})

    @app.post('/internal/playback-assets')
    async def playback(request: Request):
        content = await body(request, 4194304)
        digest = hashlib.sha256(content).hexdigest()
        if not secrets.compare_digest(request.headers.get('x-content-sha256', ''), digest):
            raise HTTPException(422, 'Content hash mismatch')
        item = bridge.store.artifact(identifier('playback'), content, 'audio/wav', playback=True)
        result = {'assetId': item['artifactId'], 'mimeType': item['mimeType'], 'sizeBytes': len(content), 'sha256': digest, 'expiresAt': item['expiresAt']}
        dto('PlaybackAsset', result)
        return success(result)

    async def application(request, kind):
        value = await json_body(request, 'PrivateApplicationStart')
        async with bridge.control_lock:
            existing = bridge.store.operation(value['operationId'])
            if existing:
                if existing[0]['kind'] != kind:
                    raise HTTPException(409, 'Operation ID conflict')
                return success(existing[0])
            if configured.mode != 'real':
                raise HTTPException(409, 'Simulation worker must be explicitly started by developer')
            result = operation(value['operationId'], kind, 'accepted')
            ctx = {'generation': bridge.generation, 'runtimeIdentity': None}
            bridge.store.save_operation(result, ctx)
            try:
                if kind == 'application_start':
                    bridge.write_bootstrap()
                await bridge.runtime.control('/daemon/application/' + ('start' if kind == 'application_start' else 'stop'), {})
                ctx['runtimeIdentity'] = bridge.runtime.runtime_identity
                bridge.store.save_operation(result, ctx)
            except RuntimeConflict:
                result.update(state='failed', error=error('RUNTIME_CONFLICT', 'Select the fixed campus application through the official CLI; inspect Runtime ownership before retrying'))
                bridge.store.save_operation(result, ctx)
            except Exception:
                result.update(state='unknown', error=error('COMMAND_RESULT_UNKNOWN', 'Application control result unknown; do not repeat with a new ID'))
                bridge.store.save_operation(result, ctx)
            return success(result)

    @app.post('/internal/application/start', status_code=202)
    async def start(request: Request):
        return await application(request, 'application_start')

    @app.post('/internal/application/stop', status_code=202)
    async def stop(request: Request):
        return await application(request, 'application_stop')

    @app.post('/internal/pairings', status_code=202)
    async def pair(request: Request):
        value = await json_body(request, 'PrivatePairing')
        async with bridge.control_lock:
            existing = bridge.store.operation(value['operationId'])
            if existing:
                if existing[0]['kind'] != 'pair':
                    raise HTTPException(409, 'Operation ID conflict')
                return success(existing[0])
            if configured.mode != 'real' or expired(value['expiresAt']):
                raise HTTPException(409, 'Real pairing must be unexpired')
            result = operation(value['operationId'], 'pair', 'accepted', value['expiresAt'])
            # Pairing code is deliberately absent from persistent context/digest/logs.
            ctx = {'generation': bridge.generation, 'runtimeIdentity': None, 'requestId': None}
            bridge.store.save_operation(result, ctx)
            try:
                response = await bridge.runtime.control('/daemon/devices/pair', {'pairing_code': value['pairingCode'], 'target_mode': 'python_sdk'})
                ctx['requestId'] = response['device']['request_id']
                ctx['runtimeIdentity'] = bridge.runtime.runtime_identity
                if not ctx['requestId']:
                    raise ValueError('Missing pairing correlation')
                bridge.store.save_operation(result, ctx)
            except RuntimeConflict:
                result.update(state='failed', error=error('RUNTIME_CONFLICT', 'Pairing was rejected; inspect the occupied device slot'))
                bridge.store.save_operation(result, ctx)
            except Exception:
                result.update(state='unknown', error=error('COMMAND_RESULT_UNKNOWN', 'Pairing acceptance unknown; inspect original operation'))
                bridge.store.save_operation(result, ctx)
            return success(result)

    async def refresh_operation(operation_id):
        record = bridge.store.operation(operation_id)
        if not record:
            raise HTTPException(404, 'Operation not found')
        result, ctx = record
        if result['state'] in {'accepted', 'running'}:
            previous = canonical(result)
            if ctx['generation'] != bridge.generation:
                result['state'] = 'unknown'
            elif expired(result['expiresAt']):
                result['state'] = 'expired'
            else:
                await bridge.observe()
                same_runtime = ctx['runtimeIdentity'] == list(bridge.runtime.runtime_identity or ())
                if result['kind'] == 'pair' and same_runtime and ctx.get('requestId') == bridge.runtime.device.get('request_id'):
                    if bridge.observation['robot']['state'] == 'connected':
                        result.update(state='succeeded', deviceSessionId=bridge.observation['deviceSessionId'])
                    elif bridge.runtime.device.get('state') == 'failed':
                        result.update(state='failed', error=error('RUNTIME_UNAVAILABLE', 'Pairing failed'))
                    elif bridge.runtime.device.get('state') in {'cancelled', 'expired'}:
                        result['state'] = bridge.runtime.device['state']
                elif same_runtime and (
                    (result['kind'] == 'application_start' and bridge.status()['application']['state'] == 'ready')
                    or (result['kind'] == 'application_stop' and bridge.runtime.application.get('state') in {'stopped', 'not_running'})
                ):
                    result['state'] = 'succeeded'
            if canonical(result) != previous:
                result.update(version=result['version'] + 1, updatedAt=utc())
                bridge.store.save_operation(result, ctx)
        return result, ctx

    @app.get('/internal/operations/{operation_id}')
    async def get_operation(operation_id: str):
        return success((await refresh_operation(operation_id))[0])

    @app.post('/internal/operations/{operation_id}/cancel', status_code=202)
    async def cancel_operation(operation_id: str, request: Request):
        value = await json_body(request, 'VersionInput')
        result, ctx = await refresh_operation(operation_id)
        if result['version'] != value['expectedVersion'] or result['kind'] != 'pair' or result['state'] not in {'accepted', 'running'}:
            raise HTTPException(409, 'Pairing can no longer be cancelled')
        if ctx.get('requestId') != bridge.runtime.device.get('request_id'):
            raise HTTPException(409, 'Pairing request changed')
        response = await bridge.runtime.control('/daemon/devices/pair/cancel', {})
        device = response.get('device', {})
        if device.get('state') != 'cancelled' or device.get('online') is not False:
            result.update(state='unknown', version=result['version'] + 1, updatedAt=utc(), error=error('COMMAND_RESULT_UNKNOWN', 'Pairing cancellation not confirmed'))
            bridge.store.save_operation(result, ctx)
            return success(result)
        result.update(state='cancelled', version=result['version'] + 1, updatedAt=utc())
        bridge.store.save_operation(result, ctx)
        return success(result)

    @app.post('/internal/business-sessions')
    async def install(request: Request):
        value = (await json_body(request, 'PrivateBusinessInstall'))['session']
        bridge.sessions.install(value, bridge.status())
        return success(value)

    @app.delete('/internal/business-sessions/{session_id}')
    async def revoke(session_id: str, request: Request):
        value = await json_body(request, 'VersionInput')
        session = bridge.sessions.revoke(session_id, value['expectedVersion'])
        if bridge.ws:
            await bridge.send('session.revoked', {'businessSessionId': session_id, 'reason': 'grant_revoked'}, session['connectionEpoch'])
        return success({'id': session_id, 'deleted': True, 'version': session['version']})

    @app.post('/internal/business-events')
    async def invalidate(request: Request):
        value = await json_body(request, 'BusinessInvalidation')
        session = bridge.sessions.sessions.get(value['businessSessionId'])
        if not session or session['state'] != 'active' or expired(session['expiresAt']):
            raise HTTPException(409, 'Delegation unavailable')
        await bridge.send('business.invalidate', value, session['connectionEpoch'])
        return success({})

    @app.websocket('/internal/worker')
    async def worker(ws: WebSocket):
        async with bridge.admission_lock:
            if ws.headers.get('origin') is not None or not configured.token or not configured.backend_token or expired(bridge.boot_expires) or bridge.ws or not secrets.compare_digest(ws.headers.get('authorization', '').encode(), ('Bearer ' + bridge.worker_token).encode()):
                await ws.close(code=1008)
                return
            await ws.accept()
            bridge.ws = ws  # Reserve immediately, including the bounded hello window.
        sequence = 0
        try:
            hello = loads(await asyncio.wait_for(ws.receive_text(), 5))
            frame(hello, 'worker')
            if hello['kind'] != 'worker.hello' or hello['data']['appId'] != configured.app_id or hello['data']['sdkFingerprint'] != bridge.baseline['fingerprintSha256']:
                raise ValueError('Worker identity mismatch')
            bridge.worker_generation = hello['workerGeneration']
            bridge.sequence = 0
            sequence = hello['sequence']
            bridge.last_seen = time.monotonic()
            while True:
                raw = await ws.receive_text()
                if len(raw.encode('utf-8')) > 65536:
                    raise ValueError('Oversized frame')
                value = loads(raw)
                frame(value, 'worker')
                if value['workerGeneration'] != bridge.worker_generation or value['sequence'] <= sequence:
                    raise ValueError('Old worker or sequence')
                sequence = value['sequence']
                bridge.last_seen = time.monotonic()
                kind, data = value['kind'], value['data']
                if kind in {'worker.ready', 'device.snapshot'}:
                    bridge.snapshot = data['snapshot']
                elif kind == 'worker.heartbeat':
                    bridge.command_busy = bool(data['activeCommandId'] or data['queueDepth'])
                    if data['cleanupPending'] and bridge.snapshot:
                        bridge.snapshot['sdkChannelState'] = 'unknown'
                elif kind == 'command.authorize':
                    bridge.spawn(bridge.authorize(data, value['connectionEpoch']))
                elif kind == 'business.request':
                    bridge.spawn(bridge.business_request(data, value['connectionEpoch']))
                elif kind in {'command.accepted', 'command.started', 'command.result', 'command.cancel-status', 'artifact.ready', 'input.event', 'worker.draining'}:
                    if value['connectionEpoch'] != bridge.status()['robot']['connectionEpoch']:
                        raise ValueError('Old connection epoch')
                    if kind.startswith('command.') or kind == 'artifact.ready':
                        row = bridge.store.command(data['commandId'])
                        if not row or row['dispatch']['workerGeneration'] != bridge.worker_generation or row['dispatch']['connectionEpoch'] != value['connectionEpoch']:
                            raise ValueError('Wrong command ownership')
                        if kind == 'command.started' and row['state'] == 'accepted':
                            bridge.store.state(data['commandId'], 'running')
                        if kind == 'command.result':
                            bridge.store.state(data['commandId'], data['execution']['state'], data)
                    bridge.store.spool(value)
                    bridge.delivery_wakeup.set()
                else:
                    raise ValueError('Unsupported worker message')
        except (WebSocketDisconnect, asyncio.TimeoutError, ValueError, KeyError, TypeError, RuntimeError):
            with suppress(RuntimeError):
                await ws.close(code=1008)
        finally:
            if bridge.ws is ws:
                bridge.ws = None
                bridge.snapshot = None
                for session in bridge.sessions.sessions.values():
                    if session['state'] == 'active':
                        session['state'] = 'revoked'

    register_voice(app, lambda: bridge, body)
    return app
