import { physicalStatusSchema, type PhysicalStatus } from '@orulink/shared';

export class RobotError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}

export function loopbackOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error('Invalid robot service URL'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Robot service URL must be a numeric loopback HTTP origin');
  }
  return url.origin;
}

export async function boundedBytes(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new RobotError('MEDIA_INVALID', '服务没有返回内容');
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new RobotError('UPLOAD_TOO_LARGE', '服务返回内容超过限制', 413);
      parts.push(value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(parts);
}

export class RobotClient {
  readonly origin: string;
  constructor(origin = process.env.ORULINK_CONNECTOR_URL ?? 'http://127.0.0.1:8769', readonly token = process.env.ORULINK_CONNECTOR_TOKEN ?? '') {
    this.origin = loopbackOrigin(origin);
  }
  async request<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    if (this.token.length < 32) throw new RobotError('CONNECTOR_UNAVAILABLE', '后端尚未配置机器人连接凭证', 503);
    try {
      const response = await fetch(this.origin + path, { method, redirect: 'error', headers: { Authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(8000) });
      const value = JSON.parse((await boundedBytes(response, 65536)).toString('utf8')) as { ok?: boolean; data?: T };
      if (!response.ok || value.ok !== true || value.data === undefined) throw new RobotError('CONNECTOR_UNAVAILABLE', '连接服务拒绝请求或设备尚未就绪', response.status === 409 ? 409 : 503);
      return value.data;
    } catch (error) {
      if (error instanceof RobotError) throw error;
      throw new RobotError('CONNECTOR_UNAVAILABLE', '无法取得连接服务结果；不要用新指令重复动作', 503);
    }
  }
  async status(): Promise<PhysicalStatus> {
    try { return physicalStatusSchema.parse(await this.request('/internal/status')); }
    catch (error) { if (error instanceof RobotError) throw error; throw new RobotError('RUNTIME_INCOMPATIBLE', '连接服务返回了不兼容的状态', 503); }
  }
  async artifact(id: string): Promise<Buffer> {
    const response = await fetch(`${this.origin}/internal/artifacts/${encodeURIComponent(id)}/content`, {
      headers: { Authorization: `Bearer ${this.token}` }, redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new RobotError('MEDIA_INVALID', '照片或录音尚未完成交付', 503);
    return boundedBytes(response, 8 * 1024 * 1024);
  }
  async playback(bytes: Buffer, sha256: string): Promise<{ assetId: string }> {
    const response = await fetch(this.origin + '/internal/playback-assets', { method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'audio/wav', 'X-Content-Sha256': sha256 }, body: new Uint8Array(bytes), signal: AbortSignal.timeout(8000) });
    try {
      const value = JSON.parse((await boundedBytes(response, 65536)).toString('utf8')) as { ok: boolean; data: { assetId: string } };
      if (!response.ok || !value.ok || !value.data?.assetId) throw new RobotError('MEDIA_INVALID', '播放资产导入失败');
      return value.data;
    } catch { throw new RobotError('MEDIA_INVALID', '播放资产导入失败'); }
  }
}
