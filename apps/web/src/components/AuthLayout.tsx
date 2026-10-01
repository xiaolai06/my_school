import { useEffect, type ReactNode } from 'react';

import { BrandPanel, LogoMark, type BrandPanelProps } from './BrandPanel.js';
import { BackgroundImage } from './Picture.js';
import styles from './AuthLayout.module.css';

/**
 * 认证页布局。
 *
 * 全屏校园场景，品牌内容和表单浮于同一背景之上。
 */

interface AuthLayoutProps extends BrandPanelProps {
  children: ReactNode;
  /** 窄屏页头右侧的附加内容（如「已有账号？去登录」） */
  headerAction?: ReactNode;
  pageTitle?: string;
  variant?: 'default' | 'register' | 'reset';
}

export function AuthLayout({ children, headerAction, pageTitle = '登录', variant = 'default', ...brand }: AuthLayoutProps) {
  useEffect(() => {
    document.title = `${pageTitle} · 拾光校园 校园伙伴`;
  }, [pageTitle]);

  return (
    <div className={styles.root} data-variant={variant}>
      <div className={styles.scene} aria-hidden="true">
        <BackgroundImage name={brand.background} className={styles.backdrop} />
        <div className={styles.wash} />
      </div>
      <header className={styles.header}>
        <div className={styles.logo}>
          <LogoMark size={64} />
          <span className={styles.logoText}>
            <strong>拾光校园</strong>
            <span className={styles.fullTagline}>校园伙伴 · 陪你学习，陪你成长</span>
            <span className={styles.shortTagline}>校园伙伴 · 陪你成长</span>
          </span>
        </div>
        <p className={styles.slogan}>{brand.topSlogan}</p>
        <div className={styles.headerAction}>{headerAction}</div>
      </header>
      <main className={styles.main}>
        <BrandPanel {...brand} />
        <div className={styles.cardWrap}>
          <div className={styles.card} data-variant={variant}>{children}</div>
        </div>
      </main>
      <footer className={styles.footer}>
          <nav aria-label="页脚导航">
            <a href="#about">关于我们</a>
            <span className={styles.divider} aria-hidden="true">
              |
            </span>
            <a href="#privacy">隐私政策</a>
            <span className={styles.divider} aria-hidden="true">
              |
            </span>
            <a href="#terms">服务条款</a>
            <span className={styles.divider} aria-hidden="true">
              |
            </span>
            <a href="#help">帮助中心</a>
          </nav>
          <p className={styles.copyright}>© {new Date().getFullYear()} 拾光校园 校园伙伴 · 用技术，让校园更美好</p>
      </footer>
    </div>
  );
}
