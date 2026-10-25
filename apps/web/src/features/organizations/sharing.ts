export const ORGANIZATION_JOIN_PATH = '/app/organizations';

/** A reference ID is not a join credential. Links are parsed locally, never fetched from another site. */
export function readOrganizationJoinInput(input: string): string {
  const value = input.trim();
  if (!value) throw new Error('请填写组织加入码或管理者分享的链接');
  let code = value;
  if (/^https?:\/\//i.test(value) || value.startsWith('/')) {
    let url: URL;
    try { url = new URL(value, 'https://local.invalid'); } catch { throw new Error('加入链接格式无效'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== ORGANIZATION_JOIN_PATH) throw new Error('请使用组织管理者分享的加入链接');
    code = url.searchParams.get('join')?.trim() ?? '';
  }
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(code) || /^(?:organization_|application_|demo_org_|demo_application_)/.test(code)) throw new Error('加入码格式无效；组织编号或申请编号不能代替加入码');
  return code;
}

export function organizationJoinLink(origin: string, code: string, mode: 'live' | 'demo'): string {
  const normalized = readOrganizationJoinInput(code);
  const url = new URL(ORGANIZATION_JOIN_PATH, origin);
  url.searchParams.set('join', normalized);
  url.searchParams.set('demo', mode === 'demo' ? '1' : '0');
  return url.toString();
}

export async function copyOrganizationText(value: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new Error('当前浏览器无法自动复制，请手动选中下方内容复制');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([navigator.clipboard.writeText(value), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('复制未完成，请手动选中内容复制')), 4000); })]);
  } catch (cause) { throw new Error(cause instanceof Error ? cause.message : '复制失败，请手动选中内容复制'); }
  finally { if (timer) clearTimeout(timer); }
}
