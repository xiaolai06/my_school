"""Authenticated, bounded voice control beside the existing command WS contract."""
from __future__ import annotations
from .voice_policy import WAITING_CUE_MAX_BYTES
import time
import asyncio
import hashlib
import httpx
from copy import deepcopy
from fastapi import HTTPException, Request, Response
from .protocol import ROOT, check, loads, expired, success
from .voice_upload import START_RELAY_TIMEOUT_SECONDS

VOICE_CONTRACT = loads((ROOT / 'contracts/robot/v1/voice.schema.json').read_text(encoding='utf-8'))

def voice_dto(name, value):
    check(VOICE_CONTRACT['components']['schemas'][name], value, VOICE_CONTRACT)

PHASES = {'off', 'starting', 'armed', 'listening', 'transcribing', 'thinking', 'synthesizing', 'speaking', 'followup', 'awaiting_confirmation', 'stopping', 'error'}


class VoiceReportUnavailable(Exception):
    """Transient metadata failure; never authorizes new hardware or Agent work."""



def merge_output(incoming, stored, utterance_id, played):
    """Monotonic output, including late empty snapshots after a playback ACK."""
    def eligible(value):
        return bool(value and value['utteranceId'] == utterance_id and
                    (value.get('done') or value.get('sequence', -1) > played))
    incoming = incoming if eligible(incoming) else None
    stored = stored if eligible(stored) else None
    if not incoming:
        return stored
    if stored and stored.get('sequence', -1) > incoming.get('sequence', -1):
        return stored
    return incoming


def fields(value, names):
    if not isinstance(value, dict) or set(value) != set(names):
        raise ValueError('Invalid strict voice fields')


def control(value):
    voice_dto('RobotVoiceWorkerControl', value)
    fields(value, ('sessionId', 'generation', 'workerGeneration', 'connectionEpoch', 'leaseUntil', 'expiresAt', 'settings', 'enabled', 'resumeListening'))
    import re
    for name in ('sessionId', 'workerGeneration', 'connectionEpoch'):
        if not isinstance(value[name], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,96}', value[name]):
            raise ValueError('Invalid identity')
    if type(value['generation']) is not int or value['generation'] < 1 or type(value['enabled']) is not bool or type(value['resumeListening']) is not bool:
        raise ValueError('Invalid generation')
    fields(value['settings'], ('version', 'mode','transport','wakeWord', 'profileId', 'silenceMs', 'idleToWakeSeconds', 'followupSeconds', 'spokenReply', 'speechSpeed', 'expressionStyle', 'interaction', 'motionAmplitude','waitingSpeech','automaticInterruption'))
    settings = value['settings']
    if settings['mode'] not in {'conversation','wake_only'} or settings['automaticInterruption'] is not False:
        raise ValueError('Invalid voice mode')
    if settings['transport'] not in {'http', 'gateway'}:
        raise ValueError('Invalid voice transport')
    if settings['motionAmplitude'] not in {'gentle','normal','wide'} or type(settings['waitingSpeech']) is not bool:
        raise ValueError('Invalid voice feedback settings')
    if type(settings['speechSpeed']) not in (int, float) or not 0.9 <= settings['speechSpeed'] <= 1.3 or settings['expressionStyle'] not in {'varied', 'calm'} or settings['interaction'] not in {'expressions', 'natural'}:
        raise ValueError('Invalid voice experience settings')
    idle_timeout = settings['idleToWakeSeconds']
    if idle_timeout is not None and (type(idle_timeout) is not int or not 0 <= idle_timeout <= 600):
        raise ValueError('Invalid idle-to-wake timeout')
    if not isinstance(settings['wakeWord'], str) or not re.fullmatch(r'[\u4e00-\u9fff]{3,8}', settings['wakeWord']) or type(settings['silenceMs']) is not int or not 450 <= settings['silenceMs'] <= 1500 or type(settings['followupSeconds']) is not int or not 0 <= settings['followupSeconds'] <= 20 or type(settings['spokenReply']) is not bool:
        raise ValueError('Invalid voice settings')
    from .protocol import remaining
    if value['enabled'] and (not 0 < remaining(value['leaseUntil']) <= 31 or not 0 < remaining(value['expiresAt']) <= 901 or value['leaseUntil'] > value['expiresAt']):
        raise ValueError('Expired voice lease')
    return value


