"""Latest installed managed SDK adapter and an explicitly separate simulator.

No watcherobot import on module import. The real robot is injected by official
ApplicationContext. Serial execution and a distinct cancellation path own leases.
"""
from __future__ import annotations

import hashlib
import base64
import json
import importlib.metadata
import importlib.util
import io
import re
import threading
import time
import wave
from pathlib import Path
from types import MappingProxyType

from PIL import Image, ImageDraw

from .protocol import ROOT, loads, remaining, utc
from .storage import validate_media
from .voice_faces import voice_face


class ActionCancelled(Exception):
    pass


class ActionFailed(Exception):
    pass


class FaceTrackingStartRejected(ActionFailed):
    code = 'FACE_TRACKING_START_REJECTED'


class VisionConfigurationError(ActionFailed):
    code = 'VISION_CONFIGURATION_ERROR'


class OutcomeUnknown(Exception):
    pass


class MicrophoneDiscontinuity(ActionFailed):
    """A damaged utterance, not an ambiguous microphone lease."""


def is_sdk_error(exc):
    # Keep the simulator/import-only tools independent of SDK installation.
    try:
        from watcherobot.errors import WatcheRobotError
    except ImportError:
        return False
    return isinstance(exc, WatcheRobotError)


def is_sdk_rejection(exc):
    try:
        from watcherobot.errors import CommandError
    except ImportError:
        return False
    return isinstance(exc, CommandError)


def rejection_message(exc):
    # Only expose bounded machine codes. Raw SDK exceptions may contain URLs.
    reason = getattr(exc, 'reason', None)
    code = f'（{reason}）' if isinstance(reason, str) and re.fullmatch(r'[A-Za-z0-9_.:-]{1,80}', reason) else ''
    return '设备明确拒绝请求' + code + '，请检查设备能力、占用和配置'


def face_tracking_diagnostic(stage, command_id, *, vision=None, exc=None):
    """Record bounded machine facts only; never raw exceptions or image/person data."""
    def machine(value):
        return value if isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_.:-]{1,96}', value) else None
    def integer(value):
        return value if type(value) is int else None
    def boolean(value):
        return value if type(value) is bool else None
    value = {'stage': stage, 'commandId': machine(command_id), 'at': utc()}
    if exc is not None:
        value.update(sdkCommand=machine(getattr(exc, 'message_type', None)), reason=machine(getattr(exc, 'reason', None)))
    if vision is not None:
        model = getattr(vision, 'model', None)
        capabilities = getattr(vision, 'capabilities', None)
        value['vision'] = {'backend': machine(getattr(vision, 'backend', None)), 'health': machine(getattr(vision, 'health', None)),
            'statusCode': integer(getattr(vision, 'status_code', None)), 'initialized': boolean(getattr(vision, 'initialized', None)),
            'connected': boolean(getattr(vision, 'connected', None)), 'streaming': boolean(getattr(vision, 'streaming', None)),
            'inferencing': boolean(getattr(vision, 'inferencing', None)), 'inferenceSupported': boolean(getattr(capabilities, 'inference', None)),
            'previewSupported': boolean(getattr(capabilities, 'preview', None)), 'modelId': integer(getattr(model, 'model_id', None)),
            'containsFaceClass': boolean(getattr(model, 'contains_face_class', None)), 'modelVerified': boolean(getattr(model, 'verified', None))}
    print('FACE_TRACKING_DIAGNOSTIC ' + json.dumps(value, ensure_ascii=True, separators=(',', ':')), flush=True)


def wav_bytes(pcm, sample_rate):
    output = io.BytesIO()
    with wave.open(output, 'wb') as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm)
    return output.getvalue()


def playback_pcm(content):
    try:
        validate_media(content, 'audio/wav', playback=True)
        with wave.open(io.BytesIO(content), 'rb') as wav:
            return wav.readframes(wav.getnframes())
    except (ValueError, wave.Error, EOFError) as exc:
        raise ActionFailed('声音格式不符合机器人播放要求，未提交播放') from exc


def sdk_baseline():
    try:
        baseline = loads((ROOT / 'contracts/robot/v1/sdk-baseline.json').read_text(encoding='utf-8'))
        location = importlib.util.find_spec('watcherobot')
        if not location or not location.origin or importlib.metadata.version('watcherobot') != baseline['sdkVersion']:
            raise ValueError('SDK version mismatch')
        root = Path(location.origin).parent
        for file, digest in baseline['sourceSha256'].items():
            if hashlib.sha256((root / file).read_bytes()).hexdigest() != digest:
                raise ValueError('SDK source fingerprint mismatch')
        return baseline
    except (OSError, ValueError, importlib.metadata.PackageNotFoundError) as exc:
        raise RuntimeError('Installed SDK baseline could not be verified') from exc


