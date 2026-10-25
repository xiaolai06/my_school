"""Local KWS/VAD only. No microphone, network, model downloads or SDK import."""
from __future__ import annotations

import hashlib
import importlib.util
import io
import re
import sys
from pathlib import Path
from .protocol import ROOT, loads


class VoiceModels:
    def __init__(self, root):
        self.root = Path(root) if root else ROOT / '.data/robot-voice/models'
        self.models = None
        self.ready = False
        self.kws = None
        self.vad = None
        self.stream = None
        self.pending = bytearray()
        self.message = '未配置本机唤醒模型目录'

    def load(self):
        if not self.root:
            return False
        try:
            if not (self.root / 'manifest.json').is_file():
                self.message = '本机唤醒模型尚未准备，请按启用说明准备模型'
                return False
            dependencies = ROOT / '.data/robot-voice/python'
            if dependencies.is_dir() and not dependencies.is_symlink():
                path = str(dependencies.resolve())
                if path not in sys.path:
                    sys.path.insert(0, path)
                importlib.invalidate_caches()
            for name in ('sherpa_onnx', 'numpy', 'pypinyin', 'sentencepiece'):
                if importlib.util.find_spec(name) is None:
                    self.message = '本机缺少语音推理依赖：' + name
                    return False
            path = self.root / 'manifest.json'
            if path.is_symlink() or path.stat().st_size > 16384:
                raise ValueError('Invalid manifest')
            manifest = loads(path.read_text(encoding='utf-8'))
            if manifest.get('version') != 1 or manifest.get('tokensType') not in {'ppinyin', 'fpinyin', 'cjkchar'} or not isinstance(manifest.get('license'), str) or not manifest['license'].strip():
                raise ValueError('Missing model token format or license record')
            files = {}
            for role in ('encoder', 'decoder', 'joiner', 'tokens', 'vad'):
                item = manifest['files'][role]
                if not isinstance(item['name'], str) or not re.fullmatch(r'[a-f0-9]{64}', item['sha256']):
                    raise ValueError('Invalid model manifest entry')
                target = self.root / item['name']
                if target.is_symlink() or target.resolve().parent != self.root.resolve() or not target.is_file() or target.stat().st_size > 256 * 1024 * 1024:
                    raise ValueError('Unsafe/missing model file')
                with target.open('rb') as source:
                    digest = hashlib.file_digest(source, 'sha256').hexdigest()
                if digest != item['sha256']:
                    raise ValueError('Model integrity mismatch')
                files[role] = str(target)
            import sherpa_onnx
            bundle = (sherpa_onnx, files, manifest['tokensType'])
            # Warm the actual inference models, without starting a microphone.
            self.configure('小光小光', 700, bundle=bundle)
            self.models = bundle
            self.ready = True
            self.message = '本机中文唤醒与分句模型已加载'
            return True
        except Exception:
            self.models = None
            self.ready = False
            self.message = '模型初始化失败，请检查清单、校验值、词表与推理版本'
            return False

    def configure(self, phrase, silence_ms, *, bundle=None):
        bundle = bundle or self.models
        if not bundle:
            raise ValueError('Voice model unavailable')
        import numpy as np
        import contextlib
        sherpa, files, tokens_type = bundle
        # Official token conversion; suppress its raw diagnostics from service logs.
        with contextlib.redirect_stdout(io.StringIO()):
            encoded = sherpa.text2token([phrase], tokens=files['tokens'], tokens_type=tokens_type)
        if len(encoded) != 1 or not encoded[0]:
            raise ValueError('Wake phrase is not representable in this model vocabulary')
        tokens = encoded[0].split() if isinstance(encoded[0], str) else encoded[0]
        keyword = ' '.join(tokens) + ' @' + phrase
        kws = self.kws
        if kws is None or getattr(self, 'keyword', None) != keyword:
            # The official constructor requires a keywords file. Only a temporary
            # phrase file is created; no ambient audio is ever persisted.
            import tempfile
            with tempfile.TemporaryDirectory(prefix='orulink-voice-keywords-') as temporary:
                keywords = Path(temporary) / 'keywords.txt'
                keywords.write_text(keyword + '\n', encoding='utf-8')
                kws = sherpa.KeywordSpotter(tokens=files['tokens'], encoder=files['encoder'], decoder=files['decoder'], joiner=files['joiner'], keywords_file=str(keywords), num_threads=2, provider='cpu', keywords_threshold=0.30)
        config = sherpa.VadModelConfig()
        config.sample_rate = 16000
        config.num_threads = 1
        config.silero_vad.model = files['vad']
        config.silero_vad.threshold = 0.5
        config.silero_vad.min_speech_duration = 0.15
        # Short model hangover; the worker applies the user's silence threshold
        # to actual PCM windows, rather than elapsed time since activation.
        config.silero_vad.min_silence_duration = 0.10
        config.silero_vad.max_speech_duration = 30.0
        vad = sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=12)
        window = int(config.silero_vad.window_size)
        if window not in (256, 512):
            raise ValueError('Unsupported VAD frame size')
        stream = kws.create_stream()
        # Publish only a completely initialized configuration. All inference
        # runs in the worker's one model lane, including reconfiguration.
        self.kws, self.vad, self.stream = kws, vad, stream
        self.keyword, self.window, self.np = keyword, window, np
        self.pending.clear()
        self.quiet_samples = 0

    def reset(self):
        self.stream = self.kws.create_stream()
        self.vad.reset()
        self.pending.clear()
        self.quiet_samples = 0

    def samples(self, pcm):
        return self.np.frombuffer(pcm, dtype='<i2').astype(self.np.float32) / 32768.0

    def wake(self, pcm):
        self.stream.accept_waveform(16000, self.samples(pcm))
        detected = False
        while self.kws.is_ready(self.stream):
            self.kws.decode_stream(self.stream)
            if self.kws.get_result(self.stream):
                detected = True
                self.kws.reset_stream(self.stream)
        return detected

    def speech(self, pcm):
        # SDK packets are often 960 samples. Carry the remainder across 512-sample windows.
        self.pending.extend(pcm)
        while len(self.pending) >= self.window * 2:
            block = bytes(self.pending[:self.window * 2])
            del self.pending[:self.window * 2]
            self.vad.accept_waveform(self.samples(block))
            if self.vad.is_speech_detected():
                self.quiet_samples = 0
            else:
                self.quiet_samples += self.window
        return self.vad.is_speech_detected(), self.segments(), self.quiet_samples * 1000 // 16000

    def segments(self):
        segments = []
        while not self.vad.empty():
            samples = self.vad.front.samples
            segments.append((self.np.clip(samples, -1, 0.999969) * 32768).astype('<i2').tobytes())
            self.vad.pop()
        return segments

    def flush(self):
        if self.pending:
            # Flush the final incomplete VAD window without losing actual PCM.
            block = bytes(self.pending).ljust(self.window * 2, b'\0')
            self.pending.clear()
            self.vad.accept_waveform(self.samples(block))
        self.vad.flush()
        return self.segments()

    def activate(self):
        self.vad.reset()
        self.pending.clear()
        self.quiet_samples = 0
