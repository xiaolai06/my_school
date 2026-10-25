"""Offline scheduling and installed SDK validation; never opens a robot."""
import asyncio
import threading
import unittest
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import patch

from orulink_connector.adapters import SDKAdapter, ActionFailed, OutcomeUnknown, wav_bytes
from orulink_connector.voice_faces import voice_face
from orulink_connector.voice_feedback import accompany
from orulink_connector.voice_policy import cue_due, WAITING_CUE_MAX_BYTES
from orulink_connector.voice_worker import VoiceWorker
from orulink_connector.protocol import future


class VoicePolicyTests(unittest.TestCase):
    def test_phase_delays_and_finish_cooldown(self):
        for phase, delay in [('transcribing', .75), ('thinking', 1.5), ('synthesizing', 2)]:
            self.assertFalse(cue_due(phase, 100, 100 + delay - .01, 0, None, 0))
            self.assertTrue(cue_due(phase, 100, 100 + delay, 0, None, 0))
        self.assertFalse(cue_due('thinking', 100, 105, 1, 104, 100))
        self.assertFalse(cue_due('thinking', 100, 114, 1, 104, 100))
        self.assertFalse(cue_due('thinking', 100, 120, 2, 104, 100))
        self.assertFalse(cue_due('speaking', 100, 120, 0, None, 0))

    def test_all_faces_validate_with_installed_sdk(self):
        # Import the actual SDK in a child: the connector suite guarantees that
        # importing its simulator never imports/provisions the SDK in-process.
        script = '''
from watcherobot.robot import ExpressionRuntimeDomain
from orulink_connector.voice_faces import voice_face
for phase in ['standby','listening','transcribing','thinking','synthesizing','speaking']:
    for variant in range(6):
        base, face = voice_face(phase, variant)
        assert ExpressionRuntimeDomain._build_payload(preset=base, **face)['preset'] == base
from watcherobot.audio import PCMAudio, MAX_AUDIO_BYTES
pcm = bytes(24000 * 2 * 4)
assert len(pcm) < MAX_AUDIO_BYTES
PCMAudio(pcm)
'''
        result = subprocess.run([sys.executable, '-c', script], capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        for phase in ['standby', 'listening', 'transcribing', 'thinking', 'synthesizing', 'speaking']:
            for variant in range(6):
                base, face = voice_face(phase, variant)
                self.assertIn(base, {'standby','thinking','speaking'})
        speaking = [voice_face('speaking', variant)[1] for variant in range(6)]
        self.assertGreaterEqual(len({face['style'] for face in speaking}), 4)
        self.assertEqual(len({str(face) for face in speaking}), 6)
        self.assertEqual(len({str(voice_face(phase)[1]) for phase in ['transcribing', 'thinking', 'synthesizing']}), 3)

    def test_four_second_cue_is_below_sdk_pcm_limit(self):
        pcm = b'\0\0' * 24000 * 4
        self.assertEqual(len(wav_bytes(pcm, 24000)), WAITING_CUE_MAX_BYTES)
        self.assertLess(len(pcm), 4194304)

    def test_every_voice_face_keeps_eyelid_masks_outside_the_eyes(self):
        # SDK logical coordinates: upper masks cover above y, lower masks
        # cover below y. Their zero rotation neutral positions are -80/+80;
        # using zero for both leaves no visible eye between the masks.
        for phase in ['standby', 'listening', 'transcribing', 'thinking', 'synthesizing', 'speaking']:
            for variant in range(6):
                with self.subTest(phase=phase, variant=variant):
                    _, face = voice_face(phase, variant)
                    for eye in ['left', 'right']:
                        self.assertEqual(face[eye + '_upper_lid_y'], -80)
                        self.assertEqual(face[eye + '_lower_lid_y'], 80)
                        self.assertEqual(face[eye + '_upper_lid_rotation_deg'], 0)
                        self.assertEqual(face[eye + '_lower_lid_rotation_deg'], 0)

    def test_adapter_uses_runtime_updates_without_whole_behaviors(self):
        calls = []
        robot = SimpleNamespace(supports=lambda name: name == 'expression.runtime.v3',
            expression_runtime=SimpleNamespace(start=lambda preset, **face: calls.append(('start', preset, face)),
                                               update=lambda **face: calls.append(('update', face))))
        adapter = SDKAdapter(robot)
        adapter.voice_reserve('session_test')
        adapter.voice_expression('transcribing', 1)
        adapter.voice_expression('speaking', 4)
        adapter.voice_expression('speaking', 4)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][0], 'start')
        self.assertEqual(calls[1][1]['preset'], 'speaking')
        # Both initial takeover and later updates explicitly clear lid masks,
        # including any coordinates retained from a previous manual scene.
        for face in [calls[0][2], calls[1][1]]:
            for eye in ['left', 'right']:
                self.assertEqual(face[eye + '_upper_lid_y'], -80)
                self.assertEqual(face[eye + '_lower_lid_y'], 80)

    def test_waiting_cue_preemption_confirms_cancel_and_releases_audio(self):
        class Job:
            state = 'running'
            def cancel(self):
                self.state = 'cancelled'
            def wait(self, timeout):
                return self
        job = Job()
        robot = SimpleNamespace(audio=SimpleNamespace(play_pcm=lambda pcm, **fmt: job))
        adapter = SDKAdapter(robot);adapter.voice_reserve('session_test')
        signal = threading.Event();signal.set()
        result, _ = adapter.voice_play(wav_bytes(b'\0\0' * 2400, 24000), future(30), signal)
        self.assertTrue(result['yielded']);self.assertEqual(job.state, 'cancelled')
        self.assertEqual(adapter.jobs, {});self.assertFalse(adapter.poisoned)

    def test_unconfirmed_cue_stop_blocks_owner_release(self):
        class Job:
            state = 'running'
            def cancel(self):
                raise OSError('stop acknowledgement lost')
        job = Job()
        adapter = SDKAdapter(SimpleNamespace(audio=SimpleNamespace(play_pcm=lambda pcm, **fmt: job)))
        adapter.voice_reserve('session_test');signal = threading.Event();signal.set()
        with self.assertRaises(OutcomeUnknown):
            adapter.voice_play(wav_bytes(b'\0\0' * 2400, 24000), future(30), signal)
        self.assertTrue(adapter.poisoned)
        self.assertFalse(adapter.voice_release('session_test'))

    def test_half_duplex_rejects_playback_with_microphone_open(self):
        adapter = SDKAdapter(SimpleNamespace())
        adapter.voice_reserve('session_test');adapter.microphone = object()
        with self.assertRaises(ActionFailed):
            adapter.voice_play(wav_bytes(b'\0\0' * 2400, 24000), future(30))
        self.assertEqual(adapter.jobs, {})

    def test_capture_rejects_unreleased_motion(self):
        adapter = SDKAdapter(SimpleNamespace())
        adapter.voice_reserve('session_test');adapter.voice_motion_job = object()
        with self.assertRaises(ActionFailed):
            adapter.voice_open()


