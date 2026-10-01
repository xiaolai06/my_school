import { useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigation } from 'react-router-dom';
import { LogoMark } from '@/components/BrandPanel';
import { AssetImage } from '@/components/Picture';
import { useAuth } from '@/features/auth/auth-context';
import { currentNavigation, navigation } from './navigation';
import { TopBar } from './TopBar';
import styles from './AppShell.module.css';

export function AppShell() {
  const { user } = useAuth();
  const location = useLocation();
  const transition = useNavigation();
  const drawer = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);
  const page = currentNavigation(location.pathname);

  useEffect(() => {
    drawer.current?.close();
    document.title = `${page?.label ?? '页面未找到'} · 拾光校园 校园伙伴`;
    main.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [location.pathname, page?.label]);

  useEffect(() => {
    const query = window.matchMedia('(min-width: 901px)');
    const closeOnDesktop = () => { if (query.matches) drawer.current?.close(); };
    query.addEventListener('change', closeOnDesktop);
    return () => query.removeEventListener('change', closeOnDesktop);
  }, []);

  return (
    <div className={styles.shell}>
      <a className={styles.skipLink} href="#app-content">跳到主要内容</a>
      <aside className={styles.desktopSidebar} aria-label="主导航"><Sidebar /></aside>
      <dialog
        ref={drawer}
        className={styles.drawer}
        aria-label="主导航"
        onClick={(event) => { if (event.target === event.currentTarget) drawer.current?.close(); }}
      >
        <Sidebar onClose={() => drawer.current?.close()} />
      </dialog>
      <div className={styles.workspace}>
        <TopBar menuButtonRef={menuButton} onOpenNavigation={() => drawer.current?.showModal()} />
        <main id="app-content" ref={main} tabIndex={-1} className={styles.content} aria-busy={transition.state === 'loading'}>
          {transition.state === 'loading' ? <p className={styles.routeLoading} role="status">正在打开页面…</p> : null}
          <Outlet />
        </main>
        <footer className={styles.footer}>拾光校园 · 让校园生活更美好<span>已登录：{user?.name}</span></footer>
      </div>
    </div>
  );
}

function Sidebar({ onClose }: { onClose?: () => void }) {
  return (
    <div className={styles.sidebarInner}>
      <Link to="/app" className={styles.brand} aria-label="拾光校园 工作台" onClick={onClose}>
        <LogoMark size={42} /><span><strong>拾光校园</strong><small>校园伙伴</small></span>
      </Link>
      {onClose ? <button type="button" className={styles.drawerClose} onClick={onClose}>关闭导航</button> : null}
      <nav className={styles.navigation} aria-label="校园功能">
        {navigation.map((item) => (
          <NavLink
            key={item.path} to={item.path} end={item.path === '/app'} onClick={onClose}
            className={({ isActive }) => `${styles.navItem} ${isActive ? styles.navActive : ''} ${item.path === '/app/assistant' ? styles.navDivider : ''}`}
          >
            <item.icon size={21} /><span>{item.label}</span>
          </NavLink>
        ))}
      </nav>
      <div className={styles.sidebarScene}>
        <p>知行合一<br /><span>未来可期</span></p>
        <AssetImage name="sidebarCampusFooter" className={styles.sidebarCampus} decorative loading="lazy" />
        <small>连接校园，让成长发生</small>
      </div>
    </div>
  );
}
