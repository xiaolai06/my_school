import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ACHIEVEMENT_CATEGORIES, ACHIEVEMENT_TEMPLATES, achievementCreateSchema, inferAchievementKind, resourceCreateSchema, resourceFolderCreateSchema, resourceFileType, parseVolunteerHours, formatVolunteerHours, type AchievementKind, type PersonalAchievement, type PersonalResource, type ResourceFolder, type ResourceWorkspace, type ResourceLinkIcon } from '@orulink/shared';
import { IconCheck } from '@/components/Icons';
import { ApiRequestError } from '@/lib/http';
import { archiveApi, archiveKey, archiveWrite } from './api';
import { ArchiveCreateSelect, ArchiveDatePicker, ArchiveDialog, ArchiveField, ArchiveImages, ArchiveSection, ArchiveSelect, ArchiveTags } from './controls';
import { LocalFileRegistration } from './local-file';
import { RelatedFilesPicker } from './related-files';
import { LINK_ICON_OPTIONS, LinkMark, suggestedSiteName } from './link-presentation';
import styles from './ResourcesPage.module.css';

export function folderPath(folders: ResourceFolder[], id: string | null): string {
  const names: string[] = [], seen = new Set<string>(); let current = id;
  while (current && !seen.has(current)) { seen.add(current); const folder = folders.find(item => item.id === current); if (!folder) break; names.unshift(folder.name); current = folder.parentId; }
  return names.length ? names.join(' / ') : '资料根目录';
}
function useArchiveMutation() {
  const request = useRef<{ signature: string; key: string } | null>(null), locked = useRef(false), alive = useRef(true);
  const lifetime=useRef(new AbortController());
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [conflict, setConflict] = useState(false);
  useEffect(() => { alive.current = true;lifetime.current=new AbortController(); return () => { alive.current = false;lifetime.current.abort(); }; }, []);
  const submit = async (path: string, body: unknown, method: 'POST' | 'PATCH' | 'DELETE', saved: () => void) => {
    if (locked.current) return;
    const signature = JSON.stringify([path, method, body]); if (signature !== request.current?.signature) request.current = { signature, key: archiveKey() };
    const key = request.current!.key; locked.current = true; setBusy(true); setError(''); setConflict(false);
    try { await archiveWrite(path, body, method, key,lifetime.current.signal); if (alive.current) saved(); }
    catch (cause) {
      if (alive.current) {
        setConflict(cause instanceof ApiRequestError && cause.code === 'VERSION_CONFLICT');
        let message = cause instanceof Error ? cause.message : '保存失败，请重试';
        if (cause instanceof Error && cause.name === 'TimeoutError' || cause instanceof ApiRequestError && cause.status === 0) message = '尚未确认保存结果。保留当前内容重试，会使用同一请求记录，不会重复创建。';
        setError(message);
      }
    } finally { locked.current = false; if (alive.current) setBusy(false); }
  };
  return { busy, error, setError, conflict, setConflict, submit };
}
function FormActions({ busy, onClose, label, error, pending = false }: { busy: boolean; onClose: () => void; label: string; error: string; pending?: boolean }) {
  return <div className={styles.formFooter}>{error && <p className={styles.formError} role="alert">{error}</p>}{pending && <p className={styles.formHint}>请等待图片上传完成，或移除失败图片。</p>}<div className={styles.formActions}><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={busy} onClick={onClose}>取消</button><button type="submit" className={styles.primaryButton} data-module-button="primary" disabled={busy || pending}><IconCheck size={17} />{busy ? '正在保存…' : label}</button></div></div>;
}
function ConflictNotice({ onRefresh }: { onRefresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <div className={styles.conflict}><p>其他窗口可能已修改这条记录。当前填写已保留，不会自动覆盖。</p><button type="button" disabled={busy} onClick={() => { setBusy(true); void onRefresh().catch(e => setError(e instanceof Error ? e.message : '读取失败')).finally(() => setBusy(false)); }}>读取最新版本，保留我的填写</button>{error && <p role="alert">{error}</p>}</div>;
}
const fileCategories = ['课程资料', '学习笔记', '项目文档', '竞赛材料', '证书证明', '其他资料'];
const linkCategories = ['学习参考', '开发文档', '工具网站', '文章阅读', '设计灵感', '校园学术', '视频课程', '其他收藏'];
export function ResourceForm({ entry, kind, folderId: initialFolder, workspace, onClose, onSaved }: { entry?: PersonalResource; kind: 'file' | 'link'; folderId?: string | null; workspace: ResourceWorkspace; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(entry?.title ?? ''), [fileName, setFileName] = useState(entry?.fileName ?? ''), [fileType, setFileType] = useState(entry?.fileType ?? 'other'), [path, setPath] = useState(entry?.localPath ?? ''), [folderId, setFolder] = useState<string | null>(entry ? entry.folderId : initialFolder ?? null);
  const [url, setUrl] = useState(entry?.sourceUrl ?? ''), [site, setSite] = useState(entry?.siteName ?? ''), [category, setCategory] = useState(entry?.category ?? (kind === 'file' ? '课程资料' : '学习参考')), [icon, setIcon] = useState<ResourceLinkIcon>(entry?.linkIcon ?? 'auto');
  const [description, setDescription] = useState(entry?.description ?? ''), [tags, setTags] = useState(entry?.tags ?? []), [images, setImages] = useState(entry?.imageIds ?? []), [pending, setPending] = useState(false), [version, setVersion] = useState(entry?.version ?? 1), [latest, setLatest] = useState('');
  const mutation = useArchiveMutation(), isFile = kind === 'file';
  const adoptName = (name: string, type: string) => { setFileName(name); setFileType(type); };
  const save = (event: FormEvent) => {
    event.preventDefault(); if (pending) return;
    const input = resourceCreateSchema.safeParse({ title: isFile ? fileName.slice(0, 200) : title, category, description, tags, imageIds: images,
      ...(isFile ? { kind: 'file', fileName, fileType, localPath: path, folderId } : { kind: 'link', sourceUrl: url, siteName: site, linkIcon: icon }) });
    if (!input.success) { mutation.setError(input.error.issues[0]?.message ?? '请核对填写内容'); return; }
    void mutation.submit(`resources${entry ? `/${entry.id}` : ''}`, { ...input.data, ...(entry ? { expectedVersion: version } : {}) }, entry ? 'PATCH' : 'POST', onSaved);
  };
  let dialogTitle = isFile ? '登记本地资料' : '收藏一个链接'; if (entry) dialogTitle = isFile ? '编辑资料信息' : '编辑收藏链接';
  const options = workspace.tagsByKind?.[kind] ?? workspace.tags;
  return <ArchiveDialog title={dialogTitle} description={isFile ? '登记文件信息和路径；原文件留在你的电脑。' : '保存网站、内容说明和自己的分类。'} onClose={onClose} busy={mutation.busy}>
    <form noValidate onSubmit={save} className={styles.form}><fieldset disabled={mutation.busy} className={styles.formFields}>
      <ArchiveSection title={isFile ? '文件登记' : '网站与内容'}>
        {isFile && <LocalFileRegistration name={fileName} path={path} directories={workspace.localDirectories ?? []} onName={adoptName} onPath={setPath} disabled={mutation.busy} />}
        <div className={styles.formGrid}>
          <ArchiveField label={isFile ? '文件名' : '收藏标题'} wide><input autoFocus className={styles.input} aria-label={isFile ? '文件名' : '收藏标题'} value={isFile ? fileName : title} maxLength={isFile ? 255 : 200} placeholder={isFile ? '例如：高等数学复习提纲.pdf' : '例如：一个实用的数据可视化教程'} onChange={e => { if (isFile) adoptName(e.target.value, resourceFileType(e.target.value)); else setTitle(e.target.value); }} /></ArchiveField>
          {isFile ? <ArchiveField label="文件类型"><ArchiveCreateSelect label="文件类型" value={fileType} common={['pdf', 'docx', 'pptx', 'xlsx', 'txt', 'md', 'zip', 'png', 'jpg', 'other']} saved={workspace.fileTypes} maxLength={16} normalize={value => value.trim().toLowerCase()} onChange={setFileType} /></ArchiveField> : <><ArchiveField label="网址" wide><input className={styles.input} aria-label="网址" value={url} maxLength={2048} placeholder="https://…" onChange={e => setUrl(e.target.value)} onBlur={() => { if (!site.trim()) setSite(suggestedSiteName(url)); }} /></ArchiveField><ArchiveField label="网站名称"><input className={styles.input} aria-label="网站名称" value={site} maxLength={100} placeholder="输入网址后可自动识别，也可自行修改" onChange={e => setSite(e.target.value)} /></ArchiveField></>}
          <ArchiveField label="分类"><ArchiveCreateSelect label="分类" value={category} common={isFile ? fileCategories : linkCategories} saved={workspace.categories[kind]} onChange={setCategory} /></ArchiveField>
          {isFile && <ArchiveField label="存放文件夹" wide hint="站内归档位置，不会移动电脑里的文件。"><ArchiveSelect label="存放文件夹" value={folderId ?? 'root'} options={[{ value: 'root', label: '资料根目录' }, ...workspace.folders.map(folder => ({ value: folder.id, label: folderPath(workspace.folders, folder.id), group: '我的文件夹' }))]} onChange={value => setFolder(value === 'root' ? null : value)} /></ArchiveField>}
        </div>
        {!isFile && <div className={styles.linkIconChoice}><LinkMark url={url} category={category} selected={icon} /><ArchiveField label="无图片时的默认图标" hint="内置代表图标，不请求网站或第三方 Logo 服务。"><ArchiveSelect label="默认网站图标" value={icon} options={LINK_ICON_OPTIONS} onChange={value => setIcon(value as ResourceLinkIcon)} /></ArchiveField></div>}
      </ArchiveSection>
      <ArchiveSection title="说明与标签"><ArchiveField label={isFile ? '资料说明' : '收藏说明'}><textarea className={styles.textarea} aria-label={isFile ? '资料说明' : '收藏说明'} value={description} maxLength={5000} rows={3} placeholder={isFile ? '内容概要、适用课程或整理思路…' : '这个网站是什么？有哪些值得收藏的内容？'} onChange={e => setDescription(e.target.value)} /></ArchiveField><ArchiveField label="标签"><ArchiveTags value={tags} onChange={setTags} suggestions={options} /></ArchiveField></ArchiveSection>
      <ArchiveSection title="样例与展示"><ArchiveImages value={images} onChange={setImages} disabled={mutation.busy} onPending={setPending} /></ArchiveSection>
    </fieldset>{mutation.conflict && entry && <ConflictNotice onRefresh={async () => { const current = await archiveApi.resource(entry.id); setVersion(current.version); setLatest(`最新记录「${current.title}」· ${current.category}。表单仍是你的填写，请核对后再次保存。`); mutation.setConflict(false); mutation.setError(''); }} />}{latest && <p className={styles.conflict}>{latest}</p>}<FormActions busy={mutation.busy} pending={pending} onClose={onClose} label={entry ? '保存修改' : isFile ? '保存资料信息' : '保存收藏'} error={mutation.error} /></form>
  </ArchiveDialog>;
}
const templateText: Record<AchievementKind, { award: string; issuer: string; role: string; story: string }> = {
  competition: { award: '奖项 / 等级', issuer: '主办 / 颁发单位', role: '参赛角色 / 个人贡献', story: '竞赛过程与收获' },
  academic: { award: '发表 / 成果说明', issuer: '发表刊物 / 学术单位', role: '作者身份 / 研究贡献', story: '研究内容与成果意义' },
  practice: { award: '实践评价 / 结果', issuer: '实践组织 / 服务地点', role: '承担工作 / 实践岗位', story: '实践过程与收获' },
  volunteer: { award: '服务评价 / 纪念', issuer: '服务组织 / 活动单位', role: '服务内容 / 志愿岗位', story: '服务经历与感受' },
  certificate: { award: '资格名称 / 等级', issuer: '颁发机构', role: '资格用途 / 备注', story: '取得过程与应用' },
  honor: { award: '荣誉名称 / 等级', issuer: '授予单位', role: '个人贡献 / 获评原因', story: '荣誉背后的经历' },
  other: { award: '成果亮点', issuer: '相关单位', role: '承担角色 / 备注', story: '记录过程与意义' },
};
export function AchievementForm({ entry, workspace, onClose, onSaved }: { entry?: PersonalAchievement; workspace: ResourceWorkspace; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(entry?.title ?? ''), [category, setCategory] = useState(entry?.category ?? '竞赛获奖'), [kind, setKind] = useState<AchievementKind>(entry?.achievementKind ?? inferAchievementKind(entry?.category ?? '竞赛获奖')), [date, setDate] = useState(entry?.achievedOn ?? new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10));
  const [award, setAward] = useState(entry?.award ?? ''), [issuer, setIssuer] = useState(entry?.issuer ?? ''), [hours, setHours] = useState(entry?.volunteerMinutes == null ? '' : formatVolunteerHours(entry.volunteerMinutes)), [level, setLevel] = useState(entry?.level ?? ''), [role, setRole] = useState(entry?.role ?? ''), [reference, setReference] = useState(entry?.referenceCode ?? ''), [startedOn, setStarted] = useState(entry?.startedOn ?? ''), [validUntil, setValidUntil] = useState(entry?.validUntil ?? ''), [expiryEnabled, setExpiry] = useState(Boolean(entry?.validUntil));
  const [description, setDescription] = useState(entry?.description ?? ''), [tags, setTags] = useState(entry?.tags ?? []), [images, setImages] = useState(entry?.imageIds ?? []), [ids, setIds] = useState(entry?.resourceIds ?? []), [pending, setPending] = useState(false), [version, setVersion] = useState(entry?.version ?? 1), [latest, setLatest] = useState('');
  const mutation = useArchiveMutation(), labels = templateText[kind], period = kind === 'practice' || kind === 'volunteer', customCategory = !(ACHIEVEMENT_CATEGORIES as readonly string[]).includes(category) || kind !== inferAchievementKind(category);
  const chooseCategory = (value: string) => { setCategory(value); const saved = workspace.achievementCategories?.find(item => item.name === value); if ((ACHIEVEMENT_CATEGORIES as readonly string[]).includes(value)) setKind(inferAchievementKind(value)); else if (saved) setKind(saved.achievementKind); };
  const save = (event: FormEvent) => {
    event.preventDefault(); if (pending) return;
    const minutes = kind === 'volunteer' && hours.trim() ? parseVolunteerHours(hours) : null;
    if (kind === 'volunteer' && hours.trim() && minutes === null) { mutation.setError('志愿时长须能换算成整分钟，例如 1、1.5、2.25 小时'); return; }
    if (kind === 'certificate' && expiryEnabled && !validUntil) { mutation.setError('请选择证书到期日期，或改为「未记录有效期」'); return; }
    const input = achievementCreateSchema.safeParse({ title, category, achievementKind: kind, achievedOn: date, award, issuer, role,
      level: ['competition', 'honor'].includes(kind) ? level : '', referenceCode: ['certificate', 'academic'].includes(kind) ? reference : '', startedOn: period ? startedOn || null : null,
      validUntil: kind === 'certificate' && expiryEnabled ? validUntil || null : null, volunteerMinutes: minutes, description, tags, imageIds: images, resourceIds: ids });
    if (!input.success) { mutation.setError(input.error.issues[0]?.message ?? '请核对成果信息'); return; }
    void mutation.submit(`achievements${entry ? `/${entry.id}` : ''}`, { ...input.data, ...(entry ? { expectedVersion: version } : {}) }, entry ? 'PATCH' : 'POST', onSaved);
  };
  return <ArchiveDialog title={entry ? '编辑成果档案' : '记录一份成果'} description="类别可自定义；按适合的记录模板填写个人经历。" onClose={onClose} busy={mutation.busy}>
    <form noValidate onSubmit={save} className={styles.form}><fieldset disabled={mutation.busy} className={styles.formFields}>
      <ArchiveSection title="基本信息"><div className={styles.formGrid}>
        <ArchiveField label="成果名称" wide><input autoFocus className={styles.input} aria-label="成果名称" value={title} maxLength={200} placeholder="为这份成果起一个清晰的名称" onChange={e => setTitle(e.target.value)} /></ArchiveField>
        <ArchiveField label="成果类别"><ArchiveCreateSelect label="成果类别" value={category} common={ACHIEVEMENT_CATEGORIES} saved={workspace.categories.achievement ?? []} onChange={chooseCategory} /></ArchiveField>
        <ArchiveField label={period ? '取得 / 结束日期' : '取得日期'}><ArchiveDatePicker label="取得日期" value={date} min={period && startedOn ? startedOn : '2000-01-01'} onChange={setDate} /></ArchiveField>
        {customCategory && <ArchiveField label="记录模板" wide hint="自定义类别可以使用志愿、证书、实践等模板；类别名称不限制记录方式。"><ArchiveSelect label="记录模板" value={kind} options={ACHIEVEMENT_TEMPLATES} onChange={value => setKind(value as AchievementKind)} /></ArchiveField>}
      </div></ArchiveSection>
      <ArchiveSection title={`${ACHIEVEMENT_TEMPLATES.find(item => item.value === kind)?.label ?? '成果'}信息`}><div className={styles.formGrid}>
        {period && <ArchiveField label="开始日期 · 可选"><ArchiveDatePicker label="开始日期" value={startedOn} optional max={date} onChange={setStarted} /></ArchiveField>}
        {kind === 'volunteer' && <ArchiveField label="志愿时长 · 小时" hint="未填表示未记录；按整分钟保存，不代表学校认证。"><div className={styles.unitInput}><input aria-label="志愿时长" inputMode="decimal" value={hours} maxLength={8} placeholder="例如 12.5" onChange={e => setHours(e.target.value)} /><span>小时</span></div></ArchiveField>}
        <ArchiveField label={`${labels.award} · 可选`}><input className={styles.input} aria-label="奖项或等级" value={award} maxLength={200} onChange={e => setAward(e.target.value)} /></ArchiveField>
        <ArchiveField label={`${labels.issuer} · 可选`}><input className={styles.input} aria-label="颁发或组织单位" value={issuer} maxLength={200} onChange={e => setIssuer(e.target.value)} /></ArchiveField>
        {['competition', 'honor'].includes(kind) && <ArchiveField label="成果级别 · 可选"><ArchiveCreateSelect label="成果级别" value={level} common={['校级', '院级', '市级', '省级', '国家级', '国际级']} saved={level ? [level] : []} maxLength={80} allowClear onChange={setLevel} /></ArchiveField>}
        <ArchiveField label={`${labels.role} · 可选`}><input className={styles.input} aria-label="个人角色或贡献" value={role} maxLength={200} onChange={e => setRole(e.target.value)} /></ArchiveField>
        {['certificate', 'academic'].includes(kind) && <ArchiveField label={kind === 'certificate' ? '证书编号 · 可选' : 'DOI / 成果编号 · 可选'} wide><input className={styles.input} aria-label="证书或成果编号" value={reference} maxLength={160} onChange={e => setReference(e.target.value)} /></ArchiveField>}
        {kind === 'certificate' && <><ArchiveField label="有效期记录"><ArchiveSelect label="有效期记录" value={expiryEnabled ? 'dated' : 'unknown'} options={[{ value: 'unknown', label: '未记录有效期' }, { value: 'dated', label: '填写到期日期' }]} onChange={value => setExpiry(value === 'dated')} /></ArchiveField>{expiryEnabled && <ArchiveField label="有效期至"><ArchiveDatePicker label="证书到期日期" value={validUntil} min={date} onChange={setValidUntil} /></ArchiveField>}</>}
      </div></ArchiveSection>
      <ArchiveSection title="成果故事与标签"><ArchiveField label={labels.story}><textarea className={styles.textarea} aria-label="成果故事" value={description} maxLength={5000} rows={4} placeholder="参与过程、承担的工作与这份成果的意义…" onChange={e => setDescription(e.target.value)} /></ArchiveField><ArchiveField label="标签"><ArchiveTags value={tags} onChange={setTags} suggestions={workspace.tagsByKind?.achievement ?? workspace.tags} /></ArchiveField></ArchiveSection>
      <ArchiveSection title="关联已有资料" hint="直接勾选已登记资料；不复制或上传原文件。"><RelatedFilesPicker value={ids} onChange={setIds} disabled={mutation.busy} /></ArchiveSection>
      <ArchiveSection title="证书与纪念图片"><ArchiveImages value={images} onChange={setImages} onPending={setPending} disabled={mutation.busy} /></ArchiveSection>
    </fieldset>{mutation.conflict && entry && <ConflictNotice onRefresh={async () => { const current = await archiveApi.achievement(entry.id); setVersion(current.version); setLatest(`最新记录「${current.title}」· ${current.category}。当前表单仍是你的填写，请核对后再保存。`); mutation.setConflict(false); mutation.setError(''); }} />}{latest && <p className={styles.conflict}>{latest}</p>}<FormActions busy={mutation.busy} pending={pending} onClose={onClose} label={entry ? '保存修改' : '保存成果档案'} error={mutation.error} /></form>
  </ArchiveDialog>;
}
export function FolderForm({ folder, parentId = null, workspace, onClose, onSaved }: { folder?: ResourceFolder; parentId?: string | null; workspace: ResourceWorkspace; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(folder?.name ?? ''), [parent, setParent] = useState<string | null>(folder ? folder.parentId : parentId), [version, setVersion] = useState(folder?.version ?? 1), mutation = useArchiveMutation();
  const invalidParent = (candidate: ResourceFolder) => { const visited = new Set<string>(); let current: ResourceFolder | undefined = candidate; while (current && !visited.has(current.id)) { if (current.id === folder?.id) return true; visited.add(current.id); current = workspace.folders.find(item => item.id === current?.parentId); } return false; };
  const save = (e: FormEvent) => { e.preventDefault(); const parsed = resourceFolderCreateSchema.safeParse({ name, parentId: parent }); if (!parsed.success) { mutation.setError(parsed.error.issues[0]?.message ?? '请核对文件夹名称'); return; } void mutation.submit(`resource-folders${folder ? `/${folder.id}` : ''}`, { ...parsed.data, ...(folder ? { expectedVersion: version } : {}) }, folder ? 'PATCH' : 'POST', onSaved); };
  return <ArchiveDialog title={folder ? '编辑文件夹' : '新建文件夹'} description="仅管理站内目录，不移动本地文件。" onClose={onClose} busy={mutation.busy}><form noValidate className={styles.form} onSubmit={save}><fieldset disabled={mutation.busy} className={styles.formFields}><ArchiveSection title="目录设置"><ArchiveField label="文件夹名称"><input autoFocus className={styles.input} aria-label="文件夹名称" value={name} maxLength={60} placeholder="例如：大二课程、竞赛材料" onChange={e => setName(e.target.value)} /></ArchiveField><ArchiveField label="上级文件夹"><ArchiveSelect label="上级文件夹" value={parent ?? 'root'} options={[{ value: 'root', label: '资料目录（顶层）' }, ...workspace.folders.map(item => ({ value: item.id, label: folderPath(workspace.folders, item.id), disabled: invalidParent(item) }))]} onChange={value => setParent(value === 'root' ? null : value)} /></ArchiveField></ArchiveSection></fieldset>{mutation.conflict && folder && <ConflictNotice onRefresh={async () => { const current = (await archiveApi.workspace()).folders.find(item => item.id === folder.id); if (!current) throw new Error('文件夹已被删除'); setVersion(current.version); mutation.setConflict(false); mutation.setError('已读取最新版本，保留了你的填写，请核对后保存。'); }} />}<FormActions busy={mutation.busy} onClose={onClose} label={folder ? '保存文件夹' : '创建文件夹'} error={mutation.error} /></form></ArchiveDialog>;
}
export function DeleteArchiveForm({ path, title, version, isFile = false, isFolder = false, onClose, onSaved }: { path: string; title: string; version: number; isFile?: boolean; isFolder?: boolean; onClose: () => void; onSaved: () => void }) {
  const mutation = useArchiveMutation(); let description = '这条备案与无其他关联的展示图片将被删除，不能撤销。'; if (isFile) description = '只删除站内资料信息和无其他关联的展示图片，不会删除电脑里的原文件。'; if (isFolder) description = '只允许删除没有资料或子文件夹的站内目录，不会递归删除。';
  return <ArchiveDialog title={isFolder ? '删除空文件夹' : '删除这条记录？'} onClose={onClose} busy={mutation.busy}><form noValidate className={styles.form} onSubmit={e => { e.preventDefault(); void mutation.submit(path, { expectedVersion: version }, 'DELETE', onSaved); }}><div className={styles.deleteMessage}><strong>{title}</strong><p>{description}</p></div><FormActions busy={mutation.busy} onClose={onClose} label="确认删除" error={mutation.error} /></form></ArchiveDialog>;
}
