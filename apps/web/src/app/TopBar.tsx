import { useEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { IconBell, IconChevronDown, IconLogOut, IconMenu, IconPlus, IconSearch } from '@/components/Icons';
import { useAuth } from '@/features/auth/auth-context';
import { currentNavigation, navigation } from './navigation';
import { useCampusClock } from './useCampusClock';
import styles from './AppShell.module.css';

export function TopBar({ onOpenNavigation, menuButtonRef }: {
  onOpenNavigation: () => void;
  menuButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const { user, signOut } = useAuth();
  const { date, time, greeting } = useCampusClock();
  const location = useLocation();
  const navigate = useNavigate();
  const root = useRef<HTMLElement>(null);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const results = navigation.filter((item) => item.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  useEffect(() => {
    setSearchOpen(false);
    setQuery('');
    root.current?.querySelectorAll('details').forEach((detail) => { detail.open = false; });
  }, [location.pathname]);

  useEffect(() => {
    const close = () => {
      setSearchOpen(false);
      root.current?.querySelectorAll('details').forEach((detail) => { detail.open = false; });
    };
    const pointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const detail = root.current?.querySelector<HTMLDetailsElement>('details[open]');
      detail?.querySelector('summary')?.focus();
      close();
    };
    document.addEventListener('pointerdown', pointer);
    document.addEventListener('keydown', keyboard);
    return () => { document.removeEventListener('pointerdown', pointer); document.removeEventListener('keydown', keyboard); };
  }, []);

  const togglePanel = (event: SyntheticEvent<HTMLDetailsElement>) => {
    if (!event.currentTarget.open) return;
    setSearchOpen(false);
    const active = event.currentTarget;
    root.current?.querySelectorAll('details').forEach((detail) => { if (detail !== active) detail.open = false; });
  };

  const logout = async () => {
    if (leaving) return;
    setLeaving(true);
    setLogoutError('');
    try {
      await signOut();
      navigate('/login', { replace: true });
    } catch {
      setLogoutError('退出未成功，请检查网络后重试。');
      setLeaving(false);
    }
  };

  return (
    <header ref={root} className={styles.topbar}>
      <button ref={menuButtonRef} type="button" className={`${styles.iconButton} ${styles.menuToggle}`} aria-label="打开主导航" aria-haspopup="dialog" onClick={onOpenNavigation}><IconMenu size={23} /></button>
      <div className={styles.clock}><span>{date}</span><strong>{time}</strong></div>
      <div className={styles.greeting}><strong>{greeting}，{user?.name}！</strong><span>{currentNavigation(location.pathname)?.label ?? '校园伙伴'} · 从容安排每一天</span></div>
      <div className={styles.search}>
        <form onSubmit={(event) => { event.preventDefault(); if (results[0]) { setSearchOpen(false); navigate(results[0].path); } }}>
          <IconSearch size={19} />
          <input
            value={query} onChange={(event) => { setQuery(event.target.value); setSearchOpen(true); }}
            onFocus={() => setSearchOpen(true)} aria-label="搜索页面与功能" aria-controls={searchOpen ? 'navigation-search-results' : undefined}
            placeholder="搜索页面与功能…" autoComplete="off" type="search"
          />
        </form>
        {searchOpen ? (
          <section id="navigation-search-results" className={`${styles.popover} ${styles.searchResults}`} aria-label="页面搜索结果">
            <p className={styles.popoverLabel}>页面与功能入口</p>
            {results.length ? <ul>{results.map((item) => <li key={item.path}><Link to={item.path} onClick={() => setSearchOpen(false)}><item.icon size={18} /><span>{item.label}</span><small>{item.ready ? '已开放' : '开发中'}</small></Link></li>)}</ul> : <p className={styles.popoverText}>没有找到匹配入口，试试“课程”或“设备”。</p>}
          </section>
        ) : null}
      </div>
      <div className={styles.topActions}>
        <details className={styles.panelAnchor} onToggle={togglePanel}>
          <summary className={styles.createButton}><IconPlus size={20} /><span>新建</span></summary>
          <section className={styles.popover} aria-label="新建功能">
            <p className={styles.popoverLabel}>安排你的下一步</p>
            <p className={styles.popoverText}>创建功能正在开发，先查看对应模块。</p>
            <Link className={styles.popoverLink} to="/app/tasks">待办与计划<span>开发中</span></Link>
            <Link className={styles.popoverLink} to="/app/calendar">校园日程<span>开发中</span></Link>
            <Link className={styles.popoverLink} to="/app/diary">生活日记<span>开发中</span></Link>
          </section>
        </details>
        <details className={styles.panelAnchor} onToggle={togglePanel}>
          <summary className={styles.iconButton} aria-label="查看通知"><IconBell size={23} /></summary>
          <section className={styles.popover} aria-label="通知中心"><h2>通知中心</h2><p className={styles.popoverText}>通知功能尚未开放，暂时无法查看消息。</p><Link className={styles.popoverLink} to="/app/campus">查看校园信息<IconChevronDown size={16} /></Link></section>
        </details>
        <details className={`${styles.panelAnchor} ${styles.profileAnchor}`} onToggle={togglePanel}>
          <summary className={styles.profile} aria-label="打开个人菜单">
            <span className={styles.avatar} aria-hidden="true">{Array.from(user?.name ?? '同学')[0]}</span><strong>{user?.name}</strong><IconChevronDown size={16} />
          </summary>
          <section className={styles.popover} aria-label="个人账号">
            <p className={styles.profileName}>{user?.name}</p><p className={styles.popoverText}>学号：{user?.studentNo}<br />{user?.email}</p>
            {logoutError ? <p className={styles.logoutError} role="alert">{logoutError}</p> : null}
            <button type="button" className={styles.logoutButton} onClick={() => { void logout(); }} disabled={leaving}><IconLogOut size={18} />{leaving ? '正在退出…' : '退出登录'}</button>
          </section>
        </details>
      </div>
    </header>
  );
}
