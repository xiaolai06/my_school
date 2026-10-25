import { lockBodyScroll } from '@/lib/scrollLock';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { IconClose } from '@/components/Icons';
import styles from './JournalPage.module.css';


export function JournalDialog({ title, children, onClose, wide = false, editor = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; editor?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null); const titleId = useId();
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const dialog = ref.current; const previous = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    const unlock = lockBodyScroll();
    return () => { dialog?.close(); unlock(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog data-module-dialog ref={ref} className={`${styles.dialog} ${wide ? styles.wideDialog : ''} ${editor ? styles.editorDialog : ''}`} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close.current(); }}>
    <header className={styles.dialogHeader}><div><h2 id={titleId}>{title}</h2>{editor ? <p>写下今天，让平凡有迹可循。</p> : null}</div><button type="button" className={styles.iconButton} aria-label="关闭窗口" onClick={onClose}><IconClose size={20} /></button></header>
    {children}
  </dialog>;
}
