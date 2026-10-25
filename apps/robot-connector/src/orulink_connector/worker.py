"""Managed worker: serial hardware dispatcher, independent stop and typed RPC.

SDK threads are bounded at await, not falsely cancelled. Durable facts can be
collected by the local connector even if the WS outcome message is lost.
"""
from __future__ import annotations

import asyncio
import json
from contextlib import suppress
from pathlib import Path
from urllib.parse import urlsplit

import websockets
from websockets.exceptions import ConnectionClosed

from .adapters import (
    ActionCancelled,
    ActionFailed,
    OutcomeUnknown,
    SDKAdapter as SDKAdapter,
    SimulatedAdapter as SimulatedAdapter,
    sdk_baseline as sdk_baseline,
    is_sdk_error,
)
from .blocking import DaemonExecutor, call_blocking
from .business import BusinessClient, RobotFeatures
from .protocol import (
    ROOT,
    dto,
    error,
    expired,
    frame,
    identifier,
    loads,
    remaining,
)
from .storage import Store
from .voice_worker import VoiceWorker
from .motion_config import read_centers

CRITICAL = frozenset({'command.accepted', 'command.started', 'command.result', 'command.cancel-status', 'artifact.ready', 'input.event', 'worker.draining'})


class Worker:
    def __init__(self, bootstrap, adapter, app=None):
        self.boot = bootstrap
        self.adapter = adapter
        self.app = app
        self.root = Path(bootstrap['dataRoot'])
        self.store = Store(self.root / 'worker')
        self.assets = Store(self.root, recover=False)
        self.queue = asyncio.Queue(maxsize=20)
        self.generation = identifier('wg')
        self.epoch = None
        self.sequence = 0
        self.send_lock = asyncio.Lock()
        self.permits = {}
        self.active = None
        self.cancelled = set()
        self.ws = None
        self.context = (None, None)
        self.stopping = False
        self.snapshot_executor = None
        self.snapshot_state = None
        self.snapshot_failure = None
        self.recovery_epoch = None
        self.recovering = False
        self.business = BusinessClient(self.send, lambda: self.epoch)
        self.features = RobotFeatures(self.business)
        self.voice = VoiceWorker(self)

    def connection_context(self):
        try:
            path = self.root / 'connection-context.json'
            if path.is_symlink() or path.stat().st_size > 4096:
                raise ValueError('Unsafe connection context')
            data = loads(path.read_text(encoding='utf-8'))
            dto('Id', data['connectionEpoch'])
            return data['connectionEpoch']
        except (OSError, ValueError, KeyError):
            return None

    def connection_fresh(self):
        """Retained identity fences cleanup; only a fresh observation allows work."""
        try:
            path = self.root / 'connection-context.json'
            if path.is_symlink() or path.stat().st_size > 4096:
                return False
            data = loads(path.read_text(encoding='utf-8'))
            return bool(data.get('observationFresh') is True and data.get('observedAt') and
                        -6 <= remaining(data['observedAt']) <= 3 and
                        data.get('connectionEpoch') == self.epoch)
        except (OSError, ValueError, KeyError, TypeError):
            return False

    async def send(self, kind, data, epoch=None):
        from .protocol import utc
        async with self.send_lock:
            self.sequence += 1
            value = {'contractVersion': 1, 'messageId': identifier('msg'), 'sequence': self.sequence, 'workerGeneration': self.generation,
                     'connectionEpoch': epoch if epoch is not None else self.epoch, 'sentAt': utc(), 'kind': kind, 'data': data}
            frame(value, 'worker')
            if kind in CRITICAL:
                self.store.spool(value)  # Persist event identity before attempting WS.
            if self.ws is None:
                raise RuntimeError('Worker channel not connected')
            await self.ws.send(json.dumps(value, ensure_ascii=False))

    async def observed_snapshot(self):
        # Pairing belongs to Runtime. No confirmed epoch means there is no
        # device to query yet; the managed process can still wait for pairing.
        snapshot = {'observedAt': None, 'sdkChannelState': 'unknown',
                    'reportedModel': None, 'reportedFirmware': None,
                    'reportedResourceVersion': None, 'capabilities': [], 'resourceOwners': []}
        expected_epoch = self.epoch
        if expected_epoch and self.connection_fresh():
            if hasattr(self.adapter, 'configure_motion'):
                try:
                    context = loads((self.root / 'connection-context.json').read_text(encoding='utf-8'))
                    centers, version, source = read_centers(self.root, context.get('motionTarget'), self.boot.get('motionCenter'))
                    self.adapter.configure_motion(centers, version, source)
                except (OSError, ValueError, KeyError):
                    pass
            if self.snapshot_executor is None:
                self.snapshot_executor = DaemonExecutor('orulink-sdk-observer')
            # A timed-out SDK thread may still be running. Keep one read lane
            # and report unknown instead of enqueuing overlapping probes.
            if not self.snapshot_executor.pending:
                try:
                    observed = await self.snapshot_executor.call(self.adapter.snapshot, timeout=3)
                    if expected_epoch == self.connection_context() and self.connection_fresh():
                        snapshot = observed
                    if snapshot['sdkChannelState'] == 'ready' and self.snapshot_failure:
                        print('WORKER_OBSERVATION recovered: SDK device information available', flush=True)
                        self.snapshot_failure = None
                except Exception as exc:
                    if not isinstance(exc, (TimeoutError, ConnectionError)) and not is_sdk_error(exc):
                        raise
                    # Read-only failure is not a failed hardware action. Publish
                    # unknown and retry on the same bounded lane; never retain ready.
                    category = type(exc).__name__
                    if category != self.snapshot_failure:
                        print('WORKER_OBSERVATION unavailable: exception=' + category, flush=True)
                    self.snapshot_failure = category
        if self.adapter.poisoned:
            snapshot['lastError'] = error('COMMAND_RESULT_UNKNOWN', '设备占用或清理结果尚未确认，请重新连接设备后启动校园应用')
        elif self.snapshot_failure and snapshot['sdkChannelState'] != 'ready':
            snapshot['lastError'] = error('STATUS_STALE', '暂时无法读取设备信息，正在重新检查；请保持机器人连接')
        elif expected_epoch and not self.connection_fresh():
            snapshot['lastError'] = error('STATUS_STALE', '设备连接信息已过期，正在等待本机连接服务恢复同步')
        else:
            snapshot['lastError'] = None
        if snapshot['observedAt'] is None:
            from .protocol import utc
            snapshot['observedAt'] = utc()
        dto('WorkerSnapshot', snapshot)
        if snapshot['sdkChannelState'] != self.snapshot_state:
            self.snapshot_state = snapshot['sdkChannelState']
            if self.snapshot_state == 'ready':
                print('Robot SDK channel confirmed; controls still require account authorization.', flush=True)
            else:
                print('Campus worker is waiting for a confirmed robot connection; controls are unavailable.', flush=True)
        return snapshot

    async def snapshots(self):
        while not self.stopping:
            current = self.connection_context()
            if self.epoch and self.epoch != current:
                # A new/unknown target must never receive cancellation by an old SDK ID.
                self.adapter.poisoned = True
                if self.ws:
                    await self.ws.close(code=1001, reason='device_connection_changed')
                return
            self.epoch = current
            snapshot = await self.observed_snapshot()
            if current and self.connection_fresh() and self.recovery_epoch != current and snapshot['sdkChannelState'] == 'ready':
                self.recovering = True
                try:
                    await self.recover_previous_commands()
                    snapshot = await self.observed_snapshot()
                finally:
                    self.recovering = False
            await self.send('device.snapshot', {'snapshot': snapshot})
            await asyncio.sleep(2)

    async def heartbeats(self):
        # Keep liveness independent of read-only SDK probes and recovery waits.
        while not self.stopping:
            await self.send('worker.heartbeat', {'queueDepth': self.queue.qsize(), 'activeCommandId': self.active,
                                                'cleanupPending': self.adapter.poisoned or self.recovering})
            await asyncio.sleep(1)

    async def recover_previous_commands(self):
        """Use SDK stop ACKs, not an empty new Python adapter, as release proof."""
        epoch = self.epoch
        if not epoch or not self.connection_fresh():
            return
        self.recovery_epoch = epoch
        candidates = {row['dispatch']['commandId']: row for row in self.assets.unresolved()}
        candidates.update({row['dispatch']['commandId']: row for row in self.store.unresolved()})
        rows = [row for cid, row in candidates.items()
                if row['dispatch']['connectionEpoch'] == epoch
                and row['dispatch']['workerGeneration'] != self.generation
                and self.store.resource_release(cid) is None]
        if not rows:
            return
        print('WORKER_RECOVERY checking previous Application resources', flush=True)
        outcomes = {}
        for row in rows:
            dispatch = row['dispatch']
            if epoch != self.connection_context() or not self.connection_fresh():
                self.adapter.poisoned = True
                return
            previous = self.store.command(dispatch['commandId'])
            if previous and previous['state'] in {'succeeded', 'failed', 'cancelled'}:
                source = 'confirmed_worker_terminal'
                released = True
            else:
                source = 'simulated_reset' if self.boot.get('mode') == 'simulated' else 'confirmed_sdk_stop'
                kind = dispatch['type']
                if kind not in outcomes:
                    try:
                        def targeted(target=kind):
                            if epoch != self.connection_context() or not self.connection_fresh():
                                raise OutcomeUnknown('Recovery target changed')
                            return self.adapter.recover_resources(target) if hasattr(self.adapter, 'recover_resources') else False
                        outcomes[kind] = await call_blocking(targeted, timeout=6)
                    except Exception as exc:
                        self.adapter.poisoned = True
                        print('WORKER_RECOVERY unavailable: domain=' + kind + ', exception=' + type(exc).__name__, flush=True)
                        return
                released = outcomes[kind]
            if released:
                from .protocol import utc
                self.store.release_resources(dispatch['commandId'], {
                    'commandId': dispatch['commandId'], 'connectionEpoch': epoch,
                    'previousWorkerGeneration': dispatch['workerGeneration'], 'workerGeneration': self.generation,
                    'state': 'released', 'source': source, 'observedAt': utc(),
                })
        if any(not outcomes.get(row['dispatch']['type'], True) for row in rows):
            self.adapter.poisoned = True
            print('WORKER_RECOVERY unconfirmed: reconnect the robot in Python SDK mode; old media leases cannot be assumed free', flush=True)
        else:
            print('WORKER_RECOVERY confirmed: history remains unchanged; previous resource leases released', flush=True)

    async def inputs(self):
        while not self.stopping:
            if not self.epoch or not self.connection_fresh():
                await asyncio.sleep(0.2)
                continue
            data = await call_blocking(self.adapter.input, timeout=1)
            if data and self.epoch:
                await self.send('input.event', {'event': data, 'interactionContextId': self.context[0],
                                               'interactionContextVersion': self.context[1], 'droppedEvents': self.adapter.dropped_inputs()})
            await asyncio.sleep(0.05)

    async def shutdown_monitor(self):
        while not self.stopping:
            if self.app and self.app.shutdown_requested:
                if self.ws:
                    await self.ws.close(code=1001)
                return
            await asyncio.sleep(0.1)

    async def get_permit(self, command):
        cid = command['commandId']
        pending = asyncio.get_running_loop().create_future()
        self.permits[cid] = pending
        try:
            await self.send('command.authorize', {'commandId': cid, 'workerGeneration': self.generation, 'connectionEpoch': command['connectionEpoch']}, command['connectionEpoch'])
            return await asyncio.wait_for(pending, 5)
        finally:
            self.permits.pop(cid, None)

    def permitted(self, command, permit):
        return bool(permit['allowed'] and permit['commandId'] == command['commandId']
                    and 0 < remaining(permit['expiresAt']) <= 6
                    and permit['connectionEpoch'] == command['connectionEpoch']
                    and permit['grantRevision'] == command['grantRevision'])

    async def watch_authority(self, command):
        while self.active == command['commandId'] and not self.stopping:
            await asyncio.sleep(2)
            if command['connectionEpoch'] != self.connection_context():
                self.adapter.poisoned = True
                if self.ws:
                    await self.ws.close(code=1001, reason='device_connection_changed')
                return
            if not self.connection_fresh():
                await self.cancel(command['commandId'], command['connectionEpoch'])
                return
            try:
                permit = await self.get_permit(command)
                allowed = self.permitted(command, permit) and not expired(command['authority']['expiresAt'])
            except (TimeoutError, ValueError, RuntimeError):
                allowed = False
            if not allowed:
                # A short-lived permit never silently turns into unrestricted access.
                await self.cancel(command['commandId'], command['connectionEpoch'])
                return

    async def execute(self):
        while not self.stopping:
            command = await self.queue.get()
            cid = command['commandId']
            self.active = cid
            authority_watch = None
            try:
                if cid in self.cancelled:
                    await self.result(command, 'cancelled', None, None)
                    continue
                if expired(command['expiresAt']) or self.adapter.poisoned or not self.connection_fresh() or command['connectionEpoch'] != self.connection_context():
                    await self.result(command, 'failed', None, error('COMMAND_EXPIRED', 'Expired/stale target or cleanup pending'))
                    continue
                permit = await self.get_permit(command)
                if not self.permitted(command, permit) or expired(command['authority']['expiresAt']):
                    await self.result(command, 'failed', None, error('DEVICE_NOT_AUTHORIZED', 'Execution permit denied'))
                    continue
                if cid in self.cancelled or expired(command['expiresAt']) or not self.connection_fresh() or command['connectionEpoch'] != self.connection_context():
                    await self.result(command, 'cancelled', None, None)
                    continue
                if self.voice.control and (self.voice.control['enabled'] or self.voice.resource_state() != 'idle'):
                    await self.result(command, 'failed', None, error('RESOURCE_BUSY', 'Voice session owns hardware; stop voice first'))
                    continue
                self.epoch = command['connectionEpoch']
                self.store.state(cid, 'running')  # Durable started barrier before SDK.
                await self.send('command.started', {'commandId': cid, 'sdkJobId': None}, self.epoch)
                budget = min(360 if command['type'] == 'camera.run' else 120, max(0.01, remaining(command['expiresAt'])), max(0.01, remaining(command['authority']['expiresAt'])))
                authority_watch = asyncio.create_task(self.watch_authority(command))
                def execute_targeted(target=command):
                    if not self.connection_fresh() or target['connectionEpoch'] != self.connection_context():
                        raise ActionCancelled('Robot observation changed before SDK call')
                    return self.adapter.execute(target, self.store, self.assets)
                evidence, artifact = await call_blocking(execute_targeted, timeout=budget)
                if command['type'] == 'presentation.set':
                    p = command['payload']
                    self.context = (None, None) if p['preset'] == 'idle' else (p['contextId'], p['contextVersion'])
                await self.result(command, 'succeeded', artifact, None, evidence)
            except ActionCancelled:
                await self.result(command, 'cancelled', None, None)
            except ActionFailed as exc:
                message = str(exc)[:240] or '设备明确拒绝操作，或媒体格式不符合要求'
                await self.result(command, 'failed', None, error(getattr(exc, 'code', 'CAPABILITY_UNSUPPORTED'), message))
            except (TimeoutError, OutcomeUnknown):
                row = self.store.command(cid)
                started = bool(row and row['state'] == 'running')
                if started:
                    self.adapter.poisoned = True
                    if command['connectionEpoch'] == self.connection_context():
                        with suppress(Exception):
                            await call_blocking(self.adapter.cancel, cid, timeout=1)
                await self.result(command, 'unknown' if started else 'failed', None, error('COMMAND_RESULT_UNKNOWN' if started else 'CONNECTOR_UNAVAILABLE', 'Completion/authority not confirmed; do not replay'))
            except asyncio.CancelledError:
                row = self.store.command(cid)
                if row and row['state'] == 'running':
                    self.adapter.poisoned = True
                    self.store.state(cid, 'unknown')
                raise
            except Exception:
                # Once started, unclassified transport/storage faults cannot mean not executed.
                row = self.store.command(cid)
                running = bool(row and row['state'] == 'running')
                if running:
                    self.adapter.poisoned = True
                await self.result(command, 'unknown' if running else 'failed', None, error('COMMAND_RESULT_UNKNOWN' if running else 'CONNECTOR_UNAVAILABLE', 'Dispatch failed; inspect local command journal'))
            finally:
                if authority_watch:
                    authority_watch.cancel()
                    await asyncio.gather(authority_watch, return_exceptions=True)
                self.permits.pop(cid, None)
                self.cancelled.discard(cid)
                self.active = None
                self.queue.task_done()

    async def result(self, command, state, artifact, failure, evidence=None):
        from .protocol import utc
        evidence = evidence or {'sdkJobId': None, 'sdkState': None}
        value = {'commandId': command['commandId'], 'execution': {'state': state, **evidence, 'completedAt': utc()}, 'artifact': artifact, 'error': failure}
        dto('CommandResult', value)
        self.store.state(command['commandId'], state, value)
        await self.send('command.result', value, command['connectionEpoch'])

    async def cancel(self, command_id, epoch):
        row = self.store.command(command_id)
        if not row or row['dispatch']['workerGeneration'] != self.generation or row['dispatch']['connectionEpoch'] != epoch or epoch != self.connection_context():
            return
        if row['state'] in {'succeeded', 'failed', 'cancelled', 'unknown'}:
            state = 'not_supported'
        elif row['state'] == 'accepted':
            self.cancelled.add(command_id)
            state = 'requested'
        else:
            try:
                state = await call_blocking(self.adapter.cancel, command_id, timeout=2)
            except TimeoutError:
                self.adapter.poisoned = True
                state = 'not_confirmed'
        await self.send('command.cancel-status', {'commandId': command_id, 'state': state, 'error': None}, epoch)

    async def receive(self, value):
        kind, data = value['kind'], value['data']
        if kind == 'command.submit':
            command = data['command']
            if command['workerGeneration'] != self.generation or command['connectionEpoch'] != value['connectionEpoch'] or command['connectionEpoch'] != self.connection_context() or expired(command['expiresAt']):
                raise ValueError('Invalid command target')
            if self.queue.full():
                raise ValueError('Worker queue full')
            claimed = self.store.claim(command)
            await self.send('command.accepted', {'commandId': command['commandId'], 'duplicate': not claimed}, command['connectionEpoch'])
            if claimed:
                self.queue.put_nowait(command)
            else:
                row = self.store.command(command['commandId'])
                if row and row['result']:
                    await self.send('command.result', row['result'], command['connectionEpoch'])
        elif kind == 'command.authorization':
            pending = self.permits.get(data['commandId'])
            if pending and not pending.done() and value['connectionEpoch'] == self.connection_context():
                pending.set_result(data)
        elif kind == 'command.cancel':
            await self.cancel(data['commandId'], value['connectionEpoch'])
        elif kind == 'business.response':
            self.business.respond(data, value['connectionEpoch'])
        elif kind == 'business.invalidate':
            self.business.invalidate(data)
        elif kind == 'session.revoked':
            self.business.revoke(data['businessSessionId'])
            self.context = (None, None)
        else:
            raise ValueError('Unsupported connector frame')

    async def run(self):
        endpoint = urlsplit(self.boot['url'])
        if expired(self.boot['expiresAt']):
            raise ValueError('Campus startup information expired. Restart the local connector with scripts/run-robot-connector.py, then run the campus application again.')
        if len(self.boot['token']) < 32:
            raise ValueError('Campus startup credential is invalid. Restart the local connector to generate protected startup information.')
        if endpoint.scheme != 'ws' or endpoint.hostname not in {'127.0.0.1', '::1'} or endpoint.path != '/internal/worker' or endpoint.query or endpoint.username or endpoint.fragment:
            raise ValueError('Invalid worker endpoint')
        baseline = loads((ROOT / 'contracts/robot/v1/sdk-baseline.json').read_text(encoding='utf-8'))
        tasks = []
        try:
            async with websockets.connect(self.boot['url'], additional_headers={'Authorization': 'Bearer ' + self.boot['token']}, max_size=65536, proxy=None) as ws:
                self.ws = ws
                await self.send('worker.hello', {'appId': self.boot['appId'], 'sdkVersion': '0.1.10', 'sdkFingerprint': baseline['fingerprintSha256']})
                self.epoch = self.connection_context()
                async def startup_heartbeat():
                    while True:
                        await self.send('worker.heartbeat', {'queueDepth': 0, 'activeCommandId': None, 'cleanupPending': True})
                        await asyncio.sleep(1)
                recovery_heartbeat = asyncio.create_task(startup_heartbeat())
                try:
                    snapshot = await self.observed_snapshot()
                    if snapshot['sdkChannelState'] == 'ready':
                        await self.recover_previous_commands()
                        snapshot = await self.observed_snapshot()
                    await self.send('worker.ready', {'deviceSessionId': None, 'snapshot': snapshot})
                finally:
                    recovery_heartbeat.cancel()
                    await asyncio.gather(recovery_heartbeat, return_exceptions=True)
                tasks = [asyncio.create_task(self.execute()), asyncio.create_task(self.snapshots()), asyncio.create_task(self.heartbeats()), asyncio.create_task(self.inputs()), asyncio.create_task(self.shutdown_monitor()), asyncio.create_task(self.voice.poll())]

                def monitor(task):
                    if not task.cancelled() and task.exception() is not None:
                        print('WORKER_DIAGNOSTIC task_failed=' + type(task.exception()).__name__, flush=True)
                        asyncio.create_task(ws.close(code=1011, reason='worker_task_failed'))
                for task in tasks:
                    task.add_done_callback(monitor)
                sequence = 0
                async for raw in ws:
                    value = loads(raw)
                    frame(value, 'connector')
                    if value['workerGeneration'] != self.generation or value['sequence'] <= sequence:
                        raise ValueError('Old generation/sequence')
                    sequence = value['sequence']
                    await self.receive(value)
                # Normal close (1000/1001) ends the iterator without an exception.
                reason = ws.close_reason if ws.close_reason in {'device_connection_changed', 'runtime_observation_lost', 'connector_stopping'} else 'normal_close'
                print('Campus connection closed (code=' + str(ws.close_code) + ', reason=' + reason + '). Keep the robot in Python SDK mode; confirm pairing and restart the campus application if needed.', flush=True)
        except ConnectionClosed as exc:
            code = exc.rcvd.code if exc.rcvd else None
            reasons = {'device_connection_changed': 'Robot SDK connection changed; confirm Python SDK mode, pairing and account authorization.',
                       'runtime_observation_lost': 'Runtime observations failed beyond the recovery window; check the daemon, then restart the campus application.',
                       'connector_stopping': 'Local connector stopped; restart the connector before the campus application.',
                       'worker_heartbeat_timeout': 'Campus heartbeat timed out; inspect application logs before restarting.',
                       'worker_task_failed': 'Campus background task failed; inspect WORKER_DIAGNOSTIC in application logs.'}
            reason = exc.rcvd.reason if exc.rcvd else ''
            detail = reasons.get(reason, 'Local campus channel disconnected; inspect the local connector and application logs.')
            print('Campus connection closed (code=' + str(code) + '). ' + detail, flush=True)
            if code not in {1000, 1001, 1012}:
                raise RuntimeError('Campus channel ended unexpectedly; see the diagnostic above') from None
        finally:
            self.stopping = True
            self.business.close()
            with suppress(Exception):
                await self.voice.close()
            # Stop is separate from the blocked executor and limited by Runtime's exit window.
            if self.active and self.epoch == self.connection_context():
                with suppress(Exception):
                    await call_blocking(self.adapter.cancel, self.active, timeout=1.5)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if self.snapshot_executor:
                self.snapshot_executor.close()
            self.ws = None
            self.store.close()
            self.assets.close()
