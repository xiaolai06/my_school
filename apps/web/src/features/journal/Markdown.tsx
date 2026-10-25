import { useEffect, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useAuth } from '@/features/auth/auth-context';
import { journalApi } from './api';
import styles from './JournalPage.module.css';

export function PrivateJournalImage({ id, alt = '日记图片', className, onOpen }: { id: string; alt?: string; className?: string; onOpen?: (id: string) => void }) {
  const { user } = useAuth(); const identity = `${user?.id ?? ''}:${id}`;
  const [image, setImage] = useState<{ identity: string; url: string; error: boolean } | null>(null);
  useEffect(() => {
    const controller = new AbortController(); let url: string | null = null;
    void journalApi.image(id, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob); setImage({ identity, url, error: false });
    }).catch(() => { if (!controller.signal.aborted) setImage({ identity, url: '', error: true }); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [identity, id]);
  if (!image || image.identity !== identity) return <span className={`${styles.imagePlaceholder} ${className ?? ''}`} role="status">图片加载中…</span>;
  if (image.error) return <span className={`${styles.imagePlaceholder} ${className ?? ''}`}>图片暂时无法读取</span>;
  return <img className={className} src={image.url} alt={alt} loading="lazy" onClick={onOpen ? () => onOpen(id) : undefined}
    onKeyDown={onOpen ? event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(id); } } : undefined}
    tabIndex={onOpen ? 0 : undefined} role={onOpen ? 'button' : undefined} />;
}

export function JournalMarkdown({ content, mediaIds = [], onImage }: { content: string; mediaIds?: string[]; onImage?: (id: string) => void }) {
  return <div className={styles.markdown} data-journal-markdown><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml
    urlTransform={(url, key) => {
      if (key === 'src') {
        const match = /^\/api\/v1\/journal-media\/([A-Za-z0-9._:-]+)\/content$/.exec(url);
        return match && mediaIds.includes(match[1] ?? '') ? url : '';
      }
      return /^(https?:\/\/|mailto:|#)/i.test(url) ? defaultUrlTransform(url) : '';
    }}
    components={{
      a: ({ href, children }) => href ? <a href={href} target={href.startsWith('#') ? undefined : '_blank'} rel="noopener noreferrer nofollow">{children}</a> : <span>{children}</span>,
      img: ({ src, alt }) => {
        const match = typeof src === 'string' ? /^\/api\/v1\/journal-media\/([A-Za-z0-9._:-]+)\/content$/.exec(src) : null;
        return match && mediaIds.includes(match[1] ?? '') ? <PrivateJournalImage id={match[1] as string} alt={alt ?? '日记图片'} className={styles.inlineImage} onOpen={onImage} />
          : <span className={styles.blockedImage}>[外部图片未加载{alt ? `：${alt}` : ''}；请使用上传图片]</span>;
      },
      table: ({ children }) => <div className={styles.tableScroll}><table>{children}</table></div>,
    }}>{content}</ReactMarkdown></div>;
}