class SDKAdapter:
    # The three SDK base presets also support eye, color, tag and accessory
    # parameters. Screen scenes are built from these real SDK parameters.
    PRESETS = MappingProxyType({'idle': 'standby', 'focusing': 'standby', 'listening': 'standby', 'thinking': 'thinking',
                               'speaking': 'speaking', 'completed': 'standby', 'error': 'standby'})

    def __init__(self, robot, motion_center=None):
        self.robot = robot
        self.jobs = {}
        self.camera_recording = None
        self.voice_motion_job = None
        self.lock = threading.RLock()
        self.current = None
        self.microphone = None
        self.tracking_preview = None
        self.cancel_signal = threading.Event()
        self.poisoned = False
        self.microphone_counters = (0, 0)
        # Absolute servo centers are hardware calibration, never inferred from SDK methods.
        self.motion_center = None
        if motion_center is not None:
            if not isinstance(motion_center, (list, tuple)) or len(motion_center) != 2 or not all(type(value) is int and 15 <= value <= 165 for value in motion_center):
                raise ValueError('Both calibrated motion centers must be integers in 15..165')
            self.motion_center = tuple(motion_center)

    def snapshot(self):
        info = self.robot.refresh_device_info(timeout=2.0)
        available = set(self.robot.capabilities)
        from .camera_stream import video_encoder_available
        mapping = {'behavior.play': ('behavior', 'behavior.play'), 'camera.capture': ('camera.capture', 'camera', 'camera.capture.v1'),
                   'microphone.record': ('microphone', 'microphone.stream'), 'audio.play': ('audio.stream',), 'presentation.set': ('expression.runtime.v3',),
                   'expression.set': ('expression.runtime.v3',), 'motion.play': ('motion', 'motion.move_to'),
                   'face_tracking.run': ('face_tracking.preview.v1', 'face_tracking.control.v1'),
                   'camera.run': ('recording.host.v1',), 'camera.record': ('recording.host.v1',)}
        return {'observedAt': utc(), 'sdkChannelState': 'unknown' if self.poisoned else 'ready',
                'reportedModel': info['model'][:100] if isinstance(info.get('model'), str) else None,
                'reportedFirmware': info['firmware_version'][:100] if isinstance(info.get('firmware_version'), str) else None, 'reportedResourceVersion': None,
                'telemetry': self.telemetry(info),
                'motion': {'supported': any(cap in available for cap in mapping['motion.play']), 'configured': self.motion_center is not None,
                           'version': getattr(self, 'motion_version', 0), 'panCenter': self.motion_center[0] if self.motion_center else None,
                           'tiltCenter': self.motion_center[1] if self.motion_center else None, 'source': getattr(self, 'motion_source', 'environment' if self.motion_center else 'missing'),
                           'observedAt': utc(), 'stale': False},
                'capabilities': [{'name': name, 'state': 'advertised' if (all(cap in available for cap in caps) if name == 'face_tracking.run' else any(cap in available for cap in caps)) and (name != 'motion.play' or self.motion_center is not None) and (name != 'camera.record' or video_encoder_available()) else 'unknown', 'verifiedAt': None} for name, caps in mapping.items()], 'resourceOwners': []}

    @staticmethod
    def telemetry(info):
        # Forward explicit firmware values only. Never infer percent from voltage.
        battery = info.get('battery') if isinstance(info.get('battery'), dict) else {}
        percent = battery.get('percent', info.get('battery_percent'))
        charging = battery.get('charging', info.get('charging'))
        voltage = battery.get('voltage_mv', info.get('battery_voltage_mv'))
        percent = percent if type(percent) in (int, float) and 0 <= percent <= 100 else None
        charging = charging if type(charging) is bool else None
        voltage = voltage if type(voltage) is int and 0 <= voltage <= 20000 else None
        supported = any(value is not None for value in (percent, charging, voltage))
        text = lambda key: info[key][:100] if isinstance(info.get(key), str) else None
        return {'model':text('model'), 'firmware':text('firmware_version'),
                'battery': {'percent':percent,'charging':charging,'voltageMv':voltage,'supported':supported,
                            'observedAt':utc() if supported else None,'stale':not supported}}

    def configure_motion(self, centers, version, source):
        with self.lock:
            if self.current is not None or self.poisoned:
                return
            self.motion_center = centers
            self.motion_version, self.motion_source = version, source

    def recover_resources(self, command_type):
        """Confirm domain-wide stop on a fresh, otherwise idle Application.

        Never reuse old SDK Job/stream IDs. Old microphone and host-recording
        leases have no public global stop in this baseline: require a new device
        connection instead of assuming they were released by a process restart.
        """
        callbacks = {
            'motion.play': ('motion', lambda: self.robot.motion.stop()),
            'behavior.play': ('behavior', lambda: self.robot.behavior.stop()),
            'audio.play': ('audio.stream', lambda: self.robot.audio.stop()),
            'expression.set': ('expression.runtime.v3', lambda: self.robot.expression_runtime.stop()),
            'presentation.set': ('expression.runtime.v3', lambda: self.robot.expression_runtime.stop()),
            'face_tracking.run': ('face_tracking.control.v1', lambda: self.robot.face_tracking.stop(policy='hold', timeout=3)),
        }
        if command_type not in callbacks:
            return False
        capability, stop = callbacks[command_type]
        if not any(self.robot.supports(name) for name in (capability, capability + '.move_to', capability + '.play')):
            return False
        with self.lock:
            if self.poisoned or self.current is not None or self.microphone or self.voice_motion_job:
                raise OutcomeUnknown('Cannot recover resources while an owner is active')
            try:
                stop()
            except Exception as exc:
                # A rejected stop does not prove that an earlier lease is free.
                if is_sdk_rejection(exc):
                    return False
                self.poisoned = True
                raise OutcomeUnknown('Previous Application cleanup not confirmed') from exc
        return True

    def check_cancel(self):
        if self.cancel_signal.is_set():
            raise ActionCancelled('User cancelled')

    def submission_failure(self, exc, message, *, validation=False):
        """NACK is non-execution; a lost acknowledgement remains fail-closed.

        validation=True is restricted to SDK methods whose ValueError/TypeError
        validation precedes their single command submission, not cleanup calls.
        """
        if is_sdk_rejection(exc):
            raise ActionFailed(rejection_message(exc)) from exc
        if validation and isinstance(exc, (ValueError, TypeError)):
            raise ActionFailed('机器人请求参数无效，未提交执行') from exc
        self.poisoned = True
        raise OutcomeUnknown(message) from exc

    def confirm_failed_audio_stop(self, command):
        if command.get('type') != 'audio.play':
            return
        # SDK audio_send_failed is a local terminal state. Its automatic stop
        # is best effort, so require our own stop ACK before releasing audio.
        try:
            self.robot.audio.stop()
        except Exception as exc:
            self.poisoned = True
            raise OutcomeUnknown('Failed audio cleanup not confirmed') from exc

    def wait_job(self, command, job):
        with self.lock:
            self.jobs[command['commandId']] = job
        if self.cancel_signal.is_set():
            # A cancellation can race job creation. Confirm the real job before releasing ownership.
            try:
                job.cancel()
                job.wait(1.0)
            except Exception:
                pass
            if getattr(job.state, 'value', job.state) not in {'completed', 'cancelled', 'failed'}:
                self.poisoned = True
                raise OutcomeUnknown('SDK job cancellation unknown')
            if getattr(job.state, 'value', job.state) == 'failed':
                self.confirm_failed_audio_stop(command)
            raise ActionCancelled('User cancelled; SDK job is terminal')
        try:
            job.wait(min(120.0, max(0.01, remaining(command['expiresAt']))))
        except Exception as exc:
            state = getattr(job.state, 'value', job.state)
            if state == 'cancelled':
                raise ActionCancelled('SDK confirmed cancellation') from exc
            if state == 'failed':
                self.confirm_failed_audio_stop(command)
                raise ActionFailed('SDK confirmed failure') from exc
            self.poisoned = True
            raise OutcomeUnknown('SDK job completion unknown') from exc
        state = getattr(job.state, 'value', job.state)
        if state == 'cancelled':
            raise ActionCancelled('SDK confirmed cancellation')
        if state == 'failed':
            self.confirm_failed_audio_stop(command)
            raise ActionFailed('SDK confirmed failure')
        if state != 'completed':
            self.poisoned = True
            raise OutcomeUnknown('Non-terminal SDK job')
        return {'sdkJobId': job.id, 'sdkState': 'completed'}, None

    def submit_job(self, command, callback, *args, **kwargs):
        with self.lock:
            self.check_cancel()
            if self.poisoned or self.current != command['commandId']:
                raise OutcomeUnknown('Hardware owner changed')
            if remaining(command['expiresAt']) <= 0:
                raise ActionFailed('Command expired before SDK submission')
            try:
                job = callback(*args, **kwargs)
            except Exception as exc:
                self.submission_failure(exc, 'SDK job submission not confirmed', validation=True)
            self.jobs[command['commandId']] = job
        return self.wait_job(command, job)

    def motion(self, command):
        if self.motion_center is None or not any(self.robot.supports(name) for name in ('motion', 'motion.move_to')):
            raise ActionFailed('Motion capability or calibrated centers unavailable')
        pan, tilt = self.motion_center
        center = (pan, tilt)
        horizontal, vertical, duration = {'gentle':(10,8,650),'normal':(30,15,1000),'wide':(45,20,1400)}[command['payload'].get('amplitude','normal')]
        paths = {
            'look_left': [(pan - horizontal, tilt)], 'look_right': [(pan + horizontal, tilt)], 'center': [center],
            'look_up': [(pan, tilt - vertical)], 'look_down': [(pan, tilt + vertical)],
            'sway': [center, (pan - horizontal, tilt), (pan + horizontal, tilt), center],
            'nod': [center, (pan, tilt - vertical), (pan, tilt + vertical), center],
        }
        evidence = None
        for target_pan, target_tilt in paths[command['payload']['preset']]:
            # Keep the offset presets inside the same project input bounds.
            # These bounds are not a substitute for device-specific calibration.
            target_pan = max(15, min(165, target_pan))
            target_tilt = max(15, min(165, target_tilt))
            self.check_cancel()
            if remaining(command['expiresAt']) < 1.0:
                raise ActionFailed('Motion deadline too short for another step')
            evidence = self.submit_job(command, self.robot.motion.move_to, pan_deg=target_pan,
                                       tilt_deg=target_tilt, duration_ms=duration, profile='ease_in_out')
        return evidence

    def record(self, command):
        duration = command['payload']['durationSeconds']
        target = 16000 * 2 * duration
        microphone = self.robot.microphone.open_pcm()
        with self.lock:
            self.microphone = microphone
        chunks, count = [], 0
        deadline = time.monotonic() + min(duration + 3.0, max(0.01, remaining(command['expiresAt'])))
        try:
            fmt = microphone.format
            if (fmt.sample_rate_hz, fmt.channels, fmt.sample_width_bytes, fmt.encoding) != (16000, 1, 2, 'pcm_s16le'):
                raise ActionFailed('Unexpected microphone PCM format')
            while count < target:
                self.check_cancel()
                budget = deadline - time.monotonic()
                if budget <= 0:
                    raise ActionFailed('Incomplete recording')
                try:
                    packet = microphone.read(timeout=min(0.2, budget))
                except TimeoutError:
                    continue
                if len(packet.data) % 2:
                    raise ActionFailed('Unaligned PCM')
                chunks.append(packet.data)
                count += len(packet.data)
            self.check_cancel()
            if microphone.dropped_frames or microphone.decode_failures:
                raise ActionFailed('Recording has dropped/undecodable packets')
            return wav_bytes(b''.join(chunks)[:target], 16000)
        finally:
            try:
                microphone.close()
            except Exception as exc:
                self.poisoned = True
                raise OutcomeUnknown('Microphone lease release unknown') from exc
            finally:
                with self.lock:
                    self.microphone = None

    def execute(self, command, store, asset_store):
        with self.lock:
            if self.poisoned or self.current is not None:
                raise OutcomeUnknown('SDK resource cleanup pending')
            self.current = command['commandId']
            self.cancel_signal.clear()
        try:
            kind, payload = command['type'], command['payload']
            if kind == 'camera.run':
                from .camera_stream import run_camera
                return run_camera(self, command, store)
            if kind == 'face_tracking.run':
                return self.track_face(command, store)
            if kind == 'behavior.play':
                return self.submit_job(command, self.robot.behavior.play, 'happy', repeat=1)
            if kind == 'motion.play':
                return self.motion(command)
            if kind == 'expression.set':
                if not self.robot.supports('expression.runtime.v3'):
                    raise ActionFailed('Expression runtime is not advertised')
                with self.lock:
                    self.check_cancel()
                    if payload['preset'] == 'off':
                        self.robot.expression_runtime.stop()
                    else:
                        scene = loads((ROOT / 'contracts/robot/v1/expression-scenes.json').read_text(encoding='utf-8'))
                        selected = next((value for value in scene if value['id'] == payload['preset']), None)
                        if not selected:
                            raise ActionFailed('Unknown expression scene')
                        # Reset attributes so a previous wink/accessory does not leak.
                        parameters = {'style':'watcher','gaze_x':0.0,'gaze_y':0.0,'openness':1.0,'spacing':1.0,
                                      'scale':1.0,'scale_x':1.0,'scale_y':1.0,'roundness':0.75,'stroke':1.0,
                                      'left_openness':1.0,'right_openness':1.0,'tilt_deg':0,'left_tilt_deg':0,'right_tilt_deg':0,
                                      'tag':'none','accessory':'none','auto_blink':True,'blink_interval_ms':3000,
                                      'blink_duration_ms':180,'color':'#83C7FF','transition_ms':240}
                        parameters.update(selected['parameters'])
                        # Per-eye openness remains explicit when clearing a wink.
                        # Apply a shared scene's openness equally to both eyes.
                        if 'openness' in selected['parameters']:
                            parameters['left_openness'] = selected['parameters'].get('left_openness', parameters['openness'])
                            parameters['right_openness'] = selected['parameters'].get('right_openness', parameters['openness'])
                            parameters['openness'] = 1.0
                        self.robot.expression_runtime.start(selected['preset'], **parameters)
                return {'sdkJobId': None, 'sdkState': 'acknowledged'}, None
            if kind == 'camera.capture':
                image = self.robot.camera.capture(timeout=min(5.0, max(0.01, remaining(command['expiresAt']))))
                self.check_cancel()
                if image.content_type != 'image/jpeg':
                    raise ActionFailed('Camera did not return JPEG')
                return {'sdkJobId': None, 'sdkState': 'captured'}, store.artifact(command['commandId'], image.data, 'image/jpeg')
            if kind == 'microphone.record':
                content = self.record(command)
                self.check_cancel()
                return {'sdkJobId': None, 'sdkState': 'recorded'}, store.artifact(command['commandId'], content, 'audio/wav')
            if kind == 'audio.play':
                metadata, content = asset_store.content(payload['assetId'])
                if metadata['mimeType'] != 'audio/wav':
                    raise ActionFailed('Unsupported playback asset')
                pcm = playback_pcm(content)
                self.check_cancel()
                return self.wait_job(command, self.robot.audio.play_pcm(pcm, sample_rate_hz=24000, channels=1, sample_width_bytes=2))
            if kind == 'presentation.set':
                preset = self.PRESETS[payload['preset']]
                if not self.robot.supports('expression.runtime.v3'):
                    raise ActionFailed('Presentation capability is not advertised by this firmware')
                self.check_cancel()
                self.robot.expression_runtime.start(preset)
                return {'sdkJobId': None, 'sdkState': 'acknowledged'}, None
            raise ActionFailed('Unsupported SDK action')
        except (ActionCancelled, ActionFailed, OutcomeUnknown):
            raise
        except Exception as exc:
            if is_sdk_rejection(exc) and not self.microphone and not self.tracking_preview and not self.camera_recording:
                raise ActionFailed(rejection_message(exc)) from exc
            # After SDK submission a transport exception is not proof of non-execution.
            self.poisoned = True
            raise OutcomeUnknown('SDK outcome could not be confirmed') from exc
        finally:
            with self.lock:
                if not self.poisoned:
                    self.jobs.pop(command['commandId'], None)
                    self.current = None

    def cancel(self, command_id):
        with self.lock:
            if self.current != command_id:
                return 'not_supported'
            self.cancel_signal.set()
            if self.camera_recording is not None:
                # The capture owner requests stop and drains its terminal marker.
                return 'requested'
            jobs = [job for job in (self.jobs.get(command_id), self.voice_motion_job) if job]
            microphone = self.microphone
            preview = self.tracking_preview
        try:
            if preview:
                preview.close()
                with self.lock:
                    if self.tracking_preview is preview:
                        self.tracking_preview = None
            # Stop audio and accompaniment together, without overwriting either handle.
            for job in jobs:
                try:
                    job.cancel()
                except Exception:
                    pass  # Still attempt the other resource; terminal checks below decide release.
            deadline = time.monotonic() + 1.5
            for job in jobs:
                try:
                    job.wait(max(0.01, deadline - time.monotonic()))
                except Exception:
                    pass
            if microphone:
                # Serialize close with voice_open/voice_close. SDK close is
                # idempotent and a concurrent second close may return early.
                with self.lock:
                    microphone.close()
                    if not microphone.closed:
                        raise OutcomeUnknown('Microphone close did not finish')
                    if self.microphone is microphone:
                        self.microphone = None
            if any(getattr(job.state, 'value', job.state) not in {'completed', 'cancelled', 'failed'} for job in jobs):
                return 'not_confirmed'
            return 'confirmed' if jobs or microphone or preview else 'requested'
        except Exception:
            self.poisoned = True
            return 'not_confirmed'

    def track_face(self, command, store):
        """Standalone device-side tracking; bounded, cancellable, latest-frame only."""
        options = command['payload']
        sizes = {'240': (240, 240), '416': (416, 416), '640': (640, 480)}
        width, height = sizes[options['resolution']]
        preview = None
        path = store.root / ('face_' + command['commandId'] + '.json')
        vision_note = '固件未声明视觉状态查询，当前模型尚未核实'
        if self.robot.supports('vision.status.v1'):
            try:
                vision = self.robot.vision.status(timeout=3)
            except Exception as exc:
                # This read-only optional observation owns no hardware resource.
                # Some firmware advertises it but rejects its executor; the SDK
                # tracking start remains authoritative, without replaying starts.
                if not is_sdk_rejection(exc):
                    face_tracking_diagnostic('vision_query_unavailable', command['commandId'])
                    raise ActionFailed('视觉状态查询未完成，尚未启动人脸跟踪；请检查设备连接') from exc
                vision = None
                vision_note = '设备也拒绝了视觉状态查询，当前模型和视觉健康状态尚未核实'
                print('FACE_TRACKING status_unavailable: ' + rejection_message(exc), flush=True)
                face_tracking_diagnostic('vision_query_rejected', command['commandId'], exc=exc)
        else:
            vision = None
            face_tracking_diagnostic('vision_query_not_advertised', command['commandId'])
        if vision is not None:
            face_tracking_diagnostic('vision_query_ready', command['commandId'], vision=vision)
            if vision.health == 'error':
                raise VisionConfigurationError('设备视觉服务明确报告异常，请先检查固件视觉状态')
            if vision.model is not None and not vision.model.contains_face_class:
                raise VisionConfigurationError('当前设备视觉模型不包含人脸类别，请在官方工具中选择支持人脸的模型后重试')
            vision_note = '视觉状态查询通过，启动失败仍需检查跟踪执行器与设备资源占用'
        searching = options.get('searchWhenLost', False)
        if searching and (self.motion_center is None or not any(self.robot.supports(name) for name in ('motion', 'motion.move_to'))):
            raise ActionFailed('主动寻找人脸需要运动能力和已确认的中心角')
        search_step = 0
        last_target = time.monotonic()
        next_search = last_target + 3
        try:
            self.check_cancel()
            try:
                face_tracking_diagnostic('preview_start_requested', command['commandId'])
                preview = self.robot.face_tracking.open_preview(width=width, height=height,
                    frame_stride=options['frameStride'], stop_policy=options['stopPolicy'], queue_size=1, timeout=10.0)
            except Exception as exc:
                if is_sdk_rejection(exc):
                    face_tracking_diagnostic('preview_start_rejected', command['commandId'], exc=exc)
                    raise FaceTrackingStartRejected('人脸跟踪预览启动被设备拒绝：' + rejection_message(exc) + '。' + vision_note + '。先停止实时摄像头和其他跟踪任务，再检查官方人脸模型与固件跟踪设置；实时摄像头可用不能证明跟踪可用。未自动重试启动。') from exc
                raise
            face_tracking_diagnostic('preview_opened', command['commandId'])
            with self.lock:
                self.tracking_preview = preview
            deadline = time.monotonic() + options['durationSeconds']
            last_frame = time.monotonic()
            while time.monotonic() < deadline:
                self.check_cancel()
                try:
                    frame = preview.read(timeout=0.2)
                except TimeoutError:
                    if time.monotonic() - last_frame > 8:
                        raise ActionFailed('Face tracking preview stopped producing frames')
                    continue
                except Exception:
                    self.check_cancel()
                    raise
                last_frame = time.monotonic()
                self.check_cancel()
                with Image.open(io.BytesIO(frame.jpeg)) as source:
                    if source.format != 'JPEG' or source.width > 640 or source.height > 640:
                        raise ActionFailed('Unexpected face preview dimensions')
                    source.thumbnail((640, 640))
                    source = source.convert('RGB')
                    image = io.BytesIO()
                    for quality in (65, 45, 25, 15):
                        image.seek(0)
                        image.truncate()
                        source.save(image, format='JPEG', quality=quality)
                        if image.tell() <= 32768:
                            break
                    if image.tell() > 32768:
                        source.thumbnail((480, 480))
                        image.seek(0)
                        image.truncate()
                        source.save(image, format='JPEG', quality=20)
                if image.tell() > 32768:
                    raise ActionFailed('Face preview exceeds project limit')
                telemetry = frame.telemetry
                now = time.monotonic()
                if telemetry.target_visible:
                    last_target = now
                    next_search = now + 3
                    search_step = 0
                value = {'commandId': command['commandId'], 'observedAt': utc(),
                    'width': frame.width, 'height': frame.height, 'sequence': frame.sequence,
                    'targetVisible': telemetry.target_visible, 'state': telemetry.state,
                    'panVelocity': telemetry.pan_velocity_deg_s, 'tiltVelocity': telemetry.tilt_velocity_deg_s,
                    'searchPhase': 'following' if telemetry.target_visible else 'searching' if searching and 0 < search_step < 6 else 'waiting',
                    'searchStep': search_step,
                    'faces': [{'x': f.x, 'y': f.y, 'width': f.width, 'height': f.height, 'score': f.score} for f in frame.faces],
                    'jpeg': base64.b64encode(image.getvalue()).decode('ascii')}
                temp = path.with_suffix('.tmp')
                temp.write_text(json.dumps(value), encoding='utf-8')
                temp.replace(path)
                if searching and not telemetry.target_visible and now >= next_search and now - last_target >= 3 and search_step < 6 and deadline - now > 12:
                    # Firmware tracking owns the servos. Release that owner
                    # before any host motion; do not fight its control loop.
                    try:
                        self.robot.face_tracking.stop(policy='hold', timeout=3)
                    except Exception as exc:
                        self.poisoned = True
                        raise OutcomeUnknown('寻找前未确认释放人脸跟踪控制') from exc
                    with self.lock:
                        self.tracking_preview = None
                    preview = None
                    self.check_cancel()
                    pan, tilt = self.motion_center
                    offset = (-30, 30, -45, 45, -20, 0)[search_step]
                    self.submit_job(command, self.robot.motion.move_to,
                        pan_deg=max(15, min(165, pan + offset)), tilt_deg=tilt,
                        duration_ms=1400, profile='ease_in_out')
                    self.check_cancel()
                    search_step += 1
                    preview = self.robot.face_tracking.open_preview(width=width, height=height,
                        frame_stride=options['frameStride'], stop_policy=options['stopPolicy'], queue_size=1,
                        timeout=min(10.0, max(0.1, remaining(command['expiresAt']) - 1)))
                    with self.lock:
                        self.tracking_preview = preview
                    last_frame = time.monotonic()
                    next_search = last_frame + 3
            return {'sdkJobId': None, 'sdkState': 'tracking_finished'}, None
        finally:
            try:
                if preview:
                    try:
                        # SDK close sends preview.stop, releasing firmware motion ownership.
                        preview.close()
                    except Exception as exc:
                        self.poisoned = True
                        raise OutcomeUnknown('Face tracking stop not confirmed') from exc
                    with self.lock:
                        if self.tracking_preview is preview:
                            self.tracking_preview = None
            finally:
                path.unlink(missing_ok=True)
                path.with_suffix('.tmp').unlink(missing_ok=True)

    def input(self):
        try:
            event = self.robot.inputs.wait(timeout=0.2)
        except TimeoutError:
            return None
        data = {'source': event.source, 'action': event.action, 'deviceTimestampMs': event.timestamp_ms}
        if event.source == 'back_touch':
            data['touchId'] = event.touch_id
        elif event.source == 'screen_touch':
            data.update(x=event.x, y=event.y)
        elif event.source == 'roller':
            data['delta'] = event.delta
        else:
            return None
        return data

    def voice_reserve(self, session_id):
        with self.lock:
            if self.poisoned or self.current is not None:
                raise ActionFailed('Hardware owner busy')
            self.current = session_id
            self.cancel_signal.clear()
            self.last_voice_expression = None

    def voice_open(self):
        self.check_cancel()
        with self.lock:
            if self.poisoned or self.current is None:
                raise ActionFailed('语音设备资源未就绪，不能开启麦克风')
            if self.jobs.get(self.current) is not None or self.voice_motion_job is not None:
                raise ActionFailed('声音或动作尚未释放，不能开启麦克风')
            if self.microphone is not None:
                raise ActionFailed('Microphone already owned')
            try:
                # SDK decodes device Opus to 16k mono S16LE. Keep its bounded
                # default queue explicit; never feed raw Opus to the ASR relay.
                self.microphone = self.robot.microphone.open_pcm(queue_size=32)
            except Exception as exc:
                self.submission_failure(exc, 'Microphone open not confirmed')
            fmt = self.microphone.format
            if (fmt.sample_rate_hz, fmt.channels, fmt.sample_width_bytes, fmt.encoding) != (16000, 1, 2, 'pcm_s16le'):
                self.voice_close()
                raise ActionFailed('Unexpected microphone format')
            self.microphone_counters = (0, 0)
        self.check_cancel()

    def voice_read(self):
        self.check_cancel()
        microphone = self.microphone
        if not microphone:
            raise ActionCancelled('Microphone closed')
        if microphone.closed:
            raise ActionFailed('机器人麦克风音频流已结束，请检查连接后重新开启监听')
        try:
            packet = microphone.read(timeout=0.2)
        except TimeoutError:
            return None
        self.check_cancel()
        counters = (microphone.dropped_frames, microphone.decode_failures)
        changed = counters != self.microphone_counters
        self.microphone_counters = counters
        if len(packet.data) % 2 or len(packet.data) > 32768 or changed:
            raise MicrophoneDiscontinuity('麦克风音频不连续，本句已丢弃，正在重新准备倾听')
        return packet.data

    def voice_close(self):
        with self.lock:
            microphone = self.microphone
            if microphone:
                try:
                    microphone.close()
                    if not microphone.closed:
                        raise OutcomeUnknown('Microphone close did not finish')
                    self.microphone = None
                except Exception as exc:
                    self.poisoned = True
                    raise OutcomeUnknown('Microphone close not confirmed') from exc

    def voice_expression(self, preset, variant=0):
        with self.lock:
            if self.poisoned or self.current is None:
                raise ActionFailed('Voice owner unavailable')
            key = (preset, variant)
            if getattr(self, 'last_voice_expression', None) == key:
                return
            if not self.robot.supports('expression.runtime.v3'):
                raise ActionFailed('Expression capability unavailable')
            try:
                base, neutral = voice_face(preset, variant)
                if self.last_voice_expression is None:
                    self.robot.expression_runtime.start(base, **neutral)
                else:
                    self.robot.expression_runtime.update(preset=base, **neutral)
            except Exception as exc:
                self.submission_failure(exc, 'Expression update not confirmed', validation=True)
            self.last_voice_expression = key

    def voice_motion_step(self, pan_offset, tilt_offset, expires_at, duration_ms=900):
        """A separate bounded accompaniment Job, sharing the voice cancellation owner."""
        with self.lock:
            self.check_cancel()
            if self.poisoned or not self.current:
                raise OutcomeUnknown('Voice motion owner unavailable')
            if self.microphone or self.motion_center is None or not any(self.robot.supports(name) for name in ('motion', 'motion.move_to')):
                return False
            if remaining(expires_at) < 3:
                return False
            if self.voice_motion_job is not None:
                raise OutcomeUnknown('Previous accompaniment job not released')
            pan, tilt = self.motion_center
            try:
                job = self.robot.motion.move_to(pan_deg=max(15, min(165, pan + pan_offset)),
                                                tilt_deg=max(15, min(165, tilt + tilt_offset)),
                                                duration_ms=max(650, min(1400, int(duration_ms))),
                                                profile='ease_in_out')
            except Exception as exc:
                self.submission_failure(exc, 'Voice motion submission not confirmed', validation=True)
            self.voice_motion_job = job
        try:
            if self.cancel_signal.is_set():
                job.cancel()
            try:
                job.wait(2.5)
            except Exception as exc:
                state = getattr(job.state, 'value', job.state)
                if state == 'cancelled':
                    raise ActionCancelled('Accompaniment cancelled') from exc
                if state == 'failed':
                    raise ActionFailed('Accompaniment failed; use expressions') from exc
                self.poisoned = True
                raise OutcomeUnknown('Accompaniment completion unknown') from exc
            self.check_cancel()
            state = getattr(job.state, 'value', job.state)
            if state == 'cancelled':
                raise ActionCancelled('Accompaniment cancelled')
            if state == 'failed':
                raise ActionFailed('Accompaniment failed; use expressions')
            if state != 'completed':
                self.poisoned = True
                raise OutcomeUnknown('Accompaniment job has no completed result')
            return True
        finally:
            with self.lock:
                if getattr(job.state, 'value', job.state) in {'completed', 'cancelled', 'failed'}:
                    self.voice_motion_job = None

    def voice_play(self, content, expires_at, yield_event=None):
        self.check_cancel()
        command = {'commandId': self.current, 'expiresAt': expires_at, 'type': 'audio.play'}
        try:
            pcm = playback_pcm(content)
            with self.lock:
                self.check_cancel()
                if self.poisoned:
                    raise OutcomeUnknown('Voice resource state is uncertain')
                if not command['commandId'] or self.current != command['commandId']:
                    raise ActionCancelled('Voice owner changed')
                # Enforce half duplex at the SDK boundary for both HTTP and
                # gateway output, even if a caller skips the worker checks.
                if self.microphone is not None:
                    raise ActionFailed('声音播放前必须关闭并释放麦克风')
                if self.jobs.get(command['commandId']) is not None:
                    raise ActionFailed('上一段声音尚未释放，不能重复提交播放')
                try:
                    job = self.robot.audio.play_pcm(pcm, sample_rate_hz=24000, channels=1, sample_width_bytes=2)
                except Exception as exc:
                    self.submission_failure(exc, 'Voice playback submission unknown')
                self.jobs[command['commandId']] = job
            try:
                if yield_event is not None:
                    # Only an optional waiting cue may yield without cancelling
                    # the conversation owner. AudioPlayback.cancel confirms the
                    # SDK audio-stop command and releases its sender.
                    deadline = time.monotonic() + min(15, max(0.01, remaining(expires_at)))
                    while getattr(job.state, 'value', job.state) not in {'completed', 'cancelled', 'failed'}:
                        self.check_cancel()
                        if yield_event.is_set():
                            try:
                                job.cancel()
                                try:
                                    job.wait(1.0)
                                except Exception:
                                    if getattr(job.state, 'value', job.state) not in {'cancelled', 'completed', 'failed'}:
                                        raise
                            except Exception as exc:
                                self.poisoned = True
                                raise OutcomeUnknown('Waiting cue stop not confirmed') from exc
                            state = getattr(job.state, 'value', job.state)
                            if state == 'failed':
                                self.confirm_failed_audio_stop(command)
                                raise ActionFailed('Waiting cue failed; audio stop confirmed')
                            return {'sdkState': state, 'yielded': True}, None
                        if time.monotonic() >= deadline:
                            self.poisoned = True
                            raise OutcomeUnknown('Waiting cue completion not confirmed')
                        time.sleep(0.025)
                return self.wait_job(command, job)
            except ActionCancelled:
                if getattr(job.state, 'value', job.state) not in {'completed', 'cancelled', 'failed'}:
                    job.cancel()
                    with __import__('contextlib').suppress(Exception):
                        job.wait(1.0)
                if getattr(job.state, 'value', job.state) not in {'completed', 'cancelled', 'failed'}:
                    self.poisoned = True
                    raise OutcomeUnknown('Voice playback cancellation unknown')
                raise
        finally:
            with self.lock:
                job = self.jobs.get(command['commandId'])
                if job and getattr(job.state, 'value', job.state) in {'completed', 'cancelled', 'failed'}:
                    self.jobs.pop(command['commandId'], None)

    def voice_release(self, session_id):
        with self.lock:
            if self.current == session_id and not self.microphone and not self.jobs.get(session_id) and self.voice_motion_job is None and not self.poisoned:
                self.current = None
            return self.current != session_id and not self.poisoned

    def dropped_inputs(self):
        return self.robot.inputs.dropped_events


