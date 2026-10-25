import type { ResourceLinkIcon } from '@orulink/shared';
import styles from './ResourcesPage.module.css';

export const LINK_ICON_OPTIONS: Array<{ value: ResourceLinkIcon; label: string }> = [
  { value: 'auto', label: '自动匹配内置图标' }, { value: 'web', label: '通用网站' }, { value: 'article', label: '文章 / 阅读' },
  { value: 'study', label: '学习 / 课程' }, { value: 'code', label: '代码 / 开发' }, { value: 'design', label: '设计 / 灵感' },
  { value: 'tool', label: '工具 / 效率' }, { value: 'video', label: '视频 / 媒体' }, { value: 'campus', label: '校园 / 学术' }, { value: 'book', label: '知识 / 书籍' },
];
const knownSites: Array<{ domain: string; name: string; icon: ResourceLinkIcon }> = [
  { domain: 'github.com', name: 'GitHub', icon: 'code' }, { domain: 'developer.mozilla.org', name: 'MDN Web Docs', icon: 'code' },
  { domain: 'wikipedia.org', name: '维基百科', icon: 'book' }, { domain: 'zhihu.com', name: '知乎', icon: 'article' },
  { domain: 'bilibili.com', name: '哔哩哔哩', icon: 'video' }, { domain: 'youtube.com', name: 'YouTube', icon: 'video' },
  { domain: 'figma.com', name: 'Figma', icon: 'design' }, { domain: 'notion.so', name: 'Notion', icon: 'tool' },
  { domain: 'notion.site', name: 'Notion', icon: 'tool' }, { domain: 'overleaf.com', name: 'Overleaf', icon: 'campus' },
  { domain: 'docs.qq.com', name: '腾讯文档', icon: 'tool' }, { domain: 'icourse163.org', name: '中国大学 MOOC', icon: 'study' },
];
export function siteHost(value: string): string { try { return new URL(value).hostname.replace(/^www\./, ''); } catch { return ''; } }
function knownSite(url: string) { const host = siteHost(url).toLowerCase(); return knownSites.find(site => host === site.domain || host.endsWith(`.${site.domain}`)); }
export function suggestedSiteName(url: string): string { return knownSite(url)?.name ?? siteHost(url); }
/** Representative local artwork only. No favicon service, website request, brand impersonation or tracking pixel. */
export function resolvedLinkIcon(url: string, category: string, selected: ResourceLinkIcon = 'auto'): Exclude<ResourceLinkIcon, 'auto'> {
  if (selected !== 'auto') return selected;
  const site = knownSite(url); if (site && site.icon !== 'auto') return site.icon;
  const host = siteHost(url); if (host.endsWith('.edu.cn') || host.endsWith('.ac.cn')) return 'campus';
  if (/代码|开发|编程|技术/.test(category)) return 'code';
  if (/设计|灵感|艺术/.test(category)) return 'design';
  if (/工具|效率|办公/.test(category)) return 'tool';
  if (/视频|音频|媒体/.test(category)) return 'video';
  if (/文章|阅读|新闻/.test(category)) return 'article';
  if (/校园|学术|论文/.test(category)) return 'campus';
  if (/书|知识|文献/.test(category)) return 'book';
  if (/学习|课程|教育/.test(category)) return 'study';
  return 'web';
}
export function LinkMark({ url, category, selected = 'auto', large = false }: { url: string; category: string; selected?: ResourceLinkIcon; large?: boolean }) {
  const icon = resolvedLinkIcon(url, category, selected);
  const drawings = {
    web: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c-5 5-5 13 0 18m0-18c5 5 5 13 0 18" /></>,
    article: <><rect x="4" y="3" width="16" height="18" rx="3" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
    study: <><path d="m2 8 10-5 10 5-10 5L2 8Zm4 3v6c4 3 8 3 12 0v-6m4-3v8" /></>,
    code: <><path d="m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18" /></>,
    design: <><path d="m12 2 9 9-9 11-9-11 9-9Zm0 0v13m-9-4h18" /><circle cx="12" cy="16" r="2" /></>,
    tool: <><path d="M14 4a5 5 0 0 0 6 6L9 21l-6-6L14 4Zm3-2 5 5" /><path d="m7 17 2-2" /></>,
    video: <><rect x="2" y="4" width="20" height="16" rx="4" /><path d="m10 8 6 4-6 4V8Z" /></>,
    campus: <><path d="m3 8 9-5 9 5H3Zm2 3v7m5-7v7m4-7v7m5-7v7M3 21h18" /></>,
    book: <><path d="M3 5c4-1 7 0 9 2v14c-2-2-5-3-9-2V5Zm18 0c-4-1-7 0-9 2v14c2-2 5-3 9-2V5Z" /></>,
  };
  return <span className={`${styles.linkMark} ${large ? styles.linkMarkLarge : ''}`} data-link-icon={icon} role="img" aria-label={`${LINK_ICON_OPTIONS.find(option => option.value === icon)?.label}内置图标`}><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{drawings[icon]}</svg></span>;
}
