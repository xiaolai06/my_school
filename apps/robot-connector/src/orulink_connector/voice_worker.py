"""Turn-based voice with one hardware owner and independent lease watchdog."""
from __future__ import annotations
import asyncio
import hashlib
import time
import threading
import json
import traceback
import re
from collections import deque
from urllib.parse import urlsplit
import httpx
from .adapters import ActionCancelled, ActionFailed, MicrophoneDiscontinuity, OutcomeUnknown, wav_bytes, playback_pcm
from .blocking import call_blocking, DaemonExecutor
from .protocol import expired, identifier, loads, remaining
from .voice_bridge import control, voice_dto, merge_output
from .voice_models import VoiceModels
from .voice_upload import LiveVoiceUpload
from .voice_feedback import accompany
from .voice_policy import WAITING_CUE_MAX_BYTES, cue_due


class VoiceWorker:
    def __init__(self, worker):
        self.worker = worker
        self.adapter = worker.adapter
        self.models = VoiceModels(worker.boot.get('voiceModelDir'))
        endpoint = urlsplit(worker.boot['url'])
        host = '[' + endpoint.hostname + ']' if ':' in endpoint.hostname else endpoint.hostname
        self.origin = 'http://' + host + ':' + str(endpoint.port)
        self.http = httpx.AsyncClient(timeout=10, trust_env=False, follow_redirects=False,
                                      headers={'Authorization': 'Bearer ' + worker.boot['token']})
        self.sdk = DaemonExecutor('orulink-voice-sdk')
        self.feedback = DaemonExecutor('orulink-voice-feedback')
        self.motion = DaemonExecutor('orulink-voice-motion')
        self.inference = DaemonExecutor('orulink-voice-model')
        self.control = None
        self.owner = None
        self.task = None
        self.phase = 'off'
        self.microphone_open = False
        self.wake_sequence = 0
        self.failure = None
        self.expression_enabled = True
        self.expression_retry_at = 0.0
        self.expression_failures = 0
        self.cue_playing = False
        self.capture_recoveries = deque()
        self.reply = None
        self.reply_preparation = None
        self.last_exchange = 0.0
        self.reported_microphone_open = False
        self.microphone_closed_exchange = 0.0
        self.stop_requested = False
        self.stop_lock = asyncio.Lock()
        self.closed = False
        self.upload = None
        self.utterance_id = None
        self.played_sequence = -1
        self.poll_error_logged = False
        self.duplex_status = {'ready': False, 'message': '当前采用轮次对话，回答时暂停收音'}

    async def request(self, path, **kwargs):
        async with self.http.stream('POST', self.origin + path, **kwargs) as response:
            content = bytearray()
            async for chunk in response.aiter_bytes():
                content.extend(chunk)
                if len(content) > 65536:
                    raise ValueError('Oversized voice control')
        if not response.is_success:
            try:
                rejected = loads(bytes(content))
                detail = rejected.get('error', {}).get('message') if isinstance(rejected, dict) else None
            except Exception:
                detail = None
            if isinstance(detail, str):
                detail = re.sub(r'Bearer\s+\S+', 'Bearer [hidden]', detail, flags=re.I)
                detail = re.sub(r'https?://\S+', '[服务地址]', detail).replace('\n', ' ').replace('\r', ' ')
                raise ActionFailed(('语音服务拒绝请求（HTTP ' + str(response.status_code) + '）：' + detail)[:300])
            response.raise_for_status()
        value = loads(bytes(content))
        if not isinstance(value, dict) or value.get('ok') is not True:
            raise ValueError('Voice request rejected')
        return value['data']

    def resource_state(self):
        if self.adapter.poisoned:
            return 'uncertain'
        if self.owner or self.sdk.pending or self.feedback.pending or self.motion.pending or self.microphone_open:
            return 'owned'
        return 'idle'

    def log_failure(self, exc):
        # Runtime persists stdout. Frame names/types diagnose swallowed failures
        # without logging raw exceptions, credentials, audio or utterance text.
        frames = traceback.extract_tb(exc.__traceback__)[-5:]
        causes = []
        cause = exc.__cause__ or exc.__context__
        for _ in range(3):
            if cause is None:
                break
            causes.append({'exception': type(cause).__name__, 'frames': [
                {'function': frame.name, 'line': frame.lineno} for frame in traceback.extract_tb(cause.__traceback__)[-3:]]})
            cause = cause.__cause__ or cause.__context__
        print('VOICE_DIAGNOSTIC ' + json.dumps({'phase': self.phase,
              'exception': type(exc).__name__, 'duplex': False,
              'causes': causes,
              'frames': [{'function': frame.name, 'line': frame.lineno} for frame in frames]},
              ensure_ascii=True), flush=True)

    def alive(self, current):
        return bool(not self.closed and not self.worker.stopping and not self.stop_requested
                    and self.control is current and current['enabled']
                    and current['workerGeneration'] == self.worker.generation
                    and not expired(current['leaseUntil']) and not expired(current['expiresAt'])
                    and self.worker.connection_context() == current['connectionEpoch']
                    and self.worker.connection_fresh()
                    and not self.adapter.poisoned and time.monotonic() - self.last_exchange < 12)

    def check(self, current):
        if not self.alive(current):
            raise ActionCancelled('Voice authority ended')

    async def hardware(self, function, *args, timeout=3, executor=None, cleanup=False):
        epoch = self.control['connectionEpoch'] if self.control else None

        def targeted():
            if not epoch or self.worker.connection_context() != epoch:
                self.adapter.poisoned = True
                raise OutcomeUnknown('Voice target changed before SDK call')
            if not cleanup and not self.worker.connection_fresh():
                raise ActionCancelled('Robot observation is stale; hardware paused')
            return function(*args)
        try:
            return await (executor or self.sdk).call(targeted, timeout=timeout)
        except TimeoutError as exc:
            self.adapter.poisoned = True
            raise OutcomeUnknown('SDK call timed out; thread may still be running') from exc

    async def load_models(self):
        if not hasattr(self.adapter, 'voice_reserve'):
            self.models.message = '模拟适配器不提供真机语音采集'
            return
        try:
            await self.inference.call(self.models.load, timeout=45)
        except Exception:
            self.models.message = '唤醒模型加载未完成，请检查本机部署'

    async def watchdog(self):
        # Independent of HTTP requests, model inference and audio playback.
        while not self.closed and not self.worker.stopping:
            if self.control and self.task and not self.task.done() and not self.alive(self.control):
                if not self.worker.connection_fresh():
                    self.failure = '机器人状态暂时无法确认，监听已停止；连接恢复后请重新开启监听'
                await self.stop_cycle()
            await asyncio.sleep(0.1)

    async def poll(self):
        loader = asyncio.create_task(self.load_models())
        next_reload = time.monotonic() + 10
        watchdog = asyncio.create_task(self.watchdog())
        try:
            while not self.closed and not self.worker.stopping:
                try:
                    current = self.control
                    reported_microphone = self.microphone_open
                    result = await self.request('/internal/voice/worker/exchange', json={
                        'workerGeneration': self.worker.generation,
                        'sessionId': current['sessionId'] if current else None,
                        'generation': current['generation'] if current else 0,
                        'phase': self.phase, 'microphoneOpen': reported_microphone,
                        'resourceState': self.resource_state(), 'wakeSequence': self.wake_sequence,
                        'error': self.failure, 'readiness': {'ready': self.models.ready, 'message': self.models.message},
                        'duplexReadiness': self.duplex_status,
                    })
                    voice_dto('RobotVoiceExchangeResult', result)
                    desired = result['control']
                    if desired:
                        control(desired)
                        if desired['enabled'] and (desired['workerGeneration'] != self.worker.generation
                                                   or desired['connectionEpoch'] != self.worker.connection_context()):
                            raise ValueError('Voice control target mismatch')
                    self.last_exchange = time.monotonic()
                    self.poll_error_logged = False
                    self.reported_microphone_open = reported_microphone
                    changed = (current is None) != (desired is None) or bool(
                        current and desired and (current['sessionId'], current['generation']) != (desired['sessionId'], desired['generation']))
                    if changed or (current and desired and not desired['enabled'] and current['enabled']):
                        await self.stop_cycle()
                        if desired and (current is None or current['sessionId'] != desired['sessionId']):
                            self.wake_sequence = 0
                        self.control = desired
                        self.reply = None
                        if desired and desired['enabled'] and not self.adapter.poisoned:
                            self.failure = None
                            self.phase = 'starting'
                            self.task = asyncio.create_task(self.cycle(desired))
                    elif current and desired:
                        if current['enabled'] and desired['enabled'] and (
                                expired(current['leaseUntil']) or expired(current['expiresAt'])):
                            current['enabled'] = False
                            raise ValueError('Expired voice lease cannot renew')
                        immutable = ('sessionId', 'generation', 'workerGeneration', 'connectionEpoch', 'settings', 'resumeListening')
                        if any(current[key] != desired[key] for key in immutable):
                            raise ValueError('Voice control identity changed without a generation')
                        current['leaseUntil'] = max(current['leaseUntil'], desired['leaseUntil'])
                        current['expiresAt'] = max(current['expiresAt'], desired['expiresAt'])
                        current['enabled'] = desired['enabled']
                    reply = result['reply']
                    if reply and ('stopped' in reply or not self.control or reply['generation'] != self.control['generation']):
                        raise ValueError('Voice reply generation mismatch')
                    if reply and self.control and self.control['settings']['transport'] == 'gateway' and self.utterance_id and not reply['error']:
                        reply['output'] = merge_output(reply['output'], self.reply['output'] if self.reply else None, self.utterance_id, self.played_sequence)
                    self.reply = reply
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    if time.monotonic() - self.last_exchange > 12:
                        if not self.poll_error_logged:
                            self.log_failure(exc)
                            self.poll_error_logged = True
                        await self.stop_cycle()
                        self.failure = '语音服务连接中断，正在确认设备释放'
                if not self.models.ready and loader.done() and not self.inference.pending and not self.owner and time.monotonic() >= next_reload:
                    loader = asyncio.create_task(self.load_models())
                    next_reload = time.monotonic() + 10
                # Deliver finished replies promptly while retaining the independent lease watchdog.
                await asyncio.sleep(0.15 if self.phase in {'transcribing', 'thinking', 'synthesizing'} else 0.35)
        finally:
            watchdog.cancel()
            loader.cancel()
            await asyncio.gather(watchdog, loader, return_exceptions=True)
            await self.close()

    async def stop_cycle(self):
        async with self.stop_lock:
            self.stop_requested = True
            task = self.task
            if task and not task.done():
                self.phase = 'stopping'
                if self.owner and getattr(self.adapter, 'current', None) == self.owner:
                    try:
                        if not self.control or self.control['connectionEpoch'] != self.worker.connection_context():
                            raise OutcomeUnknown('Cannot cancel a different voice target')
                        state = await call_blocking(self.adapter.cancel, self.owner, timeout=2)
                        if state == 'not_confirmed':
                            self.adapter.poisoned = True
                    except Exception:
                        self.adapter.poisoned = True
                # Cancelling HTTP/model waits is safe. Running SDK calls must
                # finish or acknowledge cancellation before owner release.
                if not self.sdk.pending and not self.feedback.pending and not self.motion.pending:
                    task.cancel()
                try:
                    await asyncio.wait_for(asyncio.shield(task), 8)
                except asyncio.CancelledError:
                    if not task.cancelled():
                        raise
                except TimeoutError:
                    if self.sdk.pending or self.feedback.pending or self.motion.pending:
                        self.adapter.poisoned = True
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
            elif task:
                await asyncio.gather(task, return_exceptions=True)
            self.task = None
            if self.resource_state() != 'idle':
                self.adapter.poisoned = True
                self.failure = '设备资源释放未确认，请停止受管应用后检查连接'
            self.phase = 'error' if self.adapter.poisoned else 'off'
            self.stop_requested = False

    async def close_microphone(self):
        await self.hardware(self.adapter.voice_close, timeout=2, cleanup=True)
        self.microphone_open = False
        self.microphone_closed_exchange = self.last_exchange

    async def expression(self, preset, variant=0):
        if not self.expression_enabled or time.monotonic() < self.expression_retry_at:
            return False
        try:
            await self.hardware(self.adapter.voice_expression, preset, variant, timeout=6, executor=self.feedback)
            self.expression_failures = 0
            return True
        except ActionFailed as exc:
            # Display feedback is optional. A confirmed rejection must not stop
            # recording/playback; unknown ACK/cleanup still propagates unchanged.
            self.expression_failures += 1
            self.expression_enabled = self.expression_failures < 3
            self.expression_retry_at = time.monotonic() + 10
            self.log_failure(exc)
            print('VOICE_FEEDBACK expression_rejected: retry=' + str(self.expression_enabled) + '; voice continues', flush=True)
            return False

    def transition(self, phase, reason):
        self.phase = phase
        print('VOICE_TRANSITION ' + json.dumps({
            'phase': phase, 'reason': reason, 'microphoneOpen': self.microphone_open,
            'wakeSequence': self.wake_sequence,
        }, ensure_ascii=True), flush=True)

    async def collect(self, current, followup, initial=b'', *, drain=False):
        self.check(current)
        self.phase = 'starting'
        # Finish any previous accompaniment before starting capture; phase prevents new motion.
        await self.hardware(lambda: None, timeout=6, executor=self.feedback)
        await self.hardware(lambda: None, timeout=6, executor=self.motion)
        streaming = current['settings']['transport'] == 'gateway'
        try:
            # Reset models and apply feedback before capture. A synchronous
            # expression call must not block microphone draining after a wake.
            await self.inference.call(self.models.reset)
            await self.expression('listening' if followup else 'standby')
            await self.hardware(self.adapter.voice_open, timeout=3)
            self.microphone_open = True
            self.transition('followup' if followup else 'armed', 'microphone_ready')
            ring, capture = bytearray(), bytearray()
            activated, heard = followup, False
            started = time.monotonic() if activated else 0.0
            last_packet = time.monotonic()
            wake_grace_until = 0.0
            reopened = False
            quiet_ms = 0
            detected = False
            discarding = drain
            discard_reason = 'damaged_utterance' if drain else 'overlong_utterance'
            if drain:
                self.transition('listening', 'damaged_utterance_waiting_for_silence')
            while True:
                self.check(current)
                too_long = False
                if self.upload:
                    self.upload.check()
                if initial:
                    packet, initial = initial, b''
                else:
                    packet = await self.hardware(self.adapter.voice_read, timeout=1)
                now = time.monotonic()
                if not packet and now - last_packet > 3:
                    if not reopened and not heard and self.upload is None:
                        # Only an idle, confirmed closed microphone may reopen.
                        # Never retry an ambiguous SDK call or partial utterance.
                        self.phase = 'starting'
                        reopening_at = time.monotonic()
                        await self.close_microphone()
                        await self.inference.call(self.models.reset)
                        await self.hardware(self.adapter.voice_open, timeout=3)
                        self.microphone_open = True
                        reopened = True
                        ring.clear()
                        capture.clear()
                        quiet_ms = 0
                        last_packet = time.monotonic()
                        if activated:
                            started += last_packet - reopening_at
                        self.transition('followup' if activated else 'armed', 'idle_microphone_reopened')
                        continue
                    raise ActionFailed('机器人麦克风没有返回声音，请检查连接')
                if packet:
                    last_packet = now
                    if discarding:
                        # Drain a damaged/overlong utterance until its real endpoint.
                        # Continuous mode must never submit its remaining tail
                        # as a new question after dropping the first part.
                        detected, _, quiet_ms = await self.inference.call(self.models.speech, packet)
                        if not detected and quiet_ms >= current['settings']['silenceMs']:
                            await self.inference.call(self.models.reset)
                            discarding = heard = False
                            activated = followup = bool(current['settings']['mode'] == 'conversation'
                                                        and current['settings']['idleToWakeSeconds'] != 0)
                            started = now if activated else 0.0
                            ring.clear()
                            capture.clear()
                            quiet_ms = 0
                            self.failure = None
                            self.transition('followup' if activated else 'armed', discard_reason + '_drained')
                        continue
                    ring.extend(packet)
                    del ring[:-38400]
                    woke = False
                    if not activated or current['settings']['mode'] == 'conversation':
                        woke = await self.inference.call(self.models.wake, packet)
                    if activated and woke:
                        # Follow-up speech may have started before KWS finishes
                        # recognizing the name. Keep its existing ASR upload.
                        self.wake_sequence += 1
                        self.failure = None
                        if not heard:
                            started = now
                        wake_grace_until = now + 1.2
                        self.transition('listening', 'wake_during_followup')
                    if not activated:
                        if not woke:
                            continue
                        self.check(current)
                        activated = True
                        self.wake_sequence += 1
                        self.failure = None
                        self.transition('listening', 'wake_detected')
                        wake_grace_until = now + 1.2
                        if current['settings']['mode'] == 'wake_only':
                            until = time.monotonic() + 1.2
                            while time.monotonic() < until:
                                self.check(current)
                                await self.hardware(self.adapter.voice_read, timeout=1)
                            await self.inference.call(self.models.reset)
                            activated = False
                            ring.clear()
                            self.transition('armed', 'wake_only_feedback_finished')
                            continue
                        await self.inference.call(self.models.activate)
                        started = time.monotonic()
                        audio = bytes(ring)
                    else:
                        audio = packet
                    detected, segments, quiet_ms = await self.inference.call(self.models.speech, audio)
                    capture.extend(audio)
                    if detected or segments:
                        if not heard:
                            started = now
                            self.failure = None
                            self.transition('listening', 'speech_detected')
                        heard = True
                        self.phase = 'listening'
                    if not heard:
                        # Bound idle audio in both transports. HTTP mode used
                        # to accumulate silence, then discard the next question.
                        del capture[:-38400]
                    elif streaming:
                        if self.upload is None:
                            self.reply = None
                            self.upload = LiveVoiceUpload(self, current, identifier('utterance'))
                            self.upload.put(bytes(capture))
                            capture.clear()
                        else:
                            if self.upload.bytes + len(audio) > 960000:
                                too_long = True
                            else:
                                self.upload.put(audio)
                                capture.clear()
                if discarding or not activated:
                    continue
                elapsed = time.monotonic() - started
                limit = 30 if streaming else 10
                if heard and (too_long or elapsed >= limit or len(capture) > 32000 * limit):
                    # Never manufacture an end-of-turn while the user is speaking.
                    if self.upload:
                        if not await self.upload.close():
                            raise ActionFailed('停止这一句未收到服务确认，监听已停止；请重新开启监听')
                        self.upload = None
                    self.failure = '这一句太长，已丢弃且未发送助手；停下来后请分开说。'
                    discarding = True
                    discard_reason = 'overlong_utterance'
                    ring.clear()
                    capture.clear()
                    self.transition('listening', 'utterance_too_long_waiting_for_silence')
                    continue
                # Endpoint depends on uninterrupted silence in PCM windows.
                # Any renewed speech resets quiet_ms; network stalls do not count.
                if heard and quiet_ms >= current['settings']['silenceMs'] and not detected and now >= wake_grace_until:
                    if streaming and self.upload:
                        return {'upload': self.upload, 'silenceMs': quiet_ms}
                    if len(capture) >= 8000:
                        return {'wav': wav_bytes(bytes(capture), 16000)}
                idle_timeout = current['settings']['idleToWakeSeconds']
                # In per-reply wake mode, calling the name (or pressing the
                # manual interrupt button) gives five seconds to start speaking.
                # null has no idle deadline; processing/playback never count.
                no_speech_limit = 5 if idle_timeout == 0 else idle_timeout
                if not heard and no_speech_limit is not None and elapsed >= no_speech_limit and now >= wake_grace_until:
                    activated = heard = followup = False
                    ring.clear()
                    capture.clear()
                    await self.inference.call(self.models.reset)
                    self.transition('armed', 'idle_to_wake_timeout')
        finally:
            if not self.sdk.pending:
                await self.close_microphone()
            else:
                self.adapter.poisoned = True

    async def await_reply(self, current, utterance_id, after=-1):
        started = time.monotonic()
        feedback_attempt, feedback_at, feedback_assets = 0.0, None, set()
        waiting_phase, phase_since = self.phase, started
        while True:
            self.check(current)
            reply = self.reply
            if reply and reply['generation'] == current['generation']:
                if reply['phase'] in {'transcribing', 'thinking', 'synthesizing'}:
                    self.phase = reply['phase']
                if after >= 0 and reply['output'] is None:
                    self.phase = 'synthesizing'
                output = reply['output']
                if output and output['utteranceId'] == utterance_id and output['generation'] == current['generation'] and (output.get('sequence', 0) > after or output.get('done') and not output['assetId']):
                    return reply
            if time.monotonic() - started > 840:
                raise ActionFailed('Voice response timed out')
            now = time.monotonic()
            if self.phase != waiting_phase:
                waiting_phase, phase_since = self.phase, now
            if (after == -1 and current['settings']['waitingSpeech'] and current['settings']['spokenReply']
                    and not self.microphone_open and self.phase in {'transcribing', 'thinking', 'synthesizing'}
                    and cue_due(waiting_phase, phase_since, now, len(feedback_assets), feedback_at, feedback_attempt)):
                feedback_attempt = now
                asset = await self.waiting_feedback(current, utterance_id, feedback_assets)
                if asset:
                    feedback_assets.add(asset)
                    feedback_at = time.monotonic()
            await asyncio.sleep(0.05)

    async def waiting_feedback(self, current, utterance_id, already_played):
        """Optional cached cue. Capture is closed; real replies share the SDK lane."""
        phase = self.phase
        prepared = asyncio.create_task(self.load_waiting_feedback(current, utterance_id, already_played, phase))

        async def answer_ready(*, preparation=False):
            while True:
                self.check(current)
                reply = self.reply
                if reply and reply['generation'] == current['generation']:
                    if reply['phase'] in {'transcribing', 'thinking', 'synthesizing'}:
                        self.phase = reply['phase']
                    if preparation and self.phase != phase:
                        return
                if (reply and reply['generation'] == current['generation'] and reply['output']
                        and reply['output']['utteranceId'] == utterance_id):
                    if not preparation and reply['output'].get('assetId'):
                        # Keep a playing cue while all formal audio is transferred.
                        # The answer consumes this same validated download once.
                        await self.prepare_reply(current, reply['output'])
                    return
                await asyncio.sleep(0.05)

        ready = asyncio.create_task(answer_ready(preparation=True))
        try:
            async with asyncio.timeout(1.2):
                done, _ = await asyncio.wait((prepared, ready), return_when=asyncio.FIRST_COMPLETED)
                if ready in done:
                    await ready
                    return None
                result = await prepared
                if result is None:
                    return None
                asset_id, audio = result
        except (ActionCancelled, asyncio.CancelledError):
            raise
        except Exception as exc:
            print('VOICE_FEEDBACK cue_prepare_skipped: exception=' + type(exc).__name__, flush=True)
            return None  # Optional preparation/network failure must not end the answer.
        finally:
            for task in (prepared, ready):
                if not task.done():
                    task.cancel()
            await asyncio.gather(prepared, ready, return_exceptions=True)
        self.check(current)
        if self.microphone_open or self.phase != phase or self.reply and self.reply['output']:
            return None  # A ready answer wins over a cue that has not started.
        yield_event = threading.Event()

        async def yield_to_answer():
            try:
                await answer_ready()
            finally:
                yield_event.set()

        watcher = asyncio.create_task(yield_to_answer())
        print('VOICE_FEEDBACK cue_started: phase=' + phase, flush=True)
        self.cue_playing = True
        try:
            try:
                await self.hardware(self.adapter.voice_play, audio, current['expiresAt'], yield_event, timeout=15)
            except ActionFailed as exc:
                # Confirmed rejection/failed playback with acknowledged cleanup
                # is optional. Unknown stop results still fail closed.
                self.log_failure(exc)
                print('VOICE_FEEDBACK cue_play_failed: confirmed failure; answer continues', flush=True)
                return asset_id
        finally:
            self.cue_playing = False
            if not watcher.done():
                watcher.cancel()
            await asyncio.gather(watcher, return_exceptions=True)
        self.check(current)
        print('VOICE_FEEDBACK cue_finished: yielded=' + str(yield_event.is_set() and bool(self.reply and self.reply['output'])), flush=True)
        # Keep capture closed; the answer can start immediately after the cue's
        # confirmed stop. Echo-tail delay belongs to the final answer only.
        self.check(current)
        return asset_id

    async def load_waiting_feedback(self, current, utterance_id, already_played, phase):
        value = await self.request('/internal/voice/worker/feedback', json={
            'generation': current['generation'], 'utteranceId': utterance_id, 'phase': phase,
        }, headers={'X-Voice-Session': current['sessionId']})
        voice_dto('RobotVoiceFeedback', value)
        if value['generation'] != current['generation'] or value['utteranceId'] != utterance_id:
            raise ValueError('Old waiting feedback')
        asset_id = value['assetId']
        if not asset_id or asset_id in already_played:
            return None
        async with self.http.stream('GET', self.origin + '/internal/voice/worker/assets/' + asset_id,
                headers={'X-Voice-Session': current['sessionId'], 'X-Voice-Generation': str(current['generation'])}) as response:
            response.raise_for_status()
            audio = bytearray()
            async for chunk in response.aiter_bytes():
                audio.extend(chunk)
                if len(audio) > WAITING_CUE_MAX_BYTES:
                    raise ValueError('Waiting feedback exceeds duration limit')
            if hashlib.sha256(audio).hexdigest() != response.headers.get('x-content-sha256'):
                raise ValueError('Waiting feedback integrity mismatch')
        playback_pcm(bytes(audio))
        return asset_id, bytes(audio)

    async def load_reply_audio(self, current, asset_id):
        path = '/internal/voice/worker/assets/' + asset_id
        async with self.http.stream('GET', self.origin + path, headers={
            'X-Voice-Session': current['sessionId'], 'X-Voice-Generation': str(current['generation']),
        }) as response:
            if response.status_code == 404:
                raise ActionFailed('回答音频下载失败（HTTP 404）：请重启本机连接服务；若仍失败，检查音频文件是否已失效')
            if response.status_code == 409:
                raise ActionFailed('回答音频已失效或回合已切换（HTTP 409），请重新开启监听')
            response.raise_for_status()
            audio = bytearray()
            async for chunk in response.aiter_bytes():
                self.check(current)
                audio.extend(chunk)
                if len(audio) > 4194304:
                    raise ValueError('Playback too large')
            if hashlib.sha256(audio).hexdigest() != response.headers.get('x-content-sha256'):
                raise ValueError('Playback integrity mismatch')
        self.check(current)
        audio = bytes(audio)
        playback_pcm(audio)  # Reject malformed SDK input before marking playback started.
        return audio

    async def clear_reply_preparation(self):
        cached = getattr(self, 'reply_preparation', None)
        self.reply_preparation = None
        if cached:
            task = cached[1]
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def prepare_reply(self, current, output):
        key = (current.get('sessionId'), current['generation'], output.get('utteranceId'),
               output['assetId'], tuple((v['sequence'], v['assetId']) for v in output.get('assets', [])))
        cached = getattr(self, 'reply_preparation', None)
        if not cached or cached[0] != key:
            await self.clear_reply_preparation()
            cached = (key, asyncio.create_task(self.prefetch_reply(current, output)))
            self.reply_preparation = cached
        # A cue finishing naturally must not cancel the answer's download.
        return await asyncio.shield(cached[1])

    async def prefetch_reply(self, current, output):
        manifest = output.get('assets') or [{'sequence': output.get('sequence', 0), 'assetId': output['assetId']}]
        if (not manifest or len(manifest) > 16 or [item['sequence'] for item in manifest] != list(range(len(manifest)))
                or len({item['assetId'] for item in manifest}) != len(manifest)
                or manifest[0]['assetId'] != output['assetId']):
            raise ActionFailed('完整回答音频清单无效，未开始播放')
        prepared = {}
        total = 0
        self.phase = 'synthesizing'
        for item in manifest:
            self.check(current)
            audio = await self.load_reply_audio(current, item['assetId'])
            total += len(audio)
            if total > 32 * 1024 * 1024 + 44 * len(manifest):
                raise ActionFailed('完整回答超出音频资源预算，未开始播放')
            prepared[item['sequence']] = (item['assetId'], audio)
        # Check the entire answer, not only its first hardware submission.
        duration = sum(len(playback_pcm(audio)) / 48000 for _, audio in prepared.values())
        if remaining(current['expiresAt']) < duration + 5 * len(prepared):
            raise ActionFailed('授权剩余时间不足以完整播报，请重新开启监听')
        self.check(current)
        return prepared

    async def play(self, current, asset_id, utterance_id=None, sequence=0, prepared_audio=None, echo_tail=True):
        audio = prepared_audio if prepared_audio is not None else await self.load_reply_audio(current, asset_id)
        self.check(current)
        if self.microphone_open:
            raise ActionFailed('声音播放前麦克风尚未关闭')
        # Check the installed SDK's complete 24k mono PCM contract before any
        # playback feedback or receipt. A fixed 65s timeout could end a valid
        # longer gateway segment although the SDK allows up to 4 MiB of PCM.
        audio = bytes(audio)
        duration = len(playback_pcm(audio)) / 48000
        if remaining(current['expiresAt']) < duration + 5:
            raise ActionFailed('本轮语音授权剩余时间不足以播完声音，请重新开启监听')
        playback_timeout = min(120, max(20, duration + 15))
        self.check(current)
        # The independent display loop follows this phase. A decorative SDK
        # update must not delay an already prepared formal answer.
        self.phase = 'speaking'
        async def playback(state):
            # Retry only a lost local HTTP exchange for this exact receipt.
            # SDK playback below executes once, even when its finish ACK is lost.
            # Definitive protocol/authentication errors are never retried here.
            for attempt in range(3):
                self.check(current)
                try:
                    result = await self.request('/internal/voice/worker/streams/' + utterance_id + '/playback', headers={
                        'X-Voice-Session': current['sessionId'], 'X-Voice-Generation': str(current['generation'])},
                        json={'generation': current['generation'], 'sequence': sequence, 'assetId': asset_id, 'state': state})
                    break
                except httpx.TransportError as exc:
                    if attempt == 2:
                        raise ActionFailed('播放状态暂时无法同步；已播声音不会重播，请检查本机服务后重新开启监听') from exc
                    self.log_failure(exc)
                    print('VOICE_PLAYBACK_RECEIPT retry: state=' + state + ', attempt=' + str(attempt + 1), flush=True)
                    await asyncio.sleep(0.1 if attempt == 0 else 0.25)
            voice_dto('RobotVoiceReply', result['reply'])
            if result['reply'].get('generation') != current['generation']:
                raise ActionFailed('播放回执属于旧回合')
            if state == 'finished':
                self.played_sequence = max(self.played_sequence, sequence)
                self.reply = result['reply']  # Ready next sentence can start without waiting for the next poll.
        if utterance_id:
            # The relay also checks mic state. A poll begun before close cannot
            # acknowledge it; wait for an exchange carrying microphoneOpen=false.
            while (self.last_exchange <= self.microphone_closed_exchange or self.reported_microphone_open):
                self.check(current)
                await asyncio.sleep(0.01)
            await playback('started')
        try:
            await self.hardware(self.adapter.voice_play, audio, current['expiresAt'], timeout=playback_timeout)
        except Exception:
            if utterance_id and self.alive(current):
                try:
                    await playback('failed')
                except Exception:
                    pass
            raise
        self.check(current)
        if utterance_id:
            await playback('finished')
        elif echo_tail:
            await asyncio.sleep(0.3)  # Echo tail once per complete legacy reply.

    async def answer(self, current, collected):
        if 'upload' in collected:
            upload = collected['upload']
            utterance_id = upload.utterance_id
            await upload.finish(collected['silenceMs'])
            await upload.close()
            self.upload = None
            sequence = -1
            prepared = None
            while True:
                reply = await self.await_reply(current, utterance_id, sequence)
                self.failure = reply['error']
                output = reply['output']
                if output.get('done') and not output['assetId']:
                    break
                next_sequence = output.get('sequence')
                if next_sequence != sequence + 1 or not output['assetId']:
                    raise ActionFailed('回答声音片段顺序不完整，已停止播放')
                if prepared is None:
                    prepared = await self.prepare_reply(current, output)
                cached = prepared.pop(next_sequence, None)
                if not cached or cached[0] != output['assetId']:
                    raise ActionFailed('完整回答音频清单已变化，停止播放')
                await self.play(current, output['assetId'], utterance_id, next_sequence, cached[1])
                sequence = next_sequence
            if sequence >= 0:
                await asyncio.sleep(0.3)  # No echo tail when no sound was played.
        else:
            self.reply = None
            utterance_id = identifier('utterance')
            await self.request('/internal/voice/worker/utterances/' + utterance_id, content=collected['wav'], headers={
                'Content-Type': 'audio/wav', 'X-Voice-Session': current['sessionId'], 'X-Voice-Generation': str(current['generation']), 'X-Voice-Wake-Sequence': str(self.wake_sequence),
            })
            reply = await self.await_reply(current, utterance_id)
            self.failure = reply['error']
            if reply['output']['assetId']:
                prepared = await self.prepare_reply(current, reply['output'])
                for sequence in sorted(prepared):
                    asset_id, audio = prepared[sequence]
                    await self.play(current, asset_id, prepared_audio=audio, echo_tail=False)
                await asyncio.sleep(0.3)
        return reply

    async def cycle(self, current):
        feedback_stop = asyncio.Event()
        feedback_task = None
        try:
            self.check(current)
            if self.worker.active or not self.worker.queue.empty():
                raise ActionFailed('Manual operation still in progress')
            await self.inference.call(self.models.configure, current['settings']['wakeWord'], current['settings']['silenceMs'], timeout=15)
            self.check(current)
            if self.worker.active or not self.worker.queue.empty():
                raise ActionFailed('Manual operation arrived during voice preparation')
            self.owner = current['sessionId']
            await self.hardware(self.adapter.voice_reserve, self.owner, timeout=2)
            self.expression_enabled = True
            self.expression_failures = 0
            self.expression_retry_at = 0.0
            self.cue_playing = False
            self.capture_recoveries.clear()
            await self.expression('standby')
            feedback_task = asyncio.create_task(accompany(self, current, feedback_stop))
            # An explicit start opens normal conversation immediately. Wake-only
            # mode still requires the phrase and never uploads microphone audio.
            followup = current['settings']['mode'] == 'conversation'
            initial = b''
            drain = False
            while True:
                try:
                    collected = await self.collect(current, followup, initial, drain=drain)
                    drain = False
                except MicrophoneDiscontinuity as exc:
                    # collect() has already confirmed close in its finally block.
                    # Cancel partial ASR before reopening; no damaged text reaches Agent.
                    self.check(current)
                    if self.upload:
                        if not await self.upload.close():
                            raise ActionFailed('损坏录音的取消未确认，监听已停止，请重新开启') from exc
                        self.upload = None
                    if self.adapter.microphone is not None or self.sdk.pending:
                        raise OutcomeUnknown('Damaged microphone lease not released') from exc
                    now = time.monotonic()
                    while self.capture_recoveries and now - self.capture_recoveries[0] > 60:
                        self.capture_recoveries.popleft()
                    if len(self.capture_recoveries) >= 3:
                        raise ActionFailed('麦克风在一分钟内反复丢帧，监听已停止，请检查设备连接后重新开启') from exc
                    self.capture_recoveries.append(now)
                    self.log_failure(exc)
                    self.failure = '本句声音不完整，已丢弃；停下来后我会继续听。'
                    self.reply = None
                    self.utterance_id = None
                    self.played_sequence = -1
                    initial = b''
                    drain = True
                    self.transition('starting', 'microphone_discontinuity_recovering')
                    continue
                initial = b''
                self.check(current)
                self.phase = 'transcribing'
                self.failure = None
                try:
                    reply = await self.answer(current, collected)
                finally:
                    await self.clear_reply_preparation()
                self.check(current)
                # collect() publishes readiness only once the new microphone is
                # open. Avoid promising that we can hear during SDK reopening.
                self.transition('starting', 'reply_finished_reopening_microphone')
                if reply['awaitingConfirmation']:
                    self.phase = 'awaiting_confirmation'
                    while self.reply is None or self.reply['awaitingConfirmation']:
                        self.check(current)
                        await asyncio.sleep(0.1)
                followup = bool(not reply['error'] and (
                    current['settings']['idleToWakeSeconds'] != 0 or reply['phase'] == 'followup'))
                # A provider failure returns to wake standby instead of repeatedly
                # submitting follow-up audio against an invalid key or paid API.
        except (ActionCancelled, asyncio.CancelledError):
            pass
        except ActionFailed as exc:
            self.log_failure(exc)
            self.failure = str(exc)[:300]
            self.phase = 'error'
        except OutcomeUnknown as exc:
            self.log_failure(exc)
            self.adapter.poisoned = True
            self.failure = '硬件调用或资源释放未确认，请重启受管应用后检查'
            self.phase = 'error'
        except Exception as exc:
            self.log_failure(exc)
            code = ' HTTP ' + str(exc.response.status_code) if isinstance(exc, httpx.HTTPStatusError) else ''
            self.failure = ('本机语音处理失败（' + type(exc).__name__ + code + '），请查看最近故障记录与应用日志')[:300]
            self.phase = 'error'
        finally:
            feedback_stop.set()
            await self.clear_reply_preparation()
            if feedback_task:
                try:
                    await asyncio.wait_for(asyncio.shield(feedback_task), 7)
                except (TimeoutError, asyncio.CancelledError):
                    if self.feedback.pending or self.motion.pending:
                        self.adapter.poisoned = True
                    feedback_task.cancel()
                    await asyncio.gather(feedback_task, return_exceptions=True)
            if self.upload:
                if not await self.upload.close() and self.phase != 'error':
                    self.failure = '录音取消未收到服务确认，监听已停止；请重新开启监听'
                    self.phase = 'error'
                self.upload = None
            if self.owner:
                try:
                    if self.sdk.pending or self.feedback.pending or self.motion.pending:
                        raise OutcomeUnknown('SDK still in flight')
                    if getattr(self.adapter, 'current', None) == self.owner:
                        await self.close_microphone()
                        if not self.adapter.poisoned:
                            await self.expression('standby')
                        if not self.adapter.voice_release(self.owner):
                            raise OutcomeUnknown('Voice owner release not confirmed')
                    self.owner = None
                except Exception:
                    self.adapter.poisoned = True
                    self.failure = '麦克风或声音资源释放未确认，请检查受管应用'
                    self.phase = 'error'
            if self.phase != 'error':
                self.phase = 'off'

    async def close(self):
        self.closed = True
        await self.stop_cycle()
        await self.http.aclose()
        self.sdk.close()
        self.feedback.close()
        self.motion.close()
        self.inference.close()
