import { Link, useLocation } from 'react-router-dom';
import { AssetImage } from '@/components/Picture';
import { IconArrowLeft } from '@/components/Icons';
import { currentNavigation } from '../navigation';
import styles from './FeaturePage.module.css';

export function FeaturePage() {
  const { pathname } = useLocation();
  const page = currentNavigation(pathname);
  return (
    <div>
      <header className={styles.banner}>
        <AssetImage name="appHeaderCampus" className={styles.campus} decorative />
        <div className={styles.bannerCopy}><p>拾光校园 · 校园伙伴</p><h1>{page?.label ?? '页面未找到'}</h1><span>{page?.description ?? '这个地址还没有对应的页面。'}</span></div>
      </header>
      <section className={styles.card}>
        <AssetImage name={page?.path === '/app/devices' ? 'robotDevice' : 'robotAssistant'} className={styles.robot} />
        <span className={styles.badge}>{page ? '正在开发' : '404'}</span>
        <h2>{page ? `${page.label}即将与你见面` : '这个页面走丢了'}</h2>
        <p>{page ? '这个功能还在准备中，暂时无法使用。你可以返回工作台，继续查看其他入口。' : '请检查地址，或从主导航进入已有页面。'}</p>
        <Link className={styles.back} to="/app"><IconArrowLeft size={17} />返回工作台</Link>
      </section>
    </div>
  );
}
