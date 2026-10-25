import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { joinResourcePath, normalizeResourcePath, resourceFileType, resourceLocalPathSchema, resourcePathDirectory, resourcePathName } from '@orulink/shared';
import { IconCheck, IconFolder, IconPlus } from '@/components/Icons';
import { ArchiveSelect, ArchiveField } from './controls';
import styles from './ResourcesPage.module.css';

export function LocalFileRegistration({ name, path, directories, onName, onPath, disabled = false }: { name: string; path: string; directories: string[]; onName: (name: string, type: string) => void; onPath: (path: string) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null), alive = useRef(true), [dragging, setDragging] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState(''), [directory, setDirectory] = useState(resourcePathDirectory(path)), [clipboardBusy, setClipboardBusy] = useState(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const adoptPath = (text: string) => {
    const normalized = normalizeResourcePath(text), parsed = resourceLocalPathSchema.safeParse(normalized);
    if (!parsed.success) { setError('这不是完整本地文件路径，请使用系统「复制为路径」；fakepath 和目录内相对路径不能登记。'); return false; }
    const fileName = resourcePathName(parsed.data); if (!fileName || fileName.length > 255 || /[\\/]$/.test(parsed.data) || ['.', '..'].includes(fileName)) { setError('请粘贴包含文件名的完整路径，而不是目录地址。'); return false; }
    onName(fileName, resourceFileType(fileName)); onPath(parsed.data); setDirectory(resourcePathDirectory(parsed.data)); setError(''); setNotice('已从路径识别文件名与类型；仅登记信息，不读取原文件。'); return true;
  };
  const adoptFile = (file: File, clearPath = true) => {
    onName(file.name, resourceFileType(file.name)); if (clearPath) onPath(''); setError('');
    const relative = file.webkitRelativePath;
    setNotice(relative ? `已识别 ${file.name}。目录内位置「${relative}」不是电脑的绝对路径，请补充完整路径。` : '已识别文件名与类型。浏览器未提供真实完整路径，可粘贴路径或选择下方已登记目录拼接。');
  };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault(); event.stopPropagation(); setDragging(false); if (disabled) return;
    const file = event.dataTransfer.files[0], text = event.dataTransfer.getData('text/plain') || event.dataTransfer.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#')) || '';
    const result = resourceLocalPathSchema.safeParse(normalizeResourcePath(text));
    if (text && result.success) {
      if (file && resourcePathName(result.data).toLocaleLowerCase() !== file.name.toLocaleLowerCase()) { adoptFile(file); setError('拖入的路径与文件名不同，请核对后手动填写路径。'); return; }
      adoptPath(text); return;
    }
    if (file) adoptFile(file); else { setError('请拖入一个文件，或系统复制出的完整文件路径。'); }
  };
  const paste = (event: ClipboardEvent<HTMLInputElement>) => { const text = event.clipboardData.getData('text'); if (resourceLocalPathSchema.safeParse(normalizeResourcePath(text)).success) { event.preventDefault(); adoptPath(text); } };
  const readClipboard = async () => {
    if (clipboardBusy) return; setClipboardBusy(true); setError(''); let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!navigator.clipboard?.readText) throw new Error('剪贴板读取不可用');
      const text = await Promise.race([navigator.clipboard.readText(), new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('读取超时')), 4000); })]);
      if (alive.current) adoptPath(text);
    } catch { if (alive.current) setError('浏览器未允许读取剪贴板，请直接在路径框按 Ctrl+V / ⌘V 粘贴。'); }
    finally { if (timeout) clearTimeout(timeout); if (alive.current) setClipboardBusy(false); }
  };
  const assemble = (base: string) => {
    if (!name.trim()) { setError('先选择文件或填写文件名，再拼接本地目录。'); return; }
    const result = resourceLocalPathSchema.safeParse(joinResourcePath(base, name.trim()));
    if (!result.success) { setError('请填写完整本地目录，例如 D:\\学习资料，不能用相对目录或 fakepath。'); return; }
    onPath(result.data); setDirectory(base); setError(''); setNotice('已按你选择的目录拼接路径，请核对实际位置；未检查文件是否存在。');
  };
  return <div className={styles.localRegistration}>
    <div className={`${styles.fileDrop} ${dragging ? styles.dropActive : ''}`} role="group" aria-label="拖入本地文件或路径" onDragOver={e => { e.preventDefault(); if (!disabled) { e.dataTransfer.dropEffect = 'copy'; setDragging(true); } }} onDragLeave={e => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(false); }} onDrop={drop}>
      <span className={styles.dropIcon}><IconFolder size={26} /></span><div><strong>拖入文件或完整路径</strong><p>自动识别名称与类型，不上传原文件。</p></div><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={disabled} onClick={() => input.current?.click()}>选择文件信息</button><input ref={input} type="file" hidden disabled={disabled} aria-label="选择本地文件信息" onChange={e => { const file = e.target.files?.[0]; if (file) adoptFile(file); e.target.value = ''; }} />
    </div>
    <ArchiveField label="完整本地路径" hint="浏览器通常无法获知绝对路径。可用系统「复制为路径」粘贴；引号和 file: URI 会自动整理。"><div className={styles.pathEntry}><input className={`${styles.input} ${styles.pathInput}`} disabled={disabled} aria-label="完整本地路径" value={path} maxLength={2048} placeholder={'D:\\学习资料\\报告.pdf'} onPaste={paste} onChange={e => { onPath(e.target.value); setError(''); setNotice(''); }} onBlur={() => { const parsed = resourceLocalPathSchema.safeParse(path); if (parsed.success) { onPath(parsed.data); if (!name.trim()) onName(resourcePathName(parsed.data), resourceFileType(resourcePathName(parsed.data))); } }} /><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={disabled || clipboardBusy} onClick={() => void readClipboard()}>{clipboardBusy ? '读取中…' : '粘贴路径'}</button></div></ArchiveField>
    {directories.length > 0 && <ArchiveField label="已登记本地目录 · 一键拼接"><ArchiveSelect disabled={disabled} label="已登记本地目录" value={directories.includes(directory) ? directory : ''} options={[{ value: '', label: '选择一个已登记目录' }, ...directories.map(value => ({ value, label: value }))]} onChange={value => { if (value) assemble(value); }} /></ArchiveField>}
    <details className={styles.pathAssist}><summary><IconPlus size={15} />手动指定目录，按文件名拼接</summary><div className={styles.pathEntry}><input className={styles.input} disabled={disabled} aria-label="用于拼接的本地目录" value={directory} maxLength={2048} placeholder={'D:\\学习资料'} onChange={e => setDirectory(e.target.value)} /><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={disabled} onClick={() => assemble(directory)}>拼接路径</button></div></details>
    {notice && <p className={styles.pathNotice} role="status"><IconCheck size={15} />{notice}</p>}{error && <p className={styles.fieldError} role="alert">{error}</p>}
  </div>;
}
