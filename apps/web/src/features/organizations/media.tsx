import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { IconPlus, IconClose, IconCheck } from '@/components/Icons';
import { OrganizationImage } from './branding';
import { uploadOrganizationImage, type OrganizationImageTask } from './api';
import { useOrganizationClient } from './context';
import styles from './OrganizationsPage.module.css';
export type OrganizationUploadState = 'idle' | 'uploading' | 'failed';
export const OrganizationImageUploadContext = createContext<((id: string, state: OrganizationUploadState) => void) | null>(null);

export function OrganizationImagePicker({ label, purpose, organizationId, value, onChange, disabled = false }: { label: string; purpose: OrganizationImageTask['purpose']; organizationId: string | null; value: string | null; onChange: (id: string | null) => void; disabled?: boolean }) {
  const client = useOrganizationClient(), reportUpload = useContext(OrganizationImageUploadContext), id = useId();
  const input = useRef<HTMLInputElement>(null), task = useRef<OrganizationImageTask | null>(null), lifetime = useRef(new AbortController()), lock = useRef(false);
  const [pending, setPending] = useState(false), [error, setError] = useState(''), [preview, setPreview] = useState(''), [uploaded, setUploaded] = useState(false);
  useEffect(() => { lifetime.current = new AbortController(); return () => lifetime.current.abort(); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  useEffect(() => { reportUpload?.(id, pending ? 'uploading' : error ? 'failed' : 'idle'); }, [id, pending, error, reportUpload]);
  useEffect(() => () => reportUpload?.(id, 'idle'), [id, reportUpload]);
  const discard = () => { task.current = null; setPreview(''); setError(''); setUploaded(false); };
  const upload = async () => {
    if (!task.current || lock.current) return;
    lock.current = true; setPending(true); setError(''); setUploaded(false);
    const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(20000)]);
    try {
      const imageId = await uploadOrganizationImage(task.current, signal, client);
      if (!signal.aborted) { onChange(imageId); task.current = null; setPreview(''); setUploaded(true); }
    } catch (cause) {
      if (!lifetime.current.signal.aborted) setError(cause instanceof Error ? cause.message : '图片上传失败');
    } finally {
      lock.current = false; if (!lifetime.current.signal.aborted) setPending(false);
    }
  };
  return <div className={`${styles.imagePicker} ${purpose === 'logo' ? styles.logoPicker : ''}`} data-image-picker={purpose} aria-busy={pending}>
    {preview ? <img src={preview} alt={`${label}预览，尚未保存`} className={styles.pickerPreview} /> : value ? <OrganizationImage id={value} alt={label} className={styles.pickerPreview} /> : <span className={styles.pickerPlaceholder}><IconPlus size={24} /><span>{label}</span><small>{purpose === 'logo' ? '正方形 PNG / JPEG / WebP' : '建议横向图片 · 最大 8 MB'}</small></span>}
    <input ref={input} hidden type="file" accept="image/jpeg,image/png,image/webp" aria-label={`上传${label}`} disabled={disabled || pending} onChange={event => {
      const file = event.target.files?.[0]; if (!file) return;
      setPreview(URL.createObjectURL(file));
      task.current = { file, purpose, organizationId, reserveKey: `orgimage_${crypto.randomUUID()}`, completeKey: `orgimage_${crypto.randomUUID()}` };
      void upload(); event.target.value = '';
    }} />
    <div className={styles.pickerActions}><button type="button" className={styles.secondary} data-module-button="secondary" disabled={disabled || pending} onClick={() => input.current?.click()}>{pending ? '正在上传…' : value || preview ? '更换图片' : '上传图片'}</button>{value && <button type="button" className={styles.iconButton} aria-label={`移除${label}`} disabled={disabled || pending} onClick={() => { discard(); onChange(null); }}><IconClose size={15} /></button>}</div>
    {pending && <p className={styles.uploadStatus} role="status">正在上传并处理图片，请稍候…</p>}
    {!pending && uploaded && <p className={styles.uploadStatus} role="status"><IconCheck size={15} />上传完成，保存后生效。</p>}
    {error && <div className={styles.uploadError} role="alert"><p>{error}</p><div className={styles.actions}><button type="button" className={styles.secondary} data-module-button="secondary" disabled={disabled || pending} onClick={() => void upload()}>重试上传</button><button type="button" className={styles.secondary} data-module-button="secondary" disabled={disabled || pending} onClick={discard}>放弃本次上传</button></div></div>}
    {pending && <input type="hidden" name="organization-image-upload-pending" value="1" />}
    {error && <input type="hidden" name="organization-image-upload-error" value={label} />}
  </div>;
}
