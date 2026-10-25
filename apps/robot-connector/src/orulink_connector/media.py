"""Explicit 16/24k mono WAV-to-playback normalization, not header relabeling.

Linear interpolation is a bounded development resampler. Production speech may
use a separately validated high-quality provider/codec pipeline. No model/SDK.
"""
from __future__ import annotations

import io
import struct
import wave

from .adapters import wav_bytes
from .storage import validate_media


def normalize_playback_wav(content: bytes) -> bytes:
    if not 0 < len(content) <= 4194304 + 4096:
        raise ValueError('Source WAV exceeds bounded playback size')
    try:
        with wave.open(io.BytesIO(content), 'rb') as source:
            rate = source.getframerate()
            if source.getnchannels() != 1 or source.getsampwidth() != 2 or source.getcomptype() != 'NONE' or rate not in (16000, 24000):
                raise ValueError('Only 16/24k mono S16LE WAV is supported')
            count = source.getnframes()
            pcm = source.readframes(count)
            if not count or len(pcm) != count * 2:
                raise ValueError('Incomplete PCM')
    except (wave.Error, EOFError) as exc:
        raise ValueError('Invalid source WAV') from exc
    if rate == 16000:
        output_count = (count * 3 + 1) // 2
        if output_count * 2 > 4194304:
            raise ValueError('Normalized PCM exceeds SDK limit')
        samples = struct.unpack('<' + 'h' * count, pcm)
        output = bytearray(output_count * 2)
        for i in range(output_count):
            position = i * 2
            left, fraction = divmod(position, 3)
            a, b = samples[min(left, count - 1)], samples[min(left + 1, count - 1)]
            value = round(a + (b - a) * fraction / 3)
            struct.pack_into('<h', output, i * 2, value)
        pcm = bytes(output)
    result = wav_bytes(pcm, 24000)
    if len(result) > 4194304:
        raise ValueError('Normalized WAV exceeds playback asset contract limit')
    validate_media(result, 'audio/wav', playback=True)
    return result