class VoiceBridge:
    def __init__(self, bridge):
        self.bridge = bridge
        self.desired = None
        self.report = {'phase': 'off', 'microphoneOpen': False, 'resourceState': 'idle', 'wakeSequence': 0, 'error': None}
        self.reported_generation = 0
        self.output = None
        self.feedback = None
        self.stream_utterance = None
        self.played_sequence = -1
        self.readiness = {'ready': False, 'message': '等待受管应用加载本机唤醒模型'}
        self.duplex_readiness = {'ready': False, 'message': '当前采用轮次对话，回答时暂停收音'}
        self.seen = 0.0
        self.exchange_lock = asyncio.Lock()
        self.backend_unavailable = False

    def active(self):
        return bool(self.desired and (self.desired['enabled'] or self.report['resourceState'] != 'idle' or self.reported_generation != self.desired['generation']))

    def current(self):
        value = self.desired
        status = self.bridge.status()
        if value and (expired(value['leaseUntil']) or expired(value['expiresAt']) or status['stale'] or status['robot']['connectionEpoch'] != value['connectionEpoch'] or self.bridge.worker_generation != value['workerGeneration']):
            value['enabled'] = False
        return value

    def status(self):
        value = self.current()
        channel_fresh = time.monotonic() - self.seen < 3 and self.bridge.ws is not None
        # Preserve the last known microphone flag when status is stale. A lost
        # connection is not evidence that the physical microphone was closed.
        result = {'readiness': self.readiness if channel_fresh else {'ready': False, 'message': '受管应用语音通道未就绪'},
                  'duplexReadiness': self.duplex_readiness if channel_fresh else {'ready': False, 'message': '校园语音通道未就绪'},
                  'sessionId': value['sessionId'] if value else None, 'generation': value['generation'] if value else 0,
                  'reportedGeneration': self.reported_generation, 'workerGeneration': value['workerGeneration'] if value else None,
                  'connectionEpoch': value['connectionEpoch'] if value else None, **self.report,
                  'stateFresh': bool(channel_fresh and not self.backend_unavailable and (not value or self.reported_generation == value['generation']))}
        if value and value['enabled'] and self.backend_unavailable:
            result['error'] = '语音服务暂时连接中断，正在重新确认；暂时不要提问'
        voice_dto('RobotVoiceBridgeStatus', result)
        return result

    async def backend(self, path, *, data=None, content=None, generation=None, wake_sequence=None, content_type='audio/wav', sequence=None, timeout=8.0):
        headers = {'Authorization': 'Bearer ' + self.bridge.settings.backend_token}
        if content is not None:
            headers.update({'Content-Type': content_type, 'X-Voice-Generation': str(generation), 'X-Voice-Wake-Sequence': str(wake_sequence)})
            if sequence is not None:
                headers['X-Voice-Sequence'] = str(sequence)
        async with self.bridge.client.stream('POST', self.bridge.settings.backend_url + path, json=data if content is None else None, content=content, headers=headers, timeout=timeout) as response:
            response.raise_for_status()
            if self.bridge.settings.mode == 'real' and response.headers.get('x-orulink-data-mode') == 'fixture':
                raise ValueError('Voice authorization rejected')
            value = bytearray()
            async for chunk in response.aiter_bytes():
                value.extend(chunk)
                if len(value) > 65536:
                    raise ValueError('Oversized voice reply')
        envelope = loads(bytes(value))
        if not isinstance(envelope, dict) or envelope.get('ok') is not True or 'data' not in envelope:
            raise ValueError('Voice backend rejected')
        return envelope['data']

    async def report_backend(self, captured, report):
        """Retry status reports only, within the existing unexpired authority."""
        path = '/internal/v1/robot/voice/' + captured['sessionId'] + '/report'
        identity = (captured['sessionId'], captured['generation'])
        for attempt in range(2):
            latest = self.current()
            if not latest or not latest['enabled'] or (latest['sessionId'], latest['generation']) != identity:
                raise ValueError('Voice authority changed during report')
            try:
                async with asyncio.timeout(2.5):
                    result = await self.backend(path, data=report, timeout=2.5)
                voice_dto('RobotVoiceReply', result)
                latest = self.current()
                if latest and (latest['sessionId'], latest['generation']) == identity:
                    if self.backend_unavailable:
                        print('VOICE_CONNECTION recovered: status and authority rechecked', flush=True)
                    self.backend_unavailable = False
                return result
            except httpx.HTTPStatusError as exc:
                if exc.response.status_code not in {429, 500, 502, 503, 504}:
                    raise  # Authentication, revocation and protocol conflicts stop immediately.
            except (httpx.TransportError, TimeoutError):
                pass
            latest = self.current()
            if latest and (latest['sessionId'], latest['generation']) == identity:
                if not self.backend_unavailable:
                    print('VOICE_CONNECTION retrying: transient status-report failure', flush=True)
                self.backend_unavailable = True
            if attempt == 0:
                await asyncio.sleep(0.15)
        # The worker polls again; its independent 12s watchdog and the original
        # page lease remain in force. Never renew them using cached authority.
        raise VoiceReportUnavailable()


