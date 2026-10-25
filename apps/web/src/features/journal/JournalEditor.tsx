import { useEffect, useRef, useState } from 'react';
import {
  JOURNAL_COMMON_TAGS, JOURNAL_WEATHER, journalCreateSchema, journalTime, type JournalEntry, type JournalInput, type JournalVersion,
} from '@orulink/shared';
import { IconCheck, IconPlus } from '@/components/Icons';
import { ApiRequestError } from '@/lib/http';
import { journalApi, journalKey, uploadJournalImage } from './api';
import { entryInput, journalDraftKey, journalDraftEpoch, readJournalDraft, removeJournalDraft, saveJournalDraft, type StoredJournalDraft } from './drafts';
import { JournalDialog } from './JournalDialog';
import { JournalMarkdown, PrivateJournalImage } from './Markdown';
import { JournalDatePicker, JournalSelect, JournalTimePicker, JournalWeather } from './JournalControls';
import { JournalMoodPicker } from './JournalMoodPicker';
import styles from './JournalPage.module.css';

const templates = {
  blank: '',
  campus: '## 今天发生了什么\n\n\n## 值得记住的瞬间\n\n\n## 明天的小目标\n\n- [ ] ',
  gratitude: '## 今天的三件小确幸\n\n1. \n2. \n3. \n\n## 想对自己说\n\n',
  review: '## 本周的收获\n\n\n## 遇到的挑战\n\n\n## 下周想做\n\n- [ ] ',
  learning: '## 今天学到了什么\n\n\n## 用自己的话解释\n\n\n| 知识点 | 我的理解 |\n| --- | --- |\n|  |  |\n\n## 还想探索\n\n- [ ] ',
  travel: '## 今天去了哪里\n\n\n## 途中遇见\n\n\n> 最想留住的一句话\n\n## 下次再来\n\n- [ ] ',
};
interface Props {
  ownerId: string; entry: JournalEntry | null; kind: 'diary' | 'note'; date: string; initialTag?: string;
  suggestions: string[]; knownMoods: string[]; onClose: () => void; onSaved: (entry: JournalEntry) => void;
}
export function JournalEditor({ ownerId, entry, kind, date, initialTag, suggestions, knownMoods, onClose, onSaved }: Props) {
  const key = journalDraftKey(ownerId, entry?.id ?? `new:${kind}`);
  const [recovered, setRecovered] = useState(() => readJournalDraft(key));
  const [original] = useState<JournalInput>(() => entry ? entryInput(entry) : { kind, journalDate: date, title: '', content: '', format: 'markdown',
    localTime: journalTime(), location: null, weather: null, mood: null, tags: initialTag ? [initialTag] : [], mediaIds: [], coverMediaId: null });
  const [input, setInput] = useState<JournalInput>(recovered?.input ?? original);
  const [target, setTarget] = useState(recovered?.baseVersion === null ? null : entry);
  const [baseVersion, setBaseVersion] = useState<number | null>(recovered ? recovered.baseVersion : entry?.version ?? null);
  const request = useRef<StoredJournalDraft['request']>(recovered?.request ?? null);
  const [mode, setMode] = useState<'edit' | 'split' | 'preview'>('edit');
  const [help, setHelp] = useState(false);
  const [confirmation, setConfirmation] = useState<{ text: string; accept: () => void } | null>(null);
  const [busy, setBusy] = useState(false); const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(''); const [draftStored, setDraftStored] = useState(true); const [tagText, setTagText] = useState('');
  const [conflict, setConflict] = useState<JournalEntry | null>(null);
  const [history, setHistory] = useState<JournalVersion[] | null>(null); const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false); const [selectedVersion, setSelectedVersion] = useState<JournalVersion | null>(null);
  const area = useRef<HTMLTextAreaElement>(null); const fileInput = useRef<HTMLInputElement>(null);
  const lifetime = useRef(new AbortController());
  const epoch = useRef(journalDraftEpoch()); const completed = useRef(false);
  const dirty = JSON.stringify(input) !== JSON.stringify(original);
  const latest = useRef({ input, baseVersion, dirty }); latest.current = { input, baseVersion, dirty };
  const disabled = busy || uploading;
  const persist = (draft = input) => saveJournalDraft(key, { input: draft, baseVersion, updatedAt: Date.now(), request: request.current }, epoch.current);
  useEffect(() => {
    lifetime.current = new AbortController();
    return () => {
      lifetime.current.abort();
      if (!completed.current && latest.current.dirty) saveJournalDraft(key, { input: latest.current.input, baseVersion: latest.current.baseVersion, updatedAt: Date.now(), request: request.current }, epoch.current);
    };
  }, [key]);
  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(() => setDraftStored(saveJournalDraft(key, { input, baseVersion, updatedAt: Date.now(), request: request.current }, epoch.current)), 300);
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    return () => { clearTimeout(timer); window.removeEventListener('beforeunload', guard); };
  }, [input, key, baseVersion, dirty]);
  const change = <K extends keyof JournalInput>(field: K, value: JournalInput[K]) => { setInput(current => ({ ...current, [field]: value })); setError(''); };
  function close() {
    if (disabled) { setError('正在保存或上传，请稍等后再关闭'); return; }
    if (dirty && !persist()) { setConfirmation({ text: '浏览器无法保留草稿，关闭后未保存内容会丢失。仍然关闭？', accept: onClose }); return; }
    onClose();
  }
  function addTag(value: string) {
    const tag = value.trim();
    if (!tag) return;
    if (tag.length > 50 || input.tags.length >= 20) { setError('标签最多 50 字，每篇最多 20 个'); return; }
    if (!input.tags.includes(tag)) change('tags', [...input.tags, tag]);
    setTagText('');
  }
  function insert(before: string, after = '') {
    const textarea = area.current; const start = textarea?.selectionStart ?? input.content.length; const end = textarea?.selectionEnd ?? start;
    const text = input.content.slice(0, start) + before + input.content.slice(start, end) + after + input.content.slice(end);
    if (text.length > 20000) { setError('正文最多 20000 字'); return; }
    change('content', text);
    requestAnimationFrame(() => { textarea?.focus(); textarea?.setSelectionRange(start + before.length, end + before.length); });
  }
  async function upload(files: FileList | File[]) {
    if (disabled) return;
    const selected = Array.from(files);
    if (input.mediaIds.length + selected.length > 20) { setError('每篇最多 20 张图片'); return; }
    setUploading(true); setError('');
    try {
      for (const file of selected) {
        const id = await uploadJournalImage(file, AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(25000)]));
        if (lifetime.current.signal.aborted) return;
        setInput(current => ({ ...current, mediaIds: [...current.mediaIds, id], coverMediaId: current.coverMediaId ?? id }));
      }
    } catch (cause) { if (!lifetime.current.signal.aborted) setError(cause instanceof Error ? cause.message : '图片上传失败，已上传的图片仍保留'); }
    finally { if (!lifetime.current.signal.aborted) setUploading(false); if (fileInput.current) fileInput.current.value = ''; }
  }
  function removeImage(id: string) {
    setInput(current => ({ ...current, mediaIds: current.mediaIds.filter(item => item !== id),
      coverMediaId: current.coverMediaId === id ? current.mediaIds.find(item => item !== id) ?? null : current.coverMediaId,
      content: current.content.replace(new RegExp(`!\\[[^\\]]*\\]\\(/api/v1/journal-media/${id}/content(?:\\s+"[^"]*")?\\)`, 'g'), '') }));
  }
  async function save() {
    if (disabled) return;
    const result = journalCreateSchema.safeParse(input);
    if (!result.success) { setError(result.error.issues[0]?.message ?? '请检查内容'); return; }
    const version = target ? baseVersion ?? target.version : null;
    const fingerprint = JSON.stringify([target?.id ?? null, version, result.data]);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: journalKey(), targetId: target?.id ?? null, version };
    setDraftStored(persist(result.data)); setBusy(true); setError('');
    try {
      const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(20000)]);
      const saved = target ? await journalApi.update(target.id, result.data, version as number, request.current.key, signal)
        : await journalApi.create(result.data, request.current.key, signal);
      if (lifetime.current.signal.aborted) return;
      completed.current = true; removeJournalDraft(key); onSaved(saved);
    } catch (cause) {
      if (lifetime.current.signal.aborted) return;
      if (cause instanceof ApiRequestError && cause.code === 'VERSION_CONFLICT' && target) {
        try { setConflict(await journalApi.get(target.id, AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(10000)]))); }
        catch { /* Keep the local draft even when the latest version cannot be fetched. */ }
      }
      setError(cause instanceof Error ? cause.message : '保存失败，草稿仍保留');
    } finally { if (!lifetime.current.signal.aborted) setBusy(false); }
  }
  async function loadHistory(cursor?: string) {
    if (!target || historyBusy) return;
    setHistoryBusy(true);
    try {
      const page = await journalApi.versions(target.id, cursor, AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(10000)]));
      if (lifetime.current.signal.aborted) return;
      setHistory(current => cursor ? [...current ?? [], ...page.items] : page.items); setHistoryCursor(page.nextCursor);
    } catch (cause) { if (!lifetime.current.signal.aborted) setError(cause instanceof Error ? cause.message : '版本记录读取失败'); }
    finally { if (!lifetime.current.signal.aborted) setHistoryBusy(false); }
  }
  const tagSuggestions = [...new Set([...suggestions, ...JOURNAL_COMMON_TAGS])].slice(0, 12);
  const applyTemplate = (value: string) => {
    const apply = () => change('content', templates[value as keyof typeof templates]);
    if (input.content.trim()) setConfirmation({ text: '应用模板会替换当前正文，是否继续？', accept: apply }); else apply();
  };
  return <JournalDialog title={target ? '编辑记录' : kind === 'note' ? '写一条随手记' : '写日记'} onClose={close} wide editor>
    <form className={styles.editorForm} onSubmit={event => { event.preventDefault(); void save(); }} onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void save(); }
    }}>
      {recovered ? <div className={styles.notice} role="status">已恢复此账号在本标签页的未提交草稿。
        <button type="button" disabled={disabled} onClick={() => {
          setConfirmation({ text: '丢弃这份草稿并载入已保存内容？', accept: () => { removeJournalDraft(key); setInput(original); setTarget(entry); setBaseVersion(entry?.version ?? null); request.current = null; setRecovered(null); } });
        }}>丢弃草稿</button></div> : null}
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      {conflict ? <section className={styles.conflict} aria-label="版本冲突处理">
        <strong>服务器已有版本 v{conflict.version}，当前草稿仍完整保留。</strong>
        <details><summary>查看服务器内容</summary><h3>{conflict.title || '无标题记录'}</h3><JournalMarkdown content={conflict.content} mediaIds={conflict.mediaIds} /></details>
        <div className={styles.actions}><button type="button" disabled={disabled} onClick={() => {
          setConfirmation({ text: '载入服务器版本会替换当前编辑内容。是否继续？', accept: () => { setInput(entryInput(conflict)); setTarget(conflict); setBaseVersion(conflict.version); setConflict(null); request.current = null; setError(''); } });
        }}>载入服务器版本</button><button type="button" disabled={disabled} onClick={() => { setTarget(null); setBaseVersion(null); setConflict(null); request.current = null; setError('已保留你的内容，再点保存即可另存为新记录'); }}>草稿另存为新记录</button></div>
      </section> : null}
      <fieldset disabled={disabled} className={styles.editorFields}>
        <div className={styles.writingPane}>
        <label className={styles.titleField}>标题<input value={input.title} onChange={event => change('title', event.target.value)} maxLength={200} placeholder={input.kind === 'note' ? '可不填，直接记下此刻的想法' : '给今天起个名字…'} /></label>
        <div className={styles.editorToolbar}>
          <div className={styles.actions} aria-label="Markdown 格式工具">
            <button type="button" aria-label="插入标题" onClick={() => insert('\n## ')}>H2</button>
            <button type="button" aria-label="加粗" onClick={() => insert('**', '**')}><b>B</b></button>
            <button type="button" aria-label="斜体" onClick={() => insert('*', '*')}><i>I</i></button>
            <button type="button" onClick={() => insert('\n- ')}>列表</button>
            <button type="button" onClick={() => insert('\n- [ ] ')}>待办</button>
            <button type="button" onClick={() => insert('\n> ')}>引用</button>
            <button type="button" onClick={() => insert('[', '](https://)')}>链接</button>
            <button type="button" onClick={() => insert('\n```\n', '\n```\n')}>代码</button>
            <button type="button" onClick={() => insert('\n| 标题 | 内容 |\n| --- | --- |\n|  |  |\n')}>表格</button>
            <button type="button" onClick={() => insert('\n\n---\n\n')}>分隔线</button>
            <button type="button" aria-label="删除线" onClick={() => insert('~~', '~~')}><s>S</s></button>
          </div>
          <div className={styles.templateSelect}><JournalSelect label="日记模板" value="" placeholder="应用模板" options={[{ value: 'campus', label: '校园日常' }, { value: 'gratitude', label: '小确幸' }, { value: 'review', label: '每周回顾' }, { value: 'learning', label: '学习笔记' }, { value: 'travel', label: '旅行见闻' }]} onChange={applyTemplate} /></div>
        </div>
        <div className={styles.editMode} role="group" aria-label="编辑显示模式">{(['edit', 'split', 'preview'] as const).map(value => <button type="button" key={value} aria-pressed={mode === value} onClick={() => setMode(value)}>{value === 'edit' ? '编辑' : value === 'split' ? '分屏' : '预览'}</button>)}<button type="button" aria-pressed={help} onClick={() => setHelp(v => !v)}>语法帮助</button><span>{input.content.length.toLocaleString()} / 20,000 字</span></div>
        {help ? <div className={styles.markdownHelp}><span>**加粗** · *斜体* · ~~删除线~~</span><span>## 标题 · &gt; 引用 · - [ ] 待办</span><span>Ctrl / ⌘ + B 加粗 · I 斜体 · K 链接 · Enter 保存</span></div> : null}
        <div className={`${styles.editorBody} ${mode === 'split' ? styles.splitEditor : ''}`}>
          {mode !== 'preview' ? <label className={styles.contentField}><span className="sr-only">日记正文</span><textarea ref={area} value={input.content} maxLength={20000} aria-label="日记正文" placeholder="写下今天的故事，支持 Markdown。也可以粘贴或拖入图片…" onChange={event => change('content', event.target.value)}
            onKeyDown={event => { if (event.ctrlKey || event.metaKey) { const key = event.key.toLowerCase(); if (['b', 'i', 'k'].includes(key)) { event.preventDefault(); if (key === 'b') insert('**', '**'); else if (key === 'i') insert('*', '*'); else insert('[', '](https://)'); } } }}
            onPaste={event => { if (event.clipboardData.files.length) { event.preventDefault(); void upload(event.clipboardData.files); } }}
            onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
            onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void upload(event.dataTransfer.files); } }} /></label> : null}
          {mode !== 'edit' ? <section className={styles.preview} aria-label="Markdown 预览">{input.content ? <JournalMarkdown content={input.content} mediaIds={input.mediaIds} /> : <p className={styles.muted}>写下内容后，在这里看到预览。</p>}</section> : null}
        </div>
        </div>
        <aside className={styles.editorAside} aria-label="记录信息、标签与图片">
        <div className={styles.metadataFields}>
          <div className={styles.kindField}><span>记录类型</span><div className={styles.segment} data-module-tabs="filled" role="group" aria-label="记录类型">{(['diary', 'note'] as const).map(value => <button type="button" key={value} aria-pressed={input.kind === value} onClick={() => change('kind', value)}>{value === 'diary' ? '日记' : '随手记'}</button>)}</div></div>
          <div className={`${styles.customField} ${styles.editorDateField}`}><span>日期</span><JournalDatePicker value={input.journalDate} onChange={value => change('journalDate', value)} /></div>
          <div className={`${styles.customField} ${styles.editorTimeField}`}><span>时间</span><JournalTimePicker value={input.localTime} onChange={value => change('localTime', value)} /></div>
          <JournalMoodPicker value={input.mood} knownMoods={knownMoods} onChange={value => change('mood', value)} />
          <label>地点<input value={input.location ?? ''} aria-label="地点" maxLength={120} placeholder="在哪里？（可选）" onChange={event => change('location', event.target.value || null)} /></label>
          <div className={styles.customField}><span>天气</span><JournalWeather value={input.weather} options={JOURNAL_WEATHER} onChange={value => change('weather', value)} /></div>
        </div>
        <section className={styles.tagEditor} aria-label="日记标签">
          <div className={styles.sectionHeading}><h3>标签 <span>{input.tags.length}/20</span></h3></div>
          <div className={styles.tags}>{input.tags.map(tag => <button key={tag} type="button" title={`移除标签 ${tag}`} onClick={() => change('tags', input.tags.filter(item => item !== tag))}>{tag} ×</button>)}</div>
          <div className={styles.tagInput}><input value={tagText} onChange={event => setTagText(event.target.value)} maxLength={50} aria-label="自定义标签" placeholder="输入自定义标签，回车添加" onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addTag(tagText); } }} /><button type="button" onClick={() => addTag(tagText)}>添加标签</button></div>
          <div className={styles.suggestions}>{tagSuggestions.map(tag => <button key={tag} type="button" aria-pressed={input.tags.includes(tag)} onClick={() => input.tags.includes(tag) ? change('tags', input.tags.filter(item => item !== tag)) : addTag(tag)}>{input.tags.includes(tag) ? <IconCheck size={13} /> : <IconPlus size={13} />}{tag}</button>)}</div>
        </section>
        <section className={styles.uploadSection} aria-label="日记图片">
          <div className={styles.sectionHeading}><h3>图片 <span>{input.mediaIds.length}/20</span></h3><button type="button" className={styles.secondary} data-module-button="secondary" onClick={() => fileInput.current?.click()}><IconPlus size={16} />上传图片</button></div>
          <p className={styles.hint}>JPEG / PNG / WebP，每张不超过 8 MB；仅本人可见，自动移除照片定位信息。</p>
          <input ref={fileInput} type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" multiple aria-label="选择日记图片" onChange={event => { if (event.target.files) void upload(event.target.files); }} />
          <div className={styles.attachmentGrid}>{input.mediaIds.map((id, index) => <div className={styles.attachment} key={id}>
            <PrivateJournalImage id={id} alt={`日记图片 ${index + 1}`} />
            <div className={styles.attachmentActions}><button type="button" aria-pressed={input.coverMediaId === id} onClick={() => change('coverMediaId', input.coverMediaId === id ? null : id)}>{input.coverMediaId === id ? '✓ 封面' : '设为封面'}</button><button type="button" onClick={() => insert(`\n![图片 ${index + 1}](/api/v1/journal-media/${id}/content)\n`)}>插入正文</button><button type="button" onClick={() => removeImage(id)}>移除</button></div>
          </div>)}</div>
        </section>
        </aside>
      </fieldset>
      {uploading ? <p className={styles.notice} role="status">正在上传并校验图片…</p> : null}
      {target ? <section className={styles.history}>
        <button type="button" disabled={disabled || historyBusy} onClick={() => { if (history) { setHistory(null); setSelectedVersion(null); } else void loadHistory(); }}>{historyBusy ? '读取中…' : history ? '收起历史版本' : '查看历史版本'}</button>
        {history ? <><div className={styles.versionList}>{history.map(version => <button key={version.id} type="button" aria-pressed={selectedVersion?.id === version.id} onClick={() => setSelectedVersion(version)}>v{version.version} · {new Date(version.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</button>)}</div>{historyCursor ? <button type="button" disabled={historyBusy} onClick={() => void loadHistory(historyCursor)}>更多版本</button> : null}</> : null}
        {selectedVersion ? <div className={styles.versionPreview}><h3>{selectedVersion.title || '无标题记录'}</h3><JournalMarkdown content={selectedVersion.content} mediaIds={selectedVersion.snapshot.mediaIds} /><button type="button" className={styles.secondary} data-module-button="secondary" disabled={disabled} onClick={() => { setInput(selectedVersion.snapshot); setSelectedVersion(null); setError('历史版本已载入编辑器；点击保存后才会生成新版本'); }}>将此版本载入编辑器</button></div> : null}
      </section> : null}
      <footer className={styles.editorFooter}><span role="status">{busy ? '正在保存到账号…' : !draftStored ? '浏览器草稿保存失败，请先保存到账号' : dirty ? '草稿自动保留在本标签页 · 尚未提交' : target ? `已保存版本 v${target.version}` : '保存后即可在其他设备查看'}</span><div className={styles.actions}><button type="button" className={styles.secondary} data-module-button="secondary" disabled={disabled} onClick={close}>{dirty ? '保留草稿并关闭' : '关闭'}</button><button type="submit" className={styles.primary} data-module-button="primary" disabled={disabled}>{busy ? '保存中…' : '保存记录'}</button></div></footer>
    </form>
    {confirmation ? <JournalDialog title="确认操作" onClose={() => setConfirmation(null)}><div className={styles.confirmation}><p>{confirmation.text}</p><div className={styles.actions}><button type="button" className={styles.secondary} data-module-button="secondary" onClick={() => setConfirmation(null)}>取消</button><button type="button" className={styles.primary} data-module-button="primary" onClick={() => { const accept = confirmation.accept; setConfirmation(null); accept(); }}>确认</button></div></div></JournalDialog> : null}
  </JournalDialog>;
}