class SimulatedAdapter:
    """No SDK import/connection. Produced JPEG visibly says SIMULATED."""
    poisoned = False

    def recover_resources(self, command_type):
        # Simulation has no device leases; a new process cannot own old jobs.
        return True

    def snapshot(self):
        return {'observedAt': utc(), 'sdkChannelState': 'ready', 'reportedModel': 'SIMULATED', 'reportedFirmware': None,
                'reportedResourceVersion': None, 'capabilities': [{'name': name, 'state': 'advertised', 'verifiedAt': None} for name in ['behavior.play', 'motion.play', 'expression.set', 'camera.capture', 'microphone.record', 'audio.play', 'presentation.set']], 'resourceOwners': []}

    def execute(self, command, store, asset_store):
        kind = command['type']
        artifact = None
        if kind == 'camera.capture':
            image = Image.new('RGB', (640, 360), '#16304f')
            ImageDraw.Draw(image).text((25, 40), 'SIMULATED - NOT A ROBOT CAMERA', fill='white')
            output = io.BytesIO()
            image.save(output, format='JPEG')
            artifact = store.artifact(command['commandId'], output.getvalue(), 'image/jpeg')
        elif kind == 'microphone.record':
            content = wav_bytes(b'\0\0' * 16000 * command['payload']['durationSeconds'], 16000)
            artifact = store.artifact(command['commandId'], content, 'audio/wav')
        elif kind == 'audio.play':
            metadata, content = asset_store.content(command['payload']['assetId'])
            if metadata['mimeType'] != 'audio/wav':
                raise ActionFailed('Unsupported simulated playback asset')
            playback_pcm(content)
        return {'sdkJobId': None, 'sdkState': 'simulated'}, artifact

    def cancel(self, command_id):
        return 'not_supported'

    def input(self):
        return None

    def dropped_inputs(self):
        return 0
