import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigation } from 'react-router-dom';
import { LogoMark } from '@/components/BrandPanel';
import { AssetImage } from '@/components/Picture';
import { IconArrowLeft } from '@/components/Icons';
import { useAuth } from '@/features/auth/auth-context';
import { currentNavigation, navigation } from './navigation';
import { TopBar } from './TopBar';
import { RobotVoiceProvider } from '@/features/devices/RobotVoice';
import { BUSINESS_CLIENT_ID } from '@/lib/businessSync';
import { ModuleHeader } from '@/components/ModuleHeader';
import '@/styles/module-ui.css';
import styles from './AppShell.module.css';
import { preloadPageLink } from './pageModules';

const SIDEBAR_STORAGE_KEY = 'orulink:sidebar-collapsed';

export function AppShell() {
  const { user } = useAuth();
  const location = useLocation();
  const transition = useNavigation();
  const [showLoading, setShowLoading] = useState(false);
  useEffect(() => {
    if (transition.state !== 'loading') { setShowLoading(false); return; }
    const timer = window.setTimeout(() => setShowLoading(true), 180);
    return () => window.clearTimeout(timer);
  }, [transition.state]);
  const drawer = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);
  const page = currentNavigation(location.pathname);
  const focusedModule = ['/app/assistant', '/app/devices'].includes(page?.path ?? '');
  const [focusedNavCollapsed, setFocusedNavCollapsed] = useState(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true'; }
    catch { return false; }
  });

  useEffect(() => {
    if (!user || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('orulink:business-change');
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data && typeof event.data === 'object' && 'userId' in event.data && event.data.userId === user.id && (!('clientId' in event.data) || event.data.clientId !== BUSINESS_CLIENT_ID)) {
        window.dispatchEvent(new Event('focus'));
      }
    };
    return () => channel.close();
  }, [user?.id]);

  useEffect(() => {
    try { window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(sidebarCollapsed)); }
    catch { /* 存储不可用时，仍可在当前页面切换导航。 */ }
  }, [sidebarCollapsed]);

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

  const navCollapsed = focusedModule ? focusedNavCollapsed : sidebarCollapsed;
  return (
    <RobotVoiceProvider key={user?.id}><div className={`${styles.shell} ${navCollapsed ? styles.shellCollapsed : ''} ${focusedModule ? styles.focusedShell : ''}`} onPointerOver={event => preloadPageLink(event.target)} onFocus={event => preloadPageLink(event.target)} onPointerDown={event => preloadPageLink(event.target)} data-campus-app data-focused-module={focusedModule ? page?.path : undefined}>
      <a className={styles.skipLink} href="#app-content">跳到主要内容</a>
      <aside className={styles.desktopSidebar} aria-label="主导航">
        <Sidebar
          navigationId="desktop-campus-navigation" collapsed={navCollapsed}
          onToggle={() => focusedModule ? setFocusedNavCollapsed(value => !value) : setSidebarCollapsed(value => !value)}
        />
      </aside>
      <dialog
        ref={drawer}
        className={styles.drawer}
        aria-label="主导航"
        onClick={(event) => { if (event.target === event.currentTarget) drawer.current?.close(); }}
      >
        <Sidebar navigationId="mobile-campus-navigation" onClose={() => drawer.current?.close()} />
      </dialog>
      <div className={styles.workspace}>
        {!focusedModule ? <><div
          className={`${styles.campusBackdrop} ${page?.path === '/app' ? '' : styles.compactBackdrop}`}
          data-campus-backdrop={page?.path === '/app' ? 'dashboard' : 'compact'} aria-hidden="true"
        >
          <AssetImage name="appHeaderCampus" className={styles.campusPanorama} decorative />
        </div>
        <TopBar menuButtonRef={menuButton} onOpenNavigation={() => drawer.current?.showModal()} /></> : null}
        <main id="app-content" ref={main} tabIndex={-1} className={`${styles.content} ${page?.path === '/app' ? styles.homeContent : ''} ${focusedModule ? styles.focusedContent : ''}`} aria-busy={transition.state === 'loading'}>
          {showLoading ? <div className={styles.routeLoading} role="status" aria-label="正在打开页面"><span /></div> : null}
          {!focusedModule && page?.path !== '/app' ? <ModuleHeader pathname={location.pathname} /> : null}
          <div key={location.pathname} className={styles.pageTransition}><Outlet context={{ openNavigation: () => drawer.current?.showModal() }} /></div>
        </main>
      </div>
    </div></RobotVoiceProvider>
  );
}

function Sidebar({ navigationId, collapsed = false, onToggle, onClose }: {
  navigationId: string;
  collapsed?: boolean;
  onToggle?: () => void;
  onClose?: () => void;
}) {
  const brand = <>
    <LogoMark size={46} />
    <span className={styles.brandCopy}><strong>拾光校园</strong><small>校园生活，拾光而行</small></span>
    {onToggle ? <span className={styles.brandToggleIcon} aria-hidden="true"><IconArrowLeft size={16} /></span> : null}
  </>;

  return (
    <div className={`${styles.sidebarInner} ${collapsed ? styles.sidebarCollapsed : ''}`}>
      {onToggle ? (
        <button
          type="button" className={styles.brand} onClick={onToggle}
          aria-label={collapsed ? '展开导航栏' : '收起导航栏'} aria-expanded={!collapsed}
          aria-controls={navigationId} title={collapsed ? '点击 Logo 展开导航' : '点击 Logo 收起导航'}
        >{brand}</button>
      ) : (
        <Link to="/app" className={styles.brand} aria-label="拾光校园 工作台" onClick={onClose}>{brand}</Link>
      )}
      {onClose ? <button type="button" className={styles.drawerClose} onClick={onClose}>关闭导航</button> : null}
      <nav id={navigationId} className={styles.navigation} aria-label="校园功能">
        {navigation.map((item) => (
          <NavLink
            key={item.path} to={item.path} end={item.path === '/app'} onClick={onClose}
            aria-label={item.label} title={collapsed ? item.label : undefined}
            className={({ isActive }) => `${styles.navItem} ${isActive ? styles.navActive : ''} ${item.path === '/app/assistant' ? styles.navDivider : ''}`}
          >
            <item.icon size={24} /><span className={styles.navLabel}>{item.label}</span>
          </NavLink>
        ))}
      </nav>
      <div className={styles.sidebarScene} aria-hidden="true">
        <p>知行合一<span>未来可期</span></p>
        <AssetImage name="sidebarCampusFooter" className={styles.sidebarCampus} decorative loading="lazy" />
      </div>
    </div>
  );
}
