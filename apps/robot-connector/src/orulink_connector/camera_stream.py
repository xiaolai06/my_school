"""Bounded host video, latest-frame preview and opt-in MP4 persistence."""
from __future__ import annotations
import base64
import io
import json
import time
import zlib
from collections import deque
from functools import lru_cache
from PIL import Image
from .protocol import utc


class FrameRateWindow:
    """Received WREC cadence, using SDK microsecond timestamps, not web FPS."""
    def __init__(self):
        self.timestamps = deque(maxlen=49)

    def add(self, timestamp):
        if self.timestamps and timestamp <= self.timestamps[-1]:
            self.timestamps.clear()
        self.timestamps.append(timestamp)
        while len(self.timestamps) > 2 and timestamp - self.timestamps[0] > 2_000_000:
            self.timestamps.popleft()
        elapsed = timestamp - self.timestamps[0]
        return round((len(self.timestamps) - 1) * 1_000_000 / elapsed, 1) if elapsed > 0 else None


@lru_cache(maxsize=1)
def video_encoder_available():
    try:
        import av
        return 'libx264' in av.codecs_available
    except Exception:
        return False


def run_camera(adapter, command, store):
    from watcherobot.recordings import WREC_HEADER, WREC_MAGIC, WREC_VERSION, WREC_JPEG, iter_wrec_records, mux_wrec_to_mp4
    from watcherobot.protocol import FLAG_LAST
    from .adapters import ActionCancelled, ActionFailed, OutcomeUnknown
    options = command['payload']
    if options['record'] and options['durationSeconds'] > 60:
        raise ActionFailed('Recording is limited to 60 seconds')
    if options['record'] and not video_encoder_available():
        raise ActionFailed('MP4 encoder unavailable; install the video extra and restart the application')
    stem = store.root / ('camera_' + command['commandId'])
    latest, temporary = stem.with_suffix('.json'), stem.with_suffix('.tmp')
    raw, output, finish = stem.with_suffix('.wrec'), stem.with_suffix('.mp4'), stem.with_suffix('.finish')
    capture = None
    sink = None
    terminal = False
    try:
        adapter.check_cancel()
        if options['record']:
            import av  # Explicit capability check before hardware starts.
            sink = raw.open('xb')
        capture = adapter.robot.recordings.start_host('video', width=640, height=480,
            fps=options['fps'], quality=70, duration=options['durationSeconds'], screen_preview=False)
        with adapter.lock:
            adapter.camera_recording = capture
        deadline = time.monotonic() + options['durationSeconds']
        heartbeat = time.monotonic()
        last_frame = heartbeat
        last_preview = 0.0
        rate = FrameRateWindow()
        target_fps = getattr(capture.info, 'target_fps', None) or getattr(capture.info, 'fps', None)
        stopping = None
        pending = bytearray()
        total, pictures, expected = 0, 0, None
        while True:
            now = time.monotonic()
            if stopping is None and (adapter.cancel_signal.is_set() or finish.exists() or now >= deadline):
                capture.stop()
                stopping = time.monotonic()
            if stopping is not None and now - stopping > 10:
                raise OutcomeUnknown('Camera stop marker not received')
            if stopping is None and now - heartbeat >= 2:
                adapter.robot.recordings.heartbeat(capture.id)
                heartbeat = time.monotonic()
            try:
                frame = capture.read(timeout=0.2)
            except TimeoutError:
                if now - last_frame > 8 and stopping is None:
                    raise OutcomeUnknown('Camera stopped producing video')
                continue
            last_frame = time.monotonic()
            total += len(frame.payload)
            if sink and total > 64 * 1024 * 1024:
                raise ActionFailed('Camera session exceeded 64 MiB limit')
            if sink:
                sink.write(frame.payload)
            pending.extend(frame.payload)
            if len(pending) > 2 * 1024 * 1024:
                raise ActionFailed('Camera frame exceeded project limit')
            while len(pending) >= WREC_HEADER.size:
                magic, version, kind, flags, sequence, timestamp, length, checksum = WREC_HEADER.unpack_from(pending)
                if magic != WREC_MAGIC or version != WREC_VERSION or kind != WREC_JPEG or length > 1024 * 1024:
                    raise ActionFailed('Invalid camera stream record')
                end = WREC_HEADER.size + length
                if len(pending) < end:
                    break
                jpeg = bytes(pending[WREC_HEADER.size:end])
                del pending[:end]
                if zlib.crc32(jpeg) & 0xffffffff != checksum or (expected is not None and sequence != expected):
                    raise ActionFailed('Camera stream checksum or sequence mismatch')
                expected = (sequence + 1) & 0xffffffff
                pictures += 1
                received_fps = rate.add(timestamp)
                # Record every original frame, but encode at most five previews/sec.
                # Latest-frame display must not slow down draining the SDK stream.
                if time.monotonic() - last_preview < 0.2:
                    continue
                last_preview = time.monotonic()
                with Image.open(io.BytesIO(jpeg)) as image:
                    if image.format != 'JPEG' or image.width > 640 or image.height > 640:
                        raise ActionFailed('Unexpected camera dimensions')
                    image = image.convert('RGB')
                    preview = io.BytesIO()
                    for quality in (65, 45, 25, 15):
                        preview.seek(0)
                        preview.truncate()
                        image.save(preview, format='JPEG', quality=quality)
                        if preview.tell() <= 40000:
                            break
                    if preview.tell() > 40000:
                        image.thumbnail((480, 360))
                        preview.seek(0)
                        preview.truncate()
                        image.save(preview, format='JPEG', quality=20)
                    if preview.tell() > 40000:
                        raise ActionFailed('Camera preview exceeds transport limit')
                    value = {'commandId':command['commandId'], 'observedAt':utc(), 'sequence':sequence,
                        'width':image.width, 'height':image.height, 'recording':options['record'],
                        'jpeg':base64.b64encode(preview.getvalue()).decode('ascii')}
                    if isinstance(target_fps, (int, float)) and 1 <= target_fps <= 24:
                        value['targetFps'] = target_fps
                    if received_fps is not None:
                        value['receivedFps'] = received_fps
                temporary.write_text(json.dumps(value), encoding='utf-8')
                temporary.replace(latest)
            if frame.flags & FLAG_LAST:
                terminal = True
                break
        if pending or not pictures:
            raise ActionFailed('Camera returned incomplete or empty video')
        capture.close()
        with adapter.lock:
            adapter.camera_recording = None
        adapter.check_cancel()
        if sink:
            sink.close()
            sink = None
            mux_wrec_to_mp4(iter_wrec_records([raw]), output, width=capture.info.width or 640,
                height=capture.info.height or 480, fps=options['fps'], with_audio=False)
            adapter.check_cancel()
            if output.stat().st_size > 8388608:
                raise ActionFailed('MP4 exceeds the 8 MiB media quota; use a shorter recording')
            return {'sdkJobId':None,'sdkState':'recorded'}, store.artifact(command['commandId'], output.read_bytes(), 'video/mp4')
        return {'sdkJobId':None,'sdkState':'preview_finished'}, None
    finally:
        try:
            if capture:
                if not terminal:
                    try:
                        capture.stop()
                    finally:
                        adapter.poisoned = True
                capture.close()
        finally:
            with adapter.lock:
                adapter.camera_recording = None
            if sink:
                sink.close()
            for path in (latest, temporary, raw, output, finish, output.with_name(output.name + '.part')):
                path.unlink(missing_ok=True)

