import { RobotError } from './RobotClient.js';

interface PcmWav { rate: number; channels: number; pcm: Buffer }

/** Parse complete PCM chunks; reject truncated/padded/contradictory headers. */
function parsePcmWav(input: Buffer, limit: number, allowStreamSizes = false): PcmWav {
  if (input.length < 44 || input.length > limit || input.toString('ascii', 0, 4) !== 'RIFF'
    || input.toString('ascii', 8, 12) !== 'WAVE' || !(input.readUInt32LE(4) + 8 === input.length || allowStreamSizes && input.readUInt32LE(4) === 0xffffffff)) {
    throw new RobotError('MEDIA_INVALID', '音频须为长度完整的 PCM WAV');
  }
  let rate = 0, channels = 0, pcm: Buffer | undefined;
  for (let offset = 12; offset < input.length;) {
    if (offset + 8 > input.length) throw new RobotError('MEDIA_INVALID', 'WAV 块头被截断');
    const type = input.toString('ascii', offset, offset + 4), declared = input.readUInt32LE(offset + 4), start = offset + 8;
    // Streaming WAV can mark unknown RIFF/data sizes with UINT32_MAX.
    // Only a bounded, fully downloaded TTS response permits this marker;
    // ingress recordings still require exact lengths and complete chunks.
    const size = allowStreamSizes && type === 'data' && declared === 0xffffffff ? input.length - start : declared;
    const next = start + size + size % 2;
    if (next > input.length) throw new RobotError('MEDIA_INVALID', 'WAV 数据或填充被截断');
    if (type === 'fmt ') {
      if (rate || size < 16 || input.readUInt16LE(start) !== 1 || input.readUInt16LE(start + 14) !== 16) {
        throw new RobotError('MEDIA_INVALID', 'WAV 须为单一 16 位 PCM 格式');
      }
      channels = input.readUInt16LE(start + 2);
      rate = input.readUInt32LE(start + 4);
      if (![1,2].includes(channels) || rate < 8000 || rate > 48000
        || input.readUInt16LE(start + 12) !== channels * 2 || input.readUInt32LE(start + 8) !== rate * channels * 2) {
        throw new RobotError('MEDIA_INVALID', 'PCM 声道、采样率或对齐信息无效');
      }
    }
    if (type === 'data') {
      if (pcm !== undefined) throw new RobotError('MEDIA_INVALID', 'WAV 数据块重复');
      pcm = input.subarray(start, start + size);
    }
    offset = next;
  }
  if (!rate || !pcm?.length || pcm.length % (channels * 2)) throw new RobotError('MEDIA_INVALID', 'WAV 格式或采样数据不完整');
  return { rate, channels, pcm };
}

function recording(input: Buffer): PcmWav {
  const audio = parsePcmWav(input, 320000 + 4096);
  if (audio.rate !== 16000 || audio.channels !== 1 || audio.pcm.length > 320000) {
    throw new RobotError('MEDIA_INVALID', '录音须为最长 10 秒的 16 kHz 单声道 S16LE');
  }
  return audio;
}

/** Validate voice ingress without allocating/resampling a second audio buffer. */
export function validateRecordingWav(input: Buffer): void {
  if (recording(input).pcm.length < 8000) throw new RobotError('MEDIA_INVALID', '语音句子不足 0.25 秒');
}

export function recordingDurationMs(input: Buffer): number {
  const audio = recording(input);
  return audio.pcm.length / (audio.rate * audio.channels * 2) * 1000;
}

/** Decode, downmix and linearly resample; never merely relabel the sample rate. */
function resample({rate, channels, pcm}: PcmWav, limit = 4194304): Buffer {
  const frames = pcm.length / (channels * 2), count = Math.floor(frames * 24000 / rate);
  if (!count || 44 + count * 2 > limit) throw new RobotError('MEDIA_INVALID', '转换后的声音超出播放限制');
  const output = Buffer.alloc(44 + count * 2);
  output.write('RIFF'); output.writeUInt32LE(output.length - 8, 4); output.write('WAVEfmt ', 8); output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20); output.writeUInt16LE(1, 22); output.writeUInt32LE(24000, 24); output.writeUInt32LE(48000, 28);
  output.writeUInt16LE(2, 32); output.writeUInt16LE(16, 34); output.write('data', 36); output.writeUInt32LE(count * 2, 40);
  const sample = (frame: number) => channels === 1 ? pcm.readInt16LE(frame * 2) : (pcm.readInt16LE(frame * 4) + pcm.readInt16LE(frame * 4 + 2)) / 2;
  for (let i = 0; i < count; i++) {
    const position = i * rate / 24000, left = Math.min(Math.floor(position), frames - 1), right = Math.min(left + 1, frames - 1);
    const fraction = position - left;
    output.writeInt16LE(Math.round(sample(left) * (1 - fraction) + sample(right) * fraction), 44 + i * 2);
  }
  return output;
}

export function normalizePlaybackWav(input: Buffer): Buffer {
  return resample(recording(input));
}

/** TTS playback: complete 8–48kHz PCM, bounded by the SDK asset byte budget. */
export function normalizeTtsWav(input: Buffer): Buffer {
  const audio = parsePcmWav(input, 4194304, true);
  return resample(audio);
}

/** Legacy HTTP playback uses one complete WAV, with an explicit duration limit. */
export function joinTtsWavs(pieces: Buffer[]): Buffer {
  const audio = pieces.map(piece => parsePcmWav(piece, 4194304));
  if (!audio.length || audio.some(part => part.rate !== 24000 || part.channels !== 1)) {
    throw new RobotError('MEDIA_INVALID', '回答音频必须为24kHz单声道PCM');
  }
  const size = audio.reduce((total, part) => total + part.pcm.length, 0);
  if (size > 32 * 1024 * 1024) throw new RobotError('MEDIA_INVALID', '完整声音超过本机32MiB资源预算；文字保留，不播放残缺音频');
  return resample({rate:24000,channels:1,pcm:Buffer.concat(audio.map(part => part.pcm))},32*1024*1024+44);
}

/** Split only at the hardware submission boundary, after all source audio exists. */
export function splitPlaybackWav(input:Buffer):Buffer[]{
  const audio=parsePcmWav(input,32*1024*1024+44);
  if(audio.rate!==24000||audio.channels!==1)throw new RobotError('MEDIA_INVALID','完整播放声音必须为24kHz单声道PCM');
  const pieces:Buffer[]=[],limit=4194304-44;
  for(let offset=0;offset<audio.pcm.length;offset+=limit)pieces.push(resample({...audio,pcm:audio.pcm.subarray(offset,Math.min(audio.pcm.length,offset+limit))}));
  return pieces;
}
