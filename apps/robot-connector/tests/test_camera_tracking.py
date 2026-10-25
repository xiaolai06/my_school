"""No hardware: SDK frame cadence and tracking failure boundaries."""
import tempfile
import io
import json
from contextlib import redirect_stdout
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from orulink_connector.adapters import SDKAdapter, ActionFailed, ActionCancelled, OutcomeUnknown, FaceTrackingStartRejected, VisionConfigurationError, face_tracking_diagnostic
from orulink_connector.camera_stream import FrameRateWindow
from orulink_connector.protocol import future


class CameraRateTests(unittest.TestCase):
    def test_device_microseconds_not_web_refresh(self):
        rate = FrameRateWindow()
        self.assertIsNone(rate.add(1_000_000))
        for i in range(1, 31):
            self.assertEqual(rate.add(1_000_000 + i * 100_000), 10)
        self.assertLessEqual(len(rate.timestamps), 21)
        self.assertIsNone(rate.add(0))  # A new clock must not invent a rate.
        self.assertEqual(rate.add(200_000), 5)

    def test_sdk_maximum_24_frame_cadence(self):
        rate = FrameRateWindow()
        for i in range(49):
            actual = rate.add(round(i * 1_000_000 / 24))
        self.assertEqual(actual, 24)


class TrackingTests(unittest.TestCase):
    def test_diagnostic_retains_native_vision_facts_without_private_text(self):
        vision = SimpleNamespace(backend='ptl', health='degraded', status_code=42, initialized=False, connected=True, streaming=False,
            inferencing=False, capabilities=SimpleNamespace(inference=True, preview=True),
            model=SimpleNamespace(model_id=1, contains_face_class=True, verified=False, name='private model name'))
        exc = ValueError('https://private.invalid/?token=private_secret')
        exc.message_type = 'ctrl.face_tracking.preview.start'
        exc.reason = 'executor_failed'
        out = io.StringIO()
        with redirect_stdout(out):
            face_tracking_diagnostic('preview_start_rejected', 'face_test', vision=vision, exc=exc)
        value = json.loads(out.getvalue().split(' ', 1)[1])
        self.assertEqual(value['sdkCommand'], 'ctrl.face_tracking.preview.start')
        self.assertEqual(value['vision']['statusCode'], 42)
        self.assertIs(value['vision']['initialized'], False)
        self.assertIs(value['vision']['containsFaceClass'], True)
        self.assertNotIn('private', out.getvalue())

    def test_diagnostic_does_not_invent_missing_model_or_log_untrusted_reason(self):
        exc = ValueError('private details')
        exc.reason = 'https://private.invalid/?token=secret'
        out = io.StringIO()
        with redirect_stdout(out):
            face_tracking_diagnostic('vision_query_ready', 'face_test', vision=SimpleNamespace(health='ready', model=None), exc=exc)
        value = json.loads(out.getvalue().split(' ', 1)[1])
        self.assertIsNone(value['vision']['containsFaceClass'])
        self.assertIsNone(value['vision']['statusCode'])
        self.assertIsNone(value['reason'])
        self.assertNotIn('private', out.getvalue())

    def track(self, vision, start):
        robot = SimpleNamespace(supports=lambda name: name == 'vision.status.v1',
            vision=SimpleNamespace(status=vision), face_tracking=SimpleNamespace(open_preview=start))
        adapter = SDKAdapter(robot)
        command = {'commandId': 'face_test', 'payload': {'resolution': '640', 'durationSeconds': 30,
            'frameStride': 1, 'stopPolicy': 'hold', 'searchWhenLost': False}}
        with tempfile.TemporaryDirectory() as directory:
            return adapter.track_face(command, SimpleNamespace(root=Path(directory)))

    def test_optional_status_rejection_reaches_tracker_once(self):
        calls = []
        def rejected(**kwargs):
            raise ValueError('fixture rejection')
        def start(**kwargs):
            calls.append(kwargs)
            raise ActionCancelled('fixture stop before hardware')
        with patch('orulink_connector.adapters.is_sdk_rejection', lambda exc: isinstance(exc, ValueError)), \
             patch('orulink_connector.adapters.rejection_message', lambda exc: 'executor_failed'):
            with self.assertRaises(ActionCancelled):
                self.track(rejected, start)
        self.assertEqual(len(calls), 1)
        self.assertEqual((calls[0]['width'], calls[0]['height']), (640, 480))

    def test_connection_error_does_not_start_tracker(self):
        def disconnected(**kwargs):
            raise OSError('fixture connection lost')
        def start(**kwargs):
            self.fail('uncertain observation must not trigger tracking')
        with patch('orulink_connector.adapters.is_sdk_rejection', lambda exc: False):
            with self.assertRaisesRegex(ActionFailed, '视觉状态查询未完成'):
                self.track(disconnected, start)

    def test_model_without_face_class_stops_before_start(self):
        def start(**kwargs):
            self.fail('wrong model must block tracking')
        with self.assertRaisesRegex(VisionConfigurationError, '不包含人脸类别'):
            self.track(lambda **kwargs: SimpleNamespace(health='ready', model=SimpleNamespace(contains_face_class=False)), start)

    def test_preview_rejection_identifies_stage_and_does_not_retry(self):
        calls = []
        def start(**kwargs):
            calls.append(kwargs)
            raise ValueError('fixture rejection')
        with patch('orulink_connector.adapters.is_sdk_rejection', lambda exc: isinstance(exc, ValueError)), \
             patch('orulink_connector.adapters.rejection_message', lambda exc: 'executor_failed'):
            with self.assertRaisesRegex(FaceTrackingStartRejected, '人脸跟踪预览启动被设备拒绝') as captured:
                self.track(lambda **kwargs: SimpleNamespace(health='ready', model=None), start)
        self.assertEqual(len(calls), 1)
        self.assertEqual(captured.exception.code, 'FACE_TRACKING_START_REJECTED')
        self.assertIn('未自动重试', str(captured.exception))

    def test_unknown_vision_model_is_not_reported_as_missing(self):
        calls = []
        def rejected(**kwargs):
            raise ValueError('fixture rejection')
        def start(**kwargs):
            calls.append(kwargs)
            raise ValueError('fixture rejection')
        with patch('orulink_connector.adapters.is_sdk_rejection', lambda exc: isinstance(exc, ValueError)), \
             patch('orulink_connector.adapters.rejection_message', lambda exc: 'executor_failed'):
            with self.assertRaises(FaceTrackingStartRejected) as captured:
                self.track(rejected, start)
        self.assertEqual(len(calls), 1)
        self.assertIn('尚未核实', str(captured.exception))
        self.assertNotIn('不包含人脸类别', str(captured.exception))

    def test_motion_requires_completed_result(self):
        for state, error in [('failed', ActionFailed), ('cancelled', ActionCancelled), ('running', OutcomeUnknown)]:
            job = SimpleNamespace(state=state, wait=lambda timeout: None)
            adapter = SDKAdapter(SimpleNamespace(supports=lambda name: name == 'motion',
                motion=SimpleNamespace(move_to=lambda **kwargs: job)))
            adapter.voice_reserve('voice_test');adapter.motion_center = (90, 90)
            with self.assertRaises(error):
                adapter.voice_motion_step(18, 0, future(30))
            self.assertEqual(adapter.poisoned, state == 'running')
