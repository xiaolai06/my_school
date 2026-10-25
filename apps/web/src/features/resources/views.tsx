import { useEffect, useState } from 'react';
import { formatVolunteerHours, type PersonalAchievement, type PersonalResource, type ResourceWorkspace } from '@orulink/shared';
import { academicDisplayText } from '@/features/academics/presentation';
import { IconArrowRight, IconFolder, IconCalendar } from '@/components/Icons';
import { ArchiveDialog, PrivateImage } from './controls';
import { LinkMark, siteHost } from './link-presentation';
import { archiveApi } from './api';
import { folderPath } from './forms';
import styles from './ResourcesPage.module.css';

export function ArchiveGlyph({ kind, size = 20 }: { kind: 'honor' | 'link' | 'edit' | 'image' | 'copy' | 'list' | 'grid'; size?: number }) {
  const paths = {
    honor: <><path d="M8 3h8v7a4 4 0 0 1-8 0V3ZM8 5H4v3a4 4 0 0 0 4 4m8-7h4v3a4 4 0 0 1-4 4m-4 2v6m-4 1h8" /></>,
    link: <><path d="m10 7 2-2a5 5 0 0 1 7 7l-2 2M7 10l-2 2a5 5 0 0 0 7 7l2-2m-6-1 8-8" /></>,
    edit: <><path d="m15 4 5 5-10 10-6 1 1-6L15 4Zm-2 2 5 5M4 23h16" /></>,
    image: <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8" cy="8" r="1.5" /><path d="m4 17 5-5 4 4 4-7 4 5" /></>,
    copy: <><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M15 8V3H3v13h5" /></>,
    list: <><path d="M9 5h12M9 12h12M9 19h12M3 5h.01M3 12h.01M3 19h.01" /></>,
    grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[kind]}</svg>;
}
export function FileGlyph({ type, large = false }: { type: string; large?: boolean }) {
  const family = type === 'pdf' ? 'pdf' : /^(docx?|rtf|txt|md|pages)$/.test(type) ? 'document' : /^(xlsx?|csv|numbers)$/.test(type) ? 'sheet' : /^(pptx?|key)$/.test(type) ? 'slides' : /^(zip|rar|7z|tar|gz)$/.test(type) ? 'archive' : /^(jpg|jpeg|png|webp|svg|gif|bmp)$/.test(type) ? 'image' : 'other';
  return <span className={`${styles.fileGlyph} ${large ? styles.largeGlyph : ''}`} data-file-family={family}><svg viewBox="0 0 64 76" fill="none" aria-hidden="true"><path d="M13 3h25l16 16v48a6 6 0 0 1-6 6H13a6 6 0 0 1-6-6V9a6 6 0 0 1 6-6Z" fill="currentColor" fillOpacity=".1" stroke="currentColor" strokeWidth="1.7" /><path d="M38 3v12a4 4 0 0 0 4 4h12" stroke="currentColor" strokeWidth="1.7" /><path d="M19 30h20M19 37h25M19 44h15" stroke="currentColor" strokeOpacity=".45" strokeWidth="2" strokeLinecap="round" /><rect x="1" y="49" width="59" height="20" rx="5" fill="currentColor" /></svg><b>{type === 'other' ? 'FILE' : type.toUpperCase().slice(0, 7)}</b></span>;
}
export function ArchiveChips({ values }: { values: string[] }) { return <div className={styles.chips}>{values.map(tag => <span key={tag}>#{tag}</span>)}</div>; }
export function ResourceCard({ entry, workspace, open, edit, remove }: { entry: PersonalResource; workspace: ResourceWorkspace; open: () => void; edit: () => void; remove: () => void }) {
  const file = entry.kind === 'file';
  return <article className={`${styles.resourceCard} ${!file ? styles.linkCard : ''}`} data-resource-id={entry.id}>
    <button type="button" className={styles.cardOpen} onClick={open} aria-label={`查看${entry.title}`}>{(file || entry.imageIds.length > 0) && <div className={`${styles.cardCover} ${entry.imageIds.length ? styles.hasImage : ''}`}>
      {entry.imageIds[0] ? <PrivateImage id={entry.imageIds[0]} alt={`${entry.title}的展示图片`} /> : <FileGlyph type={entry.fileType ?? 'other'} />}
      <span className={styles.coverBadge}>{file ? entry.fileType.toUpperCase() : '链接'}</span>{entry.imageIds.length > 0 && <span className={styles.imageCount}><ArchiveGlyph kind="image" size={12} />{entry.imageIds.length}</span>}
    </div>}<div className={styles.cardInfo}>{!file && <div className={styles.linkIdentity}><LinkMark url={entry.sourceUrl} category={entry.category} selected={entry.linkIcon}/><div><strong>{entry.siteName}</strong><span>{siteHost(entry.sourceUrl)}</span></div></div>}<span className={styles.categoryLabel}>{entry.category}</span><h3 title={entry.fileName ?? entry.title}>{academicDisplayText(entry.fileName ?? entry.title)}</h3><p className={styles.cardDescription}>{entry.description || (file ? '点击查看文件信息与本地路径' : '点击查看收藏内容')}</p>{file && <span className={styles.cardFolder}><span>归档</span><strong>{academicDisplayText(folderPath(workspace.folders, entry.folderId))}</strong></span>}<ArchiveChips values={entry.tags.slice(0, 3)} /></div></button>
    <footer className={styles.cardFooter}><span>{file ? '本地文件 · 信息归档' : '网页收藏'}{file && entry.imageIds.length > 0 ? ' · 样例图片' : ''}</span><div><button type="button" onClick={edit} aria-label={`编辑${entry.title}`} title="编辑"><ArchiveGlyph kind="edit" size={16} /></button><button type="button" className={styles.cardDelete} onClick={remove} aria-label={`删除${entry.title}`} title="删除">×</button></div></footer>
  </article>;
}
export function AchievementCard({ entry, open, edit, remove }: { entry: PersonalAchievement; open: () => void; edit: () => void; remove: () => void }) {
  const volunteer = entry.achievementKind === 'volunteer', practical = entry.achievementKind === 'practice';
  return <article className={styles.achievementCard} data-achievement-id={entry.id} data-achievement-tone={volunteer || practical ? 'green' : 'gold'}><button type="button" className={styles.cardOpen} onClick={open} aria-label={`查看${entry.title}`}>
    <div className={`${styles.honorCover} ${entry.imageIds.length ? styles.hasImage : ''}`}>{entry.imageIds[0] ? <><PrivateImage id={entry.imageIds[0]} alt={`${entry.title}的证书或纪念图片`}/><span className={styles.honorBadge}>{entry.category}</span></> : <div className={styles.honorFallback}><ArchiveGlyph kind="honor" size={32}/><span>{entry.category}</span></div>}</div>
    <div className={styles.honorInfo}><span className={styles.honorDate}><IconCalendar size={13} />{entry.achievedOn.replaceAll('-', '.')}</span><h3>{academicDisplayText(entry.title)}</h3>{entry.award && <p className={styles.awardLine}>{entry.award}</p>}{entry.volunteerMinutes !== null && <p className={styles.volunteerLine}>{formatVolunteerHours(entry.volunteerMinutes)} <small>小时志愿服务</small></p>}<p className={styles.cardDescription}>{entry.description || '让努力与收获，有一个安放的地方。'}</p><ArchiveChips values={entry.tags.slice(0, 3)} /></div>
  </button><footer className={styles.cardFooter}><button type="button" className={styles.exhibitLink} onClick={open}>查看档案<IconArrowRight size={14} /></button><div><button type="button" aria-label={`编辑${entry.title}`} onClick={edit} title="编辑"><ArchiveGlyph kind="edit" size={16} /></button><button type="button" className={styles.cardDelete} aria-label={`删除${entry.title}`} onClick={remove} title="删除">×</button></div></footer></article>;
}
function ImageGallery({ ids, title, honor = false, fileType, link }: { ids: string[]; title: string; honor?: boolean; fileType?: string; link?: PersonalResource }) {
  const [index, setIndex] = useState(0), [revision, setRevision] = useState(0);
  return <div className={`${styles.gallery} ${honor ? styles.honorGallery : ''}`}><div className={styles.galleryStage}>{ids[index] ? <PrivateImage id={ids[index]!} alt={`${title} · 展示图片 ${index + 1}`} revision={revision} /> : fileType ? <div className={styles.detailFileFallback}><FileGlyph type={fileType} large /><strong>{title}</strong><span>未添加样例图片 · 原文件不支持预览</span></div> : <div className={styles.detailHonorFallback}>{link?.kind === 'link' ? <LinkMark url={link.sourceUrl} category={link.category} selected={link.linkIcon} large /> : <ArchiveGlyph kind="honor" size={64} />}<strong>{title}</strong><span>{honor ? '每一份努力，都值得珍藏' : '值得再看的内容，在这里留存'}</span></div>}</div>
    {!!ids.length && <><div className={styles.galleryCaption}><span>{honor ? '证书 / 纪念图片' : fileType ? '样例图片 · 不是原文件预览' : '收藏展示图片'} · {index + 1} / {ids.length}</span><button type="button" onClick={() => setRevision(value => value + 1)}>重新加载图片</button></div>{ids.length > 1 && <div className={styles.thumbnails} role="group" aria-label="切换展示图片">{ids.map((id, i) => <button type="button" key={id} aria-label={`查看第${i + 1}张图片`} aria-pressed={index === i} onClick={() => setIndex(i)}><PrivateImage id={id} alt={`缩略图 ${i + 1}`} /></button>)}</div>}</>}
  </div>;
}
function RelatedResource({ id, onOpen }: { id: string; onOpen: (entry: PersonalResource) => void }) {
  const [entry, setEntry] = useState<PersonalResource | null>(null), [error, setError] = useState(false), [revision, setRevision] = useState(0);
  useEffect(() => { const controller = new AbortController(), timer = setTimeout(() => controller.abort(new DOMException('关联读取超时', 'TimeoutError')), 15000); void archiveApi.resource(id, controller.signal).then(item => { if (!controller.signal.aborted) setEntry(item); }).catch(() => { if (!controller.signal.aborted || controller.signal.reason?.name === 'TimeoutError') setError(true); }).finally(() => clearTimeout(timer)); return () => { controller.abort(); clearTimeout(timer); }; }, [id, revision]);
  return entry ? <button type="button" className={styles.relatedFile} onClick={() => onOpen(entry)}><IconFolder size={16} /><span>{entry.title}</span><IconArrowRight size={16} /></button> : <p className={styles.formHint}>{error ? '关联资料读取失败' : '正在读取关联资料…'}{error && <button type="button" onClick={() => { setError(false); setRevision(value => value + 1); }}>重试</button>}</p>;
}
export function ArchiveDetail({ id, achievement = false, workspace, onClose, onEdit, onDelete, onRelated }: { id: string; achievement?: boolean; workspace: ResourceWorkspace; onClose: () => void; onEdit: (entry: PersonalResource | PersonalAchievement) => void; onDelete: (entry: PersonalResource | PersonalAchievement) => void; onRelated: (entry: PersonalResource) => void }) {
  const [entry, setEntry] = useState<PersonalResource | PersonalAchievement | null>(null), [error, setError] = useState(''), [revision, setRevision] = useState(0), [notice, setNotice] = useState('');
  useEffect(() => {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(new DOMException('详情读取超时', 'TimeoutError')), 15000);
    setError(''); setEntry(null); void (achievement ? archiveApi.achievement(id, controller.signal) : archiveApi.resource(id, controller.signal)).then(item => { if (!controller.signal.aborted) setEntry(item); }).catch(cause => { if (!controller.signal.aborted || controller.signal.reason?.name === 'TimeoutError') setError(cause instanceof Error ? cause.message : '详情读取失败'); }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, achievement, revision]);
  const file = entry && 'kind' in entry && entry.kind === 'file' ? entry : null, link = entry && 'kind' in entry && entry.kind === 'link' ? entry : null, honor = entry && !('kind' in entry) ? entry : null;
  const copy = async (path: string) => { try { await navigator.clipboard.writeText(path); setNotice('已复制本地路径'); } catch { setNotice('自动复制不可用，请选中下方路径手动复制。'); } };
  return <ArchiveDialog title={achievement ? '成果详情' : link ? '收藏详情' : '资料详情'} wide={Boolean(entry?.imageIds.length)} onClose={onClose}>
    {error ? <div className={styles.detailLoading} role="alert"><p>详情暂时无法读取：{error}</p><button type="button" className={styles.secondaryButton} data-module-button="secondary" onClick={() => setRevision(value => value + 1)}>重试</button></div> : !entry ? <div className={styles.detailLoading} role="status">正在整理详情…</div> : <>
      {honor && <header className={styles.exhibitHeading}><span>{honor.category}<i />个人荣誉档案</span><h2>{honor.title}</h2>{honor.award && <p>{honor.award}</p>}<div><span>{honor.achievedOn.replaceAll('-', '.')}</span>{honor.issuer && <span>{honor.issuer}</span>}{honor.volunteerMinutes !== null && <strong>{formatVolunteerHours(honor.volunteerMinutes)} 小时志愿服务</strong>}</div></header>}
      <div className={`${styles.detailGrid} ${honor ? styles.honorDetail : ''} ${entry.imageIds.length ? '' : styles.noGallery}`}>{entry.imageIds.length > 0 && <ImageGallery ids={entry.imageIds} title={file?.fileName ?? entry.title} honor={Boolean(honor)} fileType={file?.fileType} link={link ?? undefined}/>}<section className={styles.detailText}>
        {!honor && <><span className={styles.categoryLabel}>{entry.category}</span><h2>{file?.fileName ?? entry.title}</h2></>}
        {file && <><dl className={styles.metadata}><div><dt>文件类型</dt><dd>{file.fileType.toUpperCase()}</dd></div><div><dt>归档位置</dt><dd>{folderPath(workspace.folders, file.folderId)}</dd></div></dl><div className={styles.pathBox}><div><h3>本地文件路径</h3><button type="button" onClick={() => void copy(file.localPath)}><ArchiveGlyph kind="copy" size={14} />复制路径</button></div><code>{file.localPath}</code><p>仅为路径登记，不检查文件是否存在。请在本地文件管理器中查找；本站不预览原文件。</p></div></>}
        {link && <><dl className={styles.metadata}><div><dt>网站</dt><dd>{link.siteName}</dd></div><div><dt>域名</dt><dd>{siteHost(link.sourceUrl)}</dd></div></dl><div className={styles.urlBox}><code>{link.sourceUrl}</code><a className={styles.primaryButton} data-module-button="primary" href={link.sourceUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">打开网站<IconArrowRight size={16} /></a></div></>}
        {honor && <dl className={styles.metadata}>{honor.level && <div><dt>成果级别</dt><dd>{honor.level}</dd></div>}{honor.role && <div><dt>个人角色</dt><dd>{honor.role}</dd></div>}{honor.referenceCode && <div><dt>{honor.achievementKind === 'certificate' ? '证书编号' : '成果编号'}</dt><dd>{honor.referenceCode}</dd></div>}{honor.startedOn && <div><dt>经历日期</dt><dd>{honor.startedOn} — {honor.achievedOn}</dd></div>}{honor.achievementKind === 'certificate' && <div><dt>有效期至</dt><dd>{honor.validUntil || '未记录有效期'}</dd></div>}</dl>}
        <div className={styles.story}><h3>{honor ? '成果故事' : file ? '资料说明' : '为什么收藏'}</h3><p>{entry.description || '尚未填写说明，可以通过编辑补充。'}</p></div><ArchiveChips values={entry.tags} />
        {honor && honor.resourceIds.length > 0 && <div className={styles.relatedSection}><h3>关联资料</h3>{honor.resourceIds.map(resourceId => <RelatedResource key={resourceId} id={resourceId} onOpen={onRelated} />)}</div>}
        <p className={styles.detailDisclaimer}>{honor ? '个人备案，仅记录你填写的成果信息，不代表平台或学校核验。' : '私有信息归档，仅当前账号可见。'}</p>
      </section></div>{notice && <p className={styles.notice} role="status">{notice}</p>}<footer className={styles.detailActions}><button type="button" className={styles.dangerButton} data-module-button="danger" onClick={() => onDelete(entry)}>删除{honor ? '档案' : '记录'}</button><div><button type="button" className={styles.secondaryButton} data-module-button="secondary" onClick={onClose}>关闭</button><button type="button" className={styles.primaryButton} data-module-button="primary" onClick={() => onEdit(entry)}><ArchiveGlyph kind="edit" size={16} />编辑{honor ? '档案' : '信息'}</button></div></footer>
    </>}
  </ArchiveDialog>;
}