class VoiceSchedulingTests(unittest.IsolatedAsyncioTestCase):
    def worker(self):
        worker = VoiceWorker.__new__(VoiceWorker)
        worker.phase = 'thinking';worker.microphone_open = False;worker.cue_playing = False
        worker.reply = {'generation': 1, 'phase': 'thinking', 'output': None}
        worker.check = lambda current: None
        worker.adapter = SimpleNamespace(voice_play=lambda: None)
        worker.log_failure = lambda exc: None
        return worker

    async def test_ready_answer_skips_cue(self):
        worker = self.worker()
        worker.reply['output'] = {'utteranceId': 'utterance_test'}
        async def load(*args):
            return 'cue_asset', b'fake'
        worker.load_waiting_feedback = load
        async def hardware(*args, **kwargs):
            self.fail('must not play a cue before a ready answer')
        worker.hardware = hardware
        self.assertIsNone(await worker.waiting_feedback({'generation': 1}, 'utterance_test', set()))

    async def test_changed_stage_skips_downloaded_cue(self):
        worker = self.worker()
        async def load(*args):
            worker.reply['phase'] = 'synthesizing'
            await asyncio.sleep(.06)
            return 'cue_asset', b'fake'
        worker.load_waiting_feedback = load
        self.assertIsNone(await worker.waiting_feedback({'generation': 1}, 'utterance_test', set()))
        self.assertEqual(worker.phase, 'synthesizing')

    async def test_formal_answer_yields_cue_and_clears_speaking_override(self):
        worker = self.worker()
        async def load(*args):
            return 'cue_asset', b'fake'
        worker.load_waiting_feedback = load
        async def hardware(function, audio, expires, signal, **kwargs):
            self.assertTrue(worker.cue_playing)
            worker.reply['output'] = {'utteranceId': 'utterance_test'}
            while not signal.is_set():
                await asyncio.sleep(.01)
        worker.hardware = hardware
        result = await asyncio.wait_for(worker.waiting_feedback({'generation': 1, 'expiresAt': future(30)}, 'utterance_test', set()), 1)
        self.assertEqual(result, 'cue_asset');self.assertFalse(worker.cue_playing)

    async def test_confirmed_expression_rejection_retries_but_unknown_propagates(self):
        worker = self.worker();worker.expression_enabled = True
        worker.expression_retry_at = 0;worker.expression_failures = 0
        worker.feedback = None;worker.adapter.voice_expression = lambda: None
        attempts = 0
        async def hardware(*args, **kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise ActionFailed('rejected')
        worker.hardware = hardware
        self.assertFalse(await worker.expression('speaking', 1))
        self.assertTrue(worker.expression_enabled)
        self.assertFalse(await worker.expression('speaking', 1));self.assertEqual(attempts, 1)
        worker.expression_retry_at = 0
        self.assertTrue(await worker.expression('speaking', 1));self.assertEqual(worker.expression_failures, 0)
        async def unknown(*args, **kwargs):
            raise OutcomeUnknown('unconfirmed')
        worker.hardware = unknown
        with self.assertRaises(OutcomeUnknown):
            await worker.expression('speaking', 2)

    async def test_cue_waits_for_download_and_answer_reuses_it(self):
        worker = self.worker()
        downloading, downloaded = asyncio.Event(), asyncio.Event()
        calls = []
        output = {'utteranceId': 'utterance_test', 'assetId': 'answer_asset'}
        current = {'generation': 1, 'expiresAt': future(30)}
        async def prefetch(*args):
            calls.append('download');downloading.set()
            await downloaded.wait()
            return {0: ('answer_asset', b'prepared')}
        worker.prefetch_reply = prefetch
        async def load(*args):
            return 'cue_asset', b'fake'
        worker.load_waiting_feedback = load
        async def hardware(function, audio, expires, signal, **kwargs):
            worker.reply['output'] = output
            await downloading.wait()
            self.assertFalse(signal.is_set(), 'cue must continue during transfer')
            downloaded.set()
            while not signal.is_set():
                await asyncio.sleep(.01)
        worker.hardware = hardware
        await asyncio.wait_for(worker.waiting_feedback(current, 'utterance_test', set()), 1)
        self.assertEqual(await worker.prepare_reply(current, output), {0: ('answer_asset', b'prepared')})
        self.assertEqual(calls, ['download'])
        await worker.clear_reply_preparation()

    async def test_natural_cue_end_does_not_cancel_formal_download(self):
        worker = self.worker();started, release = asyncio.Event(), asyncio.Event()
        async def prefetch(*args):
            started.set();await release.wait();return {0: ('asset', b'audio')}
        worker.prefetch_reply = prefetch
        current, output = {'generation': 1}, {'assetId': 'asset'}
        watcher = asyncio.create_task(worker.prepare_reply(current, output))
        await started.wait();watcher.cancel()
        await asyncio.gather(watcher, return_exceptions=True)
        self.assertFalse(worker.reply_preparation[1].cancelled())
        release.set()
        self.assertEqual(await worker.prepare_reply(current, output), {0: ('asset', b'audio')})
        await worker.clear_reply_preparation()

    async def test_expression_continues_while_motion_waits(self):
        stop = asyncio.Event();moving = asyncio.Event();release = asyncio.Event()
        faces_during_motion = []
        voice = SimpleNamespace(phase='speaking', cue_playing=False, microphone_open=False,
            adapter=SimpleNamespace(poisoned=False, voice_motion_step=lambda: None), motion=object(),
            check=lambda current: None)
        async def expression(preset, variant):
            if moving.is_set():
                faces_during_motion.append((preset, variant))
                if len(faces_during_motion) >= 2:
                    stop.set();release.set()
            return True
        async def hardware(*args, **kwargs):
            moving.set()
            await release.wait()
            return True
        voice.expression = expression;voice.hardware = hardware
        clock = [0.0]
        def monotonic():
            clock[0] += .6
            return clock[0]
        settings = {'interaction': 'natural', 'expressionStyle': 'varied', 'motionAmplitude': 'normal'}
        with patch('orulink_connector.voice_feedback.time', SimpleNamespace(monotonic=monotonic)):
            await asyncio.wait_for(accompany(voice, {'settings': settings, 'expiresAt': future(60)}, stop), 3)
        self.assertGreaterEqual(len(faces_during_motion), 2);self.assertFalse(voice.adapter.poisoned)


if __name__ == '__main__':
    unittest.main()