def register_voice(app, get_bridge, body):
    @app.get('/internal/voice/worker/assets/{asset_id}')
    async def voice_asset(asset_id: str, request: Request):
        # The middleware authenticates the managed worker. Its token alone must
        # not grant access to unrelated recordings or previous voice replies.
        bridge = get_bridge()
        desired = bridge.voice.current()
        if (not desired or not desired['enabled'] or
                request.headers.get('x-voice-session') != desired['sessionId'] or
                request.headers.get('x-voice-generation') != str(desired['generation'])):
            raise HTTPException(409, 'Old voice asset request')
        output = bridge.voice.output
        feedback = bridge.voice.feedback
        is_feedback = bool(feedback and feedback['generation'] == desired['generation'] and
                           feedback['assetId'] == asset_id and not output and
                           not bridge.voice.report['microphoneOpen'])
        manifest_asset = next((item for item in (output or {}).get('assets', []) if item['assetId'] == asset_id), None)
        if not is_feedback and (not output or output['generation'] != desired['generation'] or
                (output['assetId'] != asset_id and not manifest_asset) or output.get('done')):
            raise HTTPException(409, 'Asset is not the current voice reply')
        if not is_feedback and bridge.voice.stream_utterance and (
                output['utteranceId'] != bridge.voice.stream_utterance or
                (manifest_asset['sequence'] if manifest_asset else output.get('sequence', -1)) <= bridge.voice.played_sequence):
            raise HTTPException(409, 'Voice asset already played or replaced')
        try:
            metadata, content = bridge.store.content(asset_id)
        except (ValueError, OSError) as exc:
            raise HTTPException(404, 'Voice asset unavailable') from exc
        if metadata['mimeType'] != 'audio/wav' or len(content) > (WAITING_CUE_MAX_BYTES if is_feedback else 4194304):
            raise HTTPException(422, 'Invalid voice playback asset')
        return Response(content, media_type='audio/wav', headers={
            'X-Content-Sha256': metadata['sha256'], 'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
        })

    @app.get('/internal/voice/status')
    async def status():
        return success(get_bridge().voice.status())

    @app.post('/internal/voice/worker/feedback')
    async def feedback(request: Request):
        bridge = get_bridge()
        desired = bridge.voice.current()
        value = loads(await body(request))
        voice_dto('RobotVoiceFeedbackInput', value)
        if (not desired or not desired['enabled'] or bridge.voice.report['microphoneOpen'] or
                request.headers.get('x-voice-session') != desired['sessionId'] or
                value['generation'] != desired['generation']):
            raise HTTPException(409, 'Voice feedback authority changed')
        result = await bridge.voice.backend('/internal/v1/robot/voice/' + desired['sessionId'] + '/feedback', data=value, timeout=1)
        voice_dto('RobotVoiceFeedback', result)
        latest = bridge.voice.current()
        if (not latest or not latest['enabled'] or (latest['sessionId'], latest['generation']) !=
                (desired['sessionId'], desired['generation']) or result['generation'] != value['generation'] or
                result['utteranceId'] != value['utteranceId'] or bridge.voice.report['microphoneOpen']):
            raise HTTPException(409, 'Old voice feedback')
        bridge.voice.feedback = result if result['assetId'] else None
        return success(result)

    @app.post('/internal/voice/control')
    async def install(request: Request):
        value = control(loads(await body(request)))
        bridge = get_bridge()
        voice = bridge.voice
        async with voice.exchange_lock:
            old = voice.desired
            if old and old['sessionId'] != value['sessionId'] and voice.active():
                raise HTTPException(409, 'Voice owner busy')
            if old and old['sessionId'] == value['sessionId']:
                if value['enabled'] and (expired(old['leaseUntil']) or expired(old['expiresAt'])):
                    old['enabled'] = False
                    raise HTTPException(409, 'Expired voice control; explicit new start required')
                immutable = ('workerGeneration', 'connectionEpoch', 'settings')
                if value['generation'] < old['generation'] or any(value[key] != old[key] for key in immutable) or (value['generation'] == old['generation'] and not old['enabled'] and value['enabled']):
                    raise HTTPException(409, 'Old/conflicting voice control')
                if value['generation'] == old['generation'] and value['leaseUntil'] < old['leaseUntil']:
                    # A delayed heartbeat cannot shorten a newer lease.
                    value['leaseUntil'] = old['leaseUntil']
                # Authorized heartbeats renew the bounded authority window.
                # Delayed requests never shorten a newer deadline.
                value['expiresAt'] = max(value['expiresAt'], old['expiresAt'])
            physical = bridge.status()
            if value['enabled'] and (physical['stale'] or value['workerGeneration'] != bridge.worker_generation or value['connectionEpoch'] != physical['robot']['connectionEpoch'] or bridge.command_busy):
                raise HTTPException(409, 'Hardware busy/stale')
            if not old or (old['sessionId'], old['generation']) != (value['sessionId'], value['generation']):
                voice.report['phase'] = 'starting' if value['enabled'] else 'stopping'
                voice.output = None
                voice.feedback = None
                voice.stream_utterance = None
                voice.played_sequence = -1
                voice.backend_unavailable = False
            voice.desired = value
        return success({'accepted': True})

    @app.post('/internal/voice/worker/exchange')
    async def exchange(request: Request):
        bridge = get_bridge()
        value = loads(await body(request))
        voice_dto('RobotVoiceWorkerExchange', value)
        fields(value, ('workerGeneration', 'sessionId', 'generation', 'phase', 'microphoneOpen', 'resourceState', 'wakeSequence', 'error', 'readiness', 'duplexReadiness'))
        if value['workerGeneration'] != bridge.worker_generation or not bridge.ws or value['phase'] not in PHASES or type(value['microphoneOpen']) is not bool or type(value['wakeSequence']) is not int or value['wakeSequence'] < 0 or type(value['generation']) is not int or value['generation'] < 0 or (value['error'] is not None and (not isinstance(value['error'], str) or len(value['error']) > 300)):
            raise HTTPException(409, 'Worker voice identity mismatch')
        if value['resourceState'] == 'idle' and value['microphoneOpen']:
            raise ValueError('Microphone cannot be open without a resource owner')
        fields(value['readiness'], ('ready', 'message'))
        if type(value['readiness']['ready']) is not bool or not isinstance(value['readiness']['message'], str) or len(value['readiness']['message']) > 300:
            raise ValueError('Invalid readiness')
        voice = bridge.voice
        result = None
        async with voice.exchange_lock:
            voice.readiness = value['readiness']
            voice.duplex_readiness = value['duplexReadiness']
            voice.seen = time.monotonic()
            desired = voice.current()
            if desired and desired['workerGeneration'] != value['workerGeneration'] and value['sessionId'] is None and not value['microphoneOpen'] and value['resourceState'] == 'idle' and value['phase'] == 'off' and not bridge.status()['stale']:
                desired['enabled'] = False
                voice.report = {key: value[key] for key in ('phase', 'microphoneOpen', 'resourceState', 'wakeSequence', 'error')}
                voice.reported_generation = desired['generation']
            matching = bool(desired and desired['workerGeneration'] == value['workerGeneration'] and desired['sessionId'] == value['sessionId'] and desired['generation'] == value['generation'])
            if matching:
                voice.report = {key: value[key] for key in ('phase', 'microphoneOpen', 'resourceState', 'wakeSequence', 'error')}
                voice.reported_generation = value['generation']
            captured = deepcopy(desired) if matching and desired['enabled'] else None
        if captured:
            try:
                report = {key: value[key] for key in ('generation', 'phase', 'microphoneOpen', 'resourceState', 'wakeSequence', 'error')}
                report.update(workerGeneration=captured['workerGeneration'], connectionEpoch=captured['connectionEpoch'])
                result = await voice.report_backend(captured, report)
            except VoiceReportUnavailable:
                raise HTTPException(503, 'Voice status temporarily unavailable')
            except Exception as exc:
                print('VOICE_CONNECTION stopped: status rejected (' + type(exc).__name__ + ')', flush=True)
                result = None
                async with voice.exchange_lock:
                    latest = voice.current()
                    if latest and (latest['sessionId'], latest['generation']) == (captured['sessionId'], captured['generation']):
                        latest['enabled'] = False
        async with voice.exchange_lock:
            latest = voice.current()
            if not captured or not latest or not latest['enabled'] or (latest['sessionId'], latest['generation']) != (captured['sessionId'], captured['generation']):
                result = None
            elif result and result.get('stopped'):
                latest['enabled'] = False
                result = None
            elif result:
                if result['generation'] != latest['generation']:
                    raise ValueError('Old voice reply')
                if not result['error'] and voice.stream_utterance:
                    result['output'] = merge_output(result['output'], voice.output, voice.stream_utterance, voice.played_sequence)
                voice.output = result['output']
            response = {'control': deepcopy(latest), 'reply': result}
        voice_dto('RobotVoiceExchangeResult', response)
        return success(response)

    @app.post('/internal/voice/worker/utterances/{utterance_id}')
    async def utterance(utterance_id: str, request: Request):
        bridge = get_bridge()
        desired = bridge.voice.current()
        if not desired or not desired['enabled'] or request.headers.get('x-voice-session') != desired['sessionId'] or request.headers.get('x-voice-generation') != str(desired['generation']):
            raise HTTPException(409, 'Old voice utterance')
        import re
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,96}', utterance_id) or request.headers.get('content-type') != 'audio/wav':
            raise HTTPException(422, 'Invalid voice utterance')
        content = await body(request, 330000)
        latest = bridge.voice.current()
        if not latest or not latest['enabled'] or (latest['sessionId'], latest['generation']) != (desired['sessionId'], desired['generation']):
            raise HTTPException(409, 'Voice authority changed during upload')
        wake_sequence = request.headers.get('x-voice-wake-sequence', '')
        if not wake_sequence.isascii() or not wake_sequence.isdecimal() or len(wake_sequence) > 6:
            raise ValueError('Invalid wake sequence')
        bridge.voice.output = None
        bridge.voice.feedback = None
        # Upload only an activated utterance, never an idle microphone buffer.
        response = await bridge.voice.backend('/internal/v1/robot/voice/' + desired['sessionId'] + '/utterances/' + utterance_id, content=content, generation=desired['generation'], wake_sequence=int(wake_sequence))
        return success(response)

    @app.post('/internal/voice/worker/streams/{utterance_id}/{action}')
    async def stream(utterance_id: str, action: str, request: Request):
        import re
        bridge = get_bridge()
        desired = bridge.voice.current()
        if not desired or not desired['enabled'] or request.headers.get('x-voice-session') != desired['sessionId'] or request.headers.get('x-voice-generation') != str(desired['generation']):
            raise HTTPException(409, 'Old voice stream')
        if desired['settings']['mode'] != 'conversation' or desired['settings']['transport'] != 'gateway':
            raise HTTPException(403, 'Streaming input is not selected')
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,96}', utterance_id) or action not in {'start', 'chunks', 'end', 'cancel', 'playback'}:
            raise HTTPException(422, 'Invalid streaming operation')
        captured = deepcopy(desired)
        path = '/internal/v1/robot/voice/' + captured['sessionId'] + '/streams/' + utterance_id + '/' + action
        if action == 'chunks':
            if request.headers.get('content-type') != 'application/octet-stream':
                raise HTTPException(422, 'Expected PCM16')
            content = await body(request, 1920)
            sequence = request.headers.get('x-voice-sequence', '')
            if not content or len(content) % 2 or not re.fullmatch(r'[0-9]{1,4}', sequence) or int(sequence) >= 2000:
                raise HTTPException(422, 'Invalid PCM frame/sequence')
            data = None
        else:
            content = None
            data = loads(await body(request, 2048))
            if action == 'cancel':
                fields(data, ('generation',))
                if type(data['generation']) is not int:
                    raise ValueError('Invalid cancel generation')
            else:
                voice_dto({'start': 'RobotVoiceStreamStart', 'end': 'RobotVoiceStreamEnd', 'playback': 'RobotVoicePlayback'}[action], data)
            if data['generation'] != captured['generation']:
                raise HTTPException(409, 'Old stream generation')
            if action == 'playback' and data['state'] == 'started':
                output = bridge.voice.output
                if not output or output['utteranceId'] != utterance_id or output['assetId'] != data['assetId'] or output.get('sequence') != data['sequence'] or bridge.voice.report['microphoneOpen']:
                    raise HTTPException(409, 'Playback identity/microphone mismatch')
        latest = bridge.voice.current()
        if not latest or not latest['enabled'] or (latest['sessionId'], latest['generation']) != (captured['sessionId'], captured['generation']):
            raise HTTPException(409, 'Stream authority changed')
        response = await bridge.voice.backend(path, data=data, content=content, generation=captured['generation'],
                                              content_type='application/octet-stream', sequence=int(sequence) if action == 'chunks' else None,
                                              timeout=START_RELAY_TIMEOUT_SECONDS if action == 'start' else 8.0)
        latest = bridge.voice.current()
        if not latest or not latest['enabled'] or (latest['sessionId'], latest['generation']) != (captured['sessionId'], captured['generation']):
            raise HTTPException(409, 'Stream authority changed during relay')
        if action == 'start':
            bridge.voice.output = None
            bridge.voice.feedback = None
            bridge.voice.stream_utterance = utterance_id
            bridge.voice.played_sequence = -1
        if action == 'playback':
            voice_dto('RobotVoiceReply', response['reply'])
            if response['reply'].get('generation') != captured['generation']:
                raise ValueError('Playback reply generation mismatch')
            if data['state'] == 'finished':
                bridge.voice.played_sequence = max(bridge.voice.played_sequence, data['sequence'])
            bridge.voice.output = response['reply']['output']
        return success(response)
