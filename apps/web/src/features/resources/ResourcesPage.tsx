import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ACHIEVEMENT_CATEGORIES, formatVolunteerHours, type PersonalAchievement, type PersonalResource, type ResourceFolder, type ResourceWorkspace } from '@orulink/shared';
import { academicDisplayText } from '@/features/academics/presentation';
import { IconCheck, IconClose, IconFolder, IconPlus, IconSearch } from '@/components/Icons';
import { useAuth } from '@/features/auth/auth-context';
import { useDataRefresh } from '@/lib/useDataRefresh';
import { archiveApi } from './api';
import { ArchiveSelect } from './controls';
import { AchievementForm, DeleteArchiveForm, FolderForm, ResourceForm, folderPath } from './forms';
import { AchievementCard, ArchiveDetail, ArchiveGlyph, ResourceCard } from './views';
import styles from './ResourcesPage.module.css';

type Tab = 'files' | 'achievements' | 'links';
type ArchiveRecord = PersonalResource | PersonalAchievement;
type Modal = { kind: 'resource'; resourceKind: 'file' | 'link'; entry?: PersonalResource } | { kind: 'achievement'; entry?: PersonalAchievement } | { kind: 'folder'; folder?: ResourceFolder; parentId?: string | null } | { kind: 'detail'; id: string; achievement: boolean } | { kind: 'delete'; path: string; title: string; version: number; isFile?: boolean; isFolder?: boolean; id: string };
const TABS = [{ id: 'files', label: '我的资料', icon: 'folder' }, { id: 'achievements', label: '成果档案', icon: 'honor' }, { id: 'links', label: '收藏链接', icon: 'link' }] as const;
export function ResourcesPage() { const { user } = useAuth(); return user ? <ResourceView key={user.id} /> : null; }
function ResourceView() {
  const {user}=useAuth();
  const [workspaceError,setWorkspaceError]=useState('');
  const [workspaceLoading,setWorkspaceLoading]=useState(true);
  const [params, setParams] = useSearchParams(); let tab: Tab = 'files'; if (params.get('tab') === 'achievements') tab = 'achievements'; if (params.get('tab') === 'links') tab = 'links'; const folderId = params.get('folder') ?? 'all';
  const [workspace, setWorkspace] = useState<ResourceWorkspace | null>(null), [items, setItems] = useState<ArchiveRecord[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [query, setQuery] = useState(params.get('q')??''), [q, setQ] = useState(params.get('q')??''), [category, setCategory] = useState(''), [tag, setTag] = useState(''), [fileType, setFileType] = useState(''), [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [cursor, setCursor] = useState<string | null>(null), [next, setNext] = useState<string | null>(null), [revision, setRevision] = useState(0), [modal, setModal] = useState<Modal | null>(null), [notice, setNotice] = useState('');
  useEffect(()=>{const id=params.get('resource');if(id)setModal({kind:'detail',id,achievement:false});},[params.get('resource')]);
  const closeDetail=()=>{setModal(null);setParams(previous=>{const next=new URLSearchParams(previous);next.delete('resource');return next;},{replace:true});};
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { const timer = setTimeout(() => { setQ(query.trim()); setCursor(null); }, 250); return () => clearTimeout(timer); }, [query]);
  useDataRefresh(user?.id??'',()=>{if(!modal){setCursor(null);setRevision(value=>value+1);}});
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer); }, [notice]);
  const dataError=error||workspaceError;
  useEffect(()=>{const controller=new AbortController();setWorkspaceLoading(true);setWorkspaceError('');void archiveApi.workspace(controller.signal).then(value=>{if(!controller.signal.aborted)setWorkspace(value);}).catch(cause=>{if(!controller.signal.aborted)setWorkspaceError(cause instanceof Error?cause.message:'归档目录读取失败');}).finally(()=>{if(!controller.signal.aborted)setWorkspaceLoading(false);});return()=>controller.abort();},[revision]);
  const listQuery = new URLSearchParams({ q, limit: '24', ...(category ? { category } : {}), ...(tag ? { tag } : {}), ...(cursor ? { cursor } : {}), ...(tab === 'files' ? { kind: 'file', ...(folderId !== 'all' ? { folderId } : {}), ...(fileType ? { fileType } : {}) } : {}), ...(tab === 'links' ? { kind: 'link' } : {}) }).toString();
  useEffect(() => {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(new DOMException('读取超时，请重试', 'TimeoutError')), 15000); setLoading(true); setError(''); if (!cursor) setItems([]);
    void (tab === 'achievements' ? archiveApi.achievements(new URLSearchParams(listQuery), controller.signal) : archiveApi.resources(new URLSearchParams(listQuery), controller.signal))
      .then(page => { if (!controller.signal.aborted) { setItems(old => cursor ? [...old, ...page.items.filter(item => !old.some(existing => existing.id === item.id))] : page.items); setNext(page.nextCursor); setLoading(false); } })
      .catch(cause => { if (!controller.signal.aborted || controller.signal.reason?.name === 'TimeoutError') { setError(cause instanceof Error ? cause.message : '归档读取失败'); setLoading(false); } }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [tab, listQuery, cursor, revision]);
  const changeTab = (value: Tab) => { setNotice(''); setCursor(null); setQuery(''); setQ(''); setCategory(''); setTag(''); setFileType(''); setParams(old => { const copy = new URLSearchParams(old); if (value === 'files') copy.delete('tab'); else copy.set('tab', value); return copy; }); };
  const chooseFolder = (id: string) => { setCursor(null); setParams(old => { const copy = new URLSearchParams(old); if (id === 'all') copy.delete('folder'); else copy.set('folder', id); return copy; }); };
  const newRecord = () => { if (tab === 'achievements') setModal({ kind: 'achievement' }); else setModal({ kind: 'resource', resourceKind: tab === 'files' ? 'file' : 'link' }); };
  const edit = (entry: ArchiveRecord) => setModal('kind' in entry ? { kind: 'resource', resourceKind: entry.kind, entry } : { kind: 'achievement', entry });
  const remove = (entry: ArchiveRecord) => setModal({ kind: 'delete', path: `${'kind' in entry ? 'resources' : 'achievements'}/${entry.id}`, title: entry.title, version: entry.version, isFile: 'kind' in entry && entry.kind === 'file', id: entry.id });
  const saved = (deleted = false) => {
    if (!alive.current) return;
    if (deleted && modal?.kind === 'delete' && modal.isFolder && modal.id === folderId) chooseFolder('all');
    let message = '已保存。';
    if (deleted) { message = '备案记录已删除。'; if (modal?.kind === 'delete' && modal.isFile) message = '资料信息已删除，电脑里的原文件不受影响。'; if (modal?.kind === 'delete' && modal.isFolder) message = '空文件夹已删除，不影响电脑中的实际目录。'; }
    setModal(null); setCursor(null); setRevision(value => value + 1); setNotice(message);
  };
  const currentFolder = workspace?.folders.find(folder => folder.id === folderId), folders = workspace?.folders ?? [];
  const clearFilters = () => { setQuery(''); setQ(''); setCategory(''); setTag(''); setFileType(''); setCursor(null); };
  const filtered = Boolean(q || category || tag || fileType), dataKind = tab === 'achievements' ? 'achievement' : tab === 'links' ? 'link' : 'file';
  const categories = dataKind === 'achievement' ? [...new Set([...ACHIEVEMENT_CATEGORIES, ...(workspace?.categories.achievement ?? [])])] : workspace?.categories[dataKind] ?? [];
  const tags = workspace?.tagsByKind?.[dataKind] ?? [];
  const dialogOpen = Boolean(modal);
  const tree = (parentId: string | null, depth = 0): React.ReactNode => folders.filter(folder => folder.parentId === parentId).map(folder => (
    <li key={folder.id}>
      <div className={`${styles.folderRow} ${folderId === folder.id ? styles.folderSelected : ''}`} style={{ paddingLeft: `${8 + depth * 12}px` }}>
        <button type="button" className={styles.folderName} title={folderPath(folders, folder.id)} aria-current={folderId === folder.id ? 'page' : undefined} disabled={dialogOpen} onClick={() => chooseFolder(folder.id)}><IconFolder size={18}/><span>{academicDisplayText(folder.name)}</span><small>{folder.fileCount}</small></button>
        <button type="button" className={styles.folderEdit} aria-label={`编辑文件夹${folder.name}`} disabled={dialogOpen} onClick={() => setModal({ kind: 'folder', folder })}><ArchiveGlyph kind="edit" size={16}/></button>
      </div>
      {folders.some(item => item.parentId === folder.id) && <ul>{tree(folder.id, depth + 1)}</ul>}
    </li>
  ));
  let actionLabel = '登记资料', placeholder = '搜索文件名、路径或说明', emptyTitle = '还没有登记资料'; if (tab === 'achievements') { actionLabel = '记录成果'; placeholder = '搜索成果、奖项或故事'; emptyTitle = '还没有成果记录'; } if (tab === 'links') { actionLabel = '收藏链接'; placeholder = '搜索网站、标题或内容'; emptyTitle = '还没有收藏链接'; } if (filtered) emptyTitle = '没有匹配的记录';
  return <div className={styles.page} data-resources-page data-archive-view={tab}>
    <section className={styles.shell} data-module-surface aria-label="资料与成果内容">
      <div className={styles.tabBar} data-module-toolbar>
        <nav className={styles.tabs} data-module-tabs="filled" aria-label="资料与成果模块">{TABS.map(item => {
          const count = item.id === 'achievements' ? workspace?.achievementCount : item.id === 'links' ? workspace?.linkCount : workspace?.fileCount;
          return <button type="button" key={item.id} aria-current={item.id === tab ? 'page' : undefined} aria-pressed={item.id === tab} disabled={dialogOpen} onClick={() => changeTab(item.id)}>{item.icon === 'folder' ? <IconFolder size={19}/> : <ArchiveGlyph kind={item.icon} size={19}/>}<span>{item.label}</span>{count !== undefined && <small>{count}</small>}</button>;
        })}</nav>
        <button type="button" className={styles.primaryButton} data-module-button="primary" disabled={!workspace || dialogOpen} onClick={newRecord}><IconPlus size={18}/><span>{actionLabel}</span></button>
      </div>
      <div className={`${styles.contentLayout} ${tab !== 'files' ? styles.fullWidth : ''}`}>
        {tab === 'files' && <aside className={styles.folderSidebar} aria-label="资料目录">
          <div className={styles.sidebarHeading}><strong>资料目录</strong><button type="button" className={styles.iconButton} aria-label="新建顶层文件夹" disabled={!workspace || dialogOpen} onClick={() => setModal({ kind: 'folder', parentId: null })}><IconPlus size={19}/></button></div>
          <button type="button" className={`${styles.folderScope} ${folderId === 'all' ? styles.folderSelected : ''}`} aria-current={folderId === 'all' ? 'page' : undefined} disabled={dialogOpen} onClick={() => chooseFolder('all')}><ArchiveGlyph kind="list" size={18}/><span>所有资料</span>{workspace && <small>{workspace.fileCount}</small>}</button>
          <ul className={styles.folderTree}>{tree(null)}</ul>
          {workspace && !folders.length && <p className={styles.treeEmpty}>暂无目录</p>}
          <button type="button" className={`${styles.folderScope} ${folderId === 'root' ? styles.folderSelected : ''}`} aria-current={folderId === 'root' ? 'page' : undefined} disabled={dialogOpen} onClick={() => chooseFolder('root')}><ArchiveGlyph kind="grid" size={18}/><span>未分类资料</span>{workspace && <small>{Math.max(0, workspace.fileCount - folders.reduce((sum, folder) => sum + folder.fileCount, 0))}</small>}</button>
          <button type="button" className={styles.newFolderLine} disabled={!workspace || dialogOpen} onClick={() => setModal({ kind: 'folder', parentId: currentFolder?.id ?? null })}><IconPlus size={17}/>新建文件夹</button>
          {currentFolder && <div className={styles.directoryActions}><button type="button" className={styles.dangerText} disabled={dialogOpen} onClick={() => setModal({ kind: 'delete', path: `resource-folders/${currentFolder.id}`, id: currentFolder.id, title: currentFolder.name, version: currentFolder.version, isFolder: true })}>删除空文件夹</button></div>}
        </aside>}
        <div className={styles.mainContent}>
          {notice && <p className={styles.notice} role="status"><IconCheck size={17}/><span>{notice}</span><button type="button" className={styles.iconButton} aria-label="关闭提示" onClick={() => setNotice('')}><IconClose size={16}/></button></p>}
          <>
            <div className={styles.filterBar} data-resource-toolbar data-module-control-bar>
              {tab === 'files' && <div className={styles.layoutToggle} role="group" aria-label="资料显示方式"><button type="button" aria-label="卡片视图" aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}><ArchiveGlyph kind="grid" size={19}/></button><button type="button" aria-label="列表视图" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><ArchiveGlyph kind="list" size={19}/></button></div>}
              <ArchiveSelect label="分类筛选" value={category} options={[{ value: '', label: '全部分类' }, ...categories.map(value => ({ value, label: value }))]} onChange={value => { setCategory(value); setCursor(null); }}/>
              <ArchiveSelect label="标签筛选" value={tag} options={[{ value: '', label: '全部标签' }, ...tags.map(value => ({ value, label: `#${value}` }))]} onChange={value => { setTag(value); setCursor(null); }}/>
              {tab === 'files' && <ArchiveSelect label="文件类型筛选" value={fileType} options={[{ value: '', label: '全部类型' }, ...(workspace?.fileTypes ?? []).map(value => ({ value, label: value.toUpperCase() }))]} onChange={value => { setFileType(value); setCursor(null); }}/>}
              {filtered && <button type="button" className={styles.textButton} onClick={clearFilters}>清除筛选</button>}
              <label className={styles.search} data-module-search><IconSearch size={18}/><input aria-label="搜索归档" placeholder={placeholder} value={query} maxLength={100} onChange={e => setQuery(e.target.value)}/></label>
            </div>
            {tab === 'achievements' && workspace && <div className={styles.honorStats}><span><b>{workspace.achievementCount}</b> 份成果</span>{workspace.volunteerMinutes > 0 && <span><b>{formatVolunteerHours(workspace.volunteerMinutes)}</b> 小时志愿服务</span>}</div>}
            {dataError && <div className={styles.loadError} role="alert"><strong>暂时无法读取归档</strong><p>{dataError}</p><button type="button" className={styles.secondaryButton} data-module-button="secondary" onClick={() => setRevision(value => value + 1)}>重试</button></div>}
            {(loading || !workspace && workspaceLoading) && !cursor ? <div className={styles.loading} role="status"><i/>正在读取你的归档…</div> : !dataError && <>
              {items.length && workspace ? <div className={`${tab === 'achievements' ? styles.achievementGrid : styles.resourceGrid} ${tab === 'files' && layout === 'list' ? styles.listView : ''}`} data-archive-grid>{items.map(entry => 'kind' in entry ? <ResourceCard key={entry.id} entry={entry} workspace={workspace} open={() => setModal({ kind: 'detail', id: entry.id, achievement: false })} edit={() => edit(entry)} remove={() => remove(entry)}/> : <AchievementCard key={entry.id} entry={entry} open={() => setModal({ kind: 'detail', id: entry.id, achievement: true })} edit={() => edit(entry)} remove={() => remove(entry)}/>)}</div> : <div className={styles.empty}><div className={styles.emptyIcon}>{tab === 'files' ? <ArchiveGlyph kind="list" size={34}/> : <ArchiveGlyph kind={tab === 'achievements' ? 'honor' : 'link'} size={34}/>}</div><h3>{emptyTitle}</h3><p>{filtered ? '换一个关键词或清除筛选试试。' : '添加资料、图片与标签，开始整理你的记录。'}</p><button type="button" className={styles.primaryButton} data-module-button="primary" disabled={!workspace} onClick={filtered ? clearFilters : newRecord}>{filtered ? '清除筛选' : actionLabel}<IconPlus size={17}/></button></div>}
              {next && <div className={styles.loadMore}><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={loading} onClick={() => setCursor(next)}>{loading ? '正在读取…' : '加载更多'}</button></div>}
            </>}
          </>
        </div>
      </div>
    </section>
    {workspace && modal?.kind === 'resource' && <ResourceForm key={modal.entry?.id ?? 'new'} entry={modal.entry} kind={modal.resourceKind} folderId={currentFolder?.id ?? null} workspace={workspace} onClose={() => setModal(null)} onSaved={() => saved()}/>}
    {workspace && modal?.kind === 'achievement' && <AchievementForm key={modal.entry?.id ?? 'new'} entry={modal.entry} workspace={workspace} onClose={() => setModal(null)} onSaved={() => saved()}/>}
    {workspace && modal?.kind === 'folder' && <FolderForm key={modal.folder?.id ?? 'new'} folder={modal.folder} parentId={modal.parentId} workspace={workspace} onClose={() => setModal(null)} onSaved={() => saved()}/>}
    {workspace && modal?.kind === 'detail' && <ArchiveDetail key={modal.id} id={modal.id} achievement={modal.achievement} workspace={workspace} onClose={closeDetail} onEdit={edit} onDelete={remove} onRelated={entry => setModal({ kind: 'detail', id: entry.id, achievement: false })}/>}
    {modal?.kind === 'delete' && <DeleteArchiveForm path={modal.path} title={modal.title} version={modal.version} isFile={modal.isFile} isFolder={modal.isFolder} onClose={() => setModal(null)} onSaved={() => saved(true)}/>}
  </div>;
}
