import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z, systemVoicesSchema, type SystemVoices } from '@orulink/shared';
import { RobotError } from './RobotClient.js';
import { normalizeTtsWav } from './audio.js';

const unavailable = () => new RobotError('MODEL_UNAVAILABLE', '本机声音暂不可用，请检查 Windows 中文语音或重新开启监听', 503);
let resident: ResidentSpeech | null = null;
let speechLane: Promise<unknown> = Promise.resolve();
let speechGeneration = 0;

/** One warm synthesizer; requests are serialized and cancellation terminates the active process. */
class ResidentSpeech {
  private child = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./system-speech-resident.ps1', import.meta.url))],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  private pending: { resolve: (wav: Buffer) => void; reject: (error: unknown) => void; signal: AbortSignal; abort: () => void } | null = null;
  private parts: Buffer[] = [];
  private size = 0;
  private closed = false;
  private idle: NodeJS.Timeout | null = null;
  constructor() {
    this.child.stderr.on('data', () => {});
    this.child.on('error', () => this.dispose());
    this.child.stdin.on('error', () => this.dispose());
    this.child.on('close', () => this.dispose());
    this.child.stdout.on('data', (part: Buffer) => {
      if (!this.pending || this.closed) { this.dispose(); return; }
      this.size += part.length;
      if (this.size > 6 * 1024 * 1024) { this.dispose(); return; }
      this.parts.push(part);
      if (!part.includes(10)) return;
      const pending = this.pending;
      try {
        const value = JSON.parse(Buffer.concat(this.parts).toString('utf8')) as { ok?: boolean; wav?: unknown };
        if (value.ok !== true || typeof value.wav !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.wav)) throw unavailable();
        const wav = Buffer.from(value.wav, 'base64');
        if (!wav.length || wav.length > 4194304) throw unavailable();
        this.pending = null; this.parts = []; this.size = 0;
        pending.signal.removeEventListener('abort', pending.abort);
        this.armIdle(); pending.resolve(wav);
      } catch { this.dispose(); }
    });
    this.armIdle();
  }
  private armIdle() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.dispose(), 60000);
    this.idle.unref();
  }
  request(input: object, signal: AbortSignal): Promise<Buffer> {
    signal.throwIfAborted();
    if (this.closed || this.pending) return Promise.reject(unavailable());
    if (this.idle) clearTimeout(this.idle);
    return new Promise((resolve, reject) => {
      const abort = () => this.dispose(signal.reason ?? unavailable());
      this.pending = { resolve, reject, signal, abort };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) { abort(); return; }
      this.child.stdin.write(JSON.stringify(input) + '\n', error => { if (error) this.dispose(); });
    });
  }
  dispose(error: unknown = unavailable()) {
    if (this.closed) return;
    this.closed = true;
    if (this.idle) clearTimeout(this.idle);
    if (resident === this) resident = null;
    const pending = this.pending; this.pending = null; this.parts = []; this.size = 0;
    if (pending) { pending.signal.removeEventListener('abort', pending.abort); pending.reject(error); }
    this.child.stdin.destroy(); this.child.kill();
  }
}

function warmSystemSpeech() {
  if (process.platform === 'win32' && !resident) resident = new ResidentSpeech();
}
export function closeSystemSpeech() { ++speechGeneration; resident?.dispose(); }

/** Fixed program and JSON stdin: text/voice/key never become shell code or command arguments. */
function invoke(input: object, signal: AbortSignal, limit: number): Promise<Buffer> {
  if (process.platform !== 'win32') throw new RobotError('MODEL_UNAVAILABLE', '本机声音需要在 Windows 后端运行', 503);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./system-speech.ps1', import.meta.url))], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const parts: Buffer[] = []; let size = 0, failed = false;
    const fail = () => { if (failed) return; failed = true; child.kill(); reject(new RobotError('MODEL_UNAVAILABLE', '本机声音暂不可用，请检查已安装的 Windows 语音或更换声音服务', 503)); };
    const abort = () => { if (failed) return; failed = true; child.kill(); reject(signal.reason ?? new Error('Aborted')); };
    signal.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (bytes: Buffer) => { size += bytes.length; if (size > limit) fail(); else parts.push(bytes); });
    child.stderr.on('data', () => { /* Never reflect raw process output or user text. */ });
    child.on('error', fail); child.stdin.on('error', fail);
    child.on('close', code => { signal.removeEventListener('abort', abort); if (failed) return; if (code !== 0) fail(); else resolve(Buffer.concat(parts)); });
    if (signal.aborted) abort(); else child.stdin.end(JSON.stringify(input));
  });
}
let cached: { expires: number; value: Promise<SystemVoices> } | null = null;
export function systemVoices(): Promise<SystemVoices> {
  if (cached && cached.expires > Date.now()) return cached.value;
  const generation = speechGeneration;
  const value = (async () => {
    if (process.platform !== 'win32') return { available: false, message: '本机声音需要在 Windows 后端运行', voices: [] };
    try {
      const voices = z.array(z.object({ name: z.string().max(160), language: z.string().max(32) })).max(100).parse(JSON.parse((await invoke({ action: 'list' }, AbortSignal.timeout(8000), 32768)).toString('utf8').trim()));
      if (voices.length && generation === speechGeneration) warmSystemSpeech();
      return systemVoicesSchema.parse({ available: voices.length > 0, voices, message: voices.length ? '已读取本机已安装声音；不调用付费语音 API' : 'Windows 未发现已安装的语音，请在系统设置中添加中文语音' });
    } catch { return { available: false, message: '无法读取 Windows 声音，请检查系统语音组件或选择其他服务', voices: [] }; }
  })();
  cached = { expires: Date.now() + 60000, value }; return value;
}
export async function synthesizeSystem(text: string, voice: string, speed: number, signal: AbortSignal) {
  if (process.platform !== 'win32') throw new RobotError('MODEL_UNAVAILABLE', '本机声音需要在 Windows 后端运行', 503);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  const generation = speechGeneration;
  const result = speechLane.catch(() => {}).then(async () => {
    if (generation !== speechGeneration) throw unavailable();
    deadline.throwIfAborted(); warmSystemSpeech();
    const bytes = await resident!.request({ action: 'synthesize', text, voice, speed }, deadline);
    return normalizeTtsWav(bytes);
  });
  speechLane = result.then(() => undefined, () => undefined);
  return result;
}
