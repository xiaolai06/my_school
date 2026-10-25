"""Bounded live PCM relay. No idle audio uploads and no complete-WAV batching."""
from __future__ import annotations
import asyncio
import time
from .adapters import ActionFailed

# Server ASR startup: 10s total; relay: 12s; worker: 14s. Keep the
# initial recording bounded independently from the steady-state 2s backlog.
START_RELAY_TIMEOUT_SECONDS = 12
START_WORKER_TIMEOUT_SECONDS = 14
STARTUP_BUFFER_SECONDS = 14
STARTUP_DRAIN_SECONDS = 6
LIVE_BACKLOG_SECONDS = 2
PCM_BYTES_PER_SECOND = 32000


class LiveVoiceUpload:
    def __init__(self, worker, current, utterance_id):
        self.worker, self.current, self.utterance_id = worker, current, utterance_id
        worker.utterance_id, worker.played_sequence = utterance_id, -1
        self.path = '/internal/voice/worker/streams/' + utterance_id
        self.headers = {'X-Voice-Session': current['sessionId'], 'X-Voice-Generation': str(current['generation'])}
        # Bound bytes as well as frames: SDK packets can be shorter than 60ms.
        self.queue = asyncio.Queue(maxsize=2000)
        self.queued_bytes = 0
        self.ready_at = None
        self.started_at = time.monotonic()
        self.sequence = 0
        self.bytes = 0
        self.ended = False
        self.closed = False
        self.cancel_confirmed = False
        self.task = asyncio.create_task(self.send())

    def check(self):
        self.worker.check(self.current)
        if self.task.done():
            self.task.result()
            if not self.ended:
                raise ActionFailed('实时声音传输提前结束，请重新说这一句')

    def put(self, pcm):
        self.check()
        if not pcm or len(pcm) % 2:
            raise ActionFailed('麦克风 PCM 数据不完整，本句已丢弃')
        now = time.monotonic()
        catching_up = self.ready_at is None or now < self.ready_at + STARTUP_DRAIN_SECONDS
        limit = STARTUP_BUFFER_SECONDS if catching_up else LIVE_BACKLOG_SECONDS
        if self.queued_bytes + len(pcm) > PCM_BYTES_PER_SECOND * limit:
            raise ActionFailed('实时声音传输积压，本句已丢弃，请检查连接后重新说')
        self.bytes += len(pcm)
        for offset in range(0, len(pcm), 1920):
            try:
                chunk = pcm[offset:offset + 1920]
                self.queue.put_nowait((now, chunk, catching_up))
                self.queued_bytes += len(chunk)
            except asyncio.QueueFull as exc:
                raise ActionFailed('实时声音传输积压，本句已丢弃，请检查连接后重新说') from exc

    async def send(self):
        await self.worker.request(self.path + '/start', headers=self.headers, json={
            'generation': self.current['generation'], 'wakeSequence': self.worker.wake_sequence},
            timeout=START_WORKER_TIMEOUT_SECONDS)
        self.ready_at = time.monotonic()
        print('VOICE_UPLOAD ready: startupMs=' + str(round((self.ready_at - self.started_at) * 1000)) +
              ', bufferedMs=' + str(round(self.queued_bytes / 32)), flush=True)
        while True:
            item = await self.queue.get()
            if item is None:
                return
            captured, pcm, catching_up = item
            self.queued_bytes -= len(pcm)
            self.worker.check(self.current)
            # Preparation time is not a live transport stall. After readiness,
            # catch up in at most 6s, then enforce the normal 2s frame budget.
            budget = STARTUP_DRAIN_SECONDS if catching_up else LIVE_BACKLOG_SECONDS
            if time.monotonic() - max(captured, self.ready_at) > budget:
                raise ActionFailed('实时声音启动缓冲未及时发送，本句已丢弃' if catching_up else
                                   '实时声音传输延迟超过两秒，本句已丢弃')
            await self.worker.request(self.path + '/chunks', content=pcm, headers={
                **self.headers, 'Content-Type': 'application/octet-stream', 'X-Voice-Sequence': str(self.sequence)})
            self.sequence += 1

    async def finish(self, silence_ms):
        self.check()
        await self.queue.put(None)
        await self.task
        self.worker.check(self.current)
        await self.worker.request(self.path + '/end', headers=self.headers, json={
            'generation': self.current['generation'], 'chunks': self.sequence,
            'silenceMs': min(2000, silence_ms), 'heardSpeech': True})
        self.ended = True

    async def close(self):
        if self.closed:
            return self.cancel_confirmed
        self.closed = True
        if not self.task.done():
            self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)
        if self.ended or not self.worker.alive(self.current):
            # A revoked generation cannot accept a successor utterance. Its
            # session cleanup belongs to the server's stop/expiry path.
            self.cancel_confirmed = True
            return True
        for attempt in range(3):
            try:
                result = await asyncio.wait_for(self.worker.request(self.path + '/cancel', headers=self.headers,
                                                                  json={'generation': self.current['generation']}), 2)
                if not isinstance(result, dict) or result.get('accepted') is not True:
                    raise ValueError('Cancellation not acknowledged')
                self.cancel_confirmed = True
                return True
            except Exception as exc:
                if not self.worker.alive(self.current):
                    return False
                if attempt == 2:
                    self.worker.log_failure(exc)
                    print('VOICE_UPLOAD cancel_unconfirmed: successor utterance blocked', flush=True)
                    return False
                await asyncio.sleep(0.1 * (attempt + 1))
        return False
