import { useEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { IconBell, IconChevronDown, IconLogOut, IconMenu, IconPlus, IconSearch } from '@/components/Icons';
import { useAuth } from '@/features/auth/auth-context';
import { navigation } from './navigation';
import { useCampusClock } from './useCampusClock';
import styles from './AppShell.module.css';
import {apiRequest} from '@/lib/http';
import {archiveApi} from '@/features/resources/api';
import type {Task} from '@orulink/shared';

export function TopBar({ onOpenNavigation, menuButtonRef }: {
  onOpenNavigation: () => void;
  menuButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const { user, signOut } = useAuth();
  const displayName = user?.name?.trim() || '同学';
  const { date, time, greeting } = useCampusClock();
  const location = useLocation();
  const navigate = useNavigate();
  const root = useRef<HTMLElement>(null);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const [records,setRecords]=useState<{title:string;path:string;kind:string}[]>([]),[searchBusy,setSearchBusy]=useState(false),[searchError,setSearchError]=useState(false);
  useEffect(()=>{const controller=new AbortController();setRecords([]);setSearchError(false);setSearchBusy(false);const value=query.trim();if(!searchOpen||value.length<2)return()=>controller.abort();setSearchBusy(true);const timer=setTimeout(async()=>{const values=await Promise.allSettled([apiRequest<{items:Task[]}>('/api/v1/tasks?'+new URLSearchParams({q:value,limit:'3'}),{signal:controller.signal}),archiveApi.resources(new URLSearchParams({q:value,limit:'3'}),controller.signal)]);if(controller.signal.aborted)return;setRecords([...(values[0].status==='fulfilled'?values[0].value.items.map(v=>({title:v.title,path:'/app/tasks?task='+encodeURIComponent(v.id),kind:'任务'})):[]),...(values[1].status==='fulfilled'?values[1].value.items.map(v=>({title:v.title,path:'/app/resources?'+new URLSearchParams({tab:v.kind==='link'?'links':'files',resource:v.id}),kind:'资料'})):[])]);setSearchError(values.some(v=>v.status==='rejected'));setSearchBusy(false);},300);return()=>{controller.abort();clearTimeout(timer);};},[query,searchOpen,user?.id]);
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
      <div className={styles.topIntro}>
        <button ref={menuButtonRef} type="button" className={`${styles.iconButton} ${styles.menuToggle}`} aria-label="打开主导航" aria-haspopup="dialog" onClick={onOpenNavigation}><IconMenu size={23} /></button>
        <div className={styles.clock}><span>{date}</span><time dateTime={time}>{time}</time></div>
        <div className={styles.greeting} data-campus-greeting><strong title={`${greeting}，${displayName}`}>{greeting}，{displayName}</strong></div>
      </div>
      <div className={styles.search}>
        <form onSubmit={(event) => { event.preventDefault(); const target=results[0]?.path??records[0]?.path;if(target){setSearchOpen(false);navigate(target);} }}>
          <IconSearch size={19} />
          <input
            value={query} onChange={(event) => { setQuery(event.target.value); setSearchOpen(true); }}
            onFocus={() => setSearchOpen(true)} aria-label="搜索页面、任务与资料" aria-controls={searchOpen ? 'navigation-search-results' : undefined}
            placeholder="搜索页面、任务与资料…" autoComplete="off" type="search" maxLength={100}
          />
        </form>
        {searchOpen ? (
          <section id="navigation-search-results" className={`${styles.popover} ${styles.searchResults}`} aria-label="页面搜索结果">
            <p className={styles.popoverLabel}>页面与功能入口</p>
            {results.length ? <ul>{results.map((item) => <li key={item.path}><Link to={item.path} onClick={() => setSearchOpen(false)}><item.icon size={18} /><span>{item.label}</span><small>{item.ready ? '已开放' : '开发中'}</small></Link></li>)}</ul> : <p className={styles.popoverText}>没有匹配的页面入口。输入两个字以上可搜索任务与资料。</p>}
            {query.trim().length>=2?<><p className={styles.popoverLabel}>任务与资料</p><ul>{records.map(item=><li key={item.path}><Link to={item.path} onClick={()=>setSearchOpen(false)}><IconSearch size={18}/><span>{item.title}</span><small>{item.kind}</small></Link></li>)}</ul><p className={styles.popoverText} role="status">{searchBusy?'正在搜索…':searchError?'部分结果暂不可读取，请在对应模块重试。':records.length?`找到 ${records.length} 条，更多结果请进入对应模块。`:'没有找到匹配记录。'}</p></>:null}
          </section>
        ) : null}
      </div>
      <div className={styles.topActions}>
        <details className={styles.panelAnchor} onToggle={togglePanel}>
          <summary className={styles.createButton} aria-label="新建内容"><IconPlus size={20} /><span>新建</span></summary>
          <section className={styles.popover} aria-label="新建功能">
            <p className={styles.popoverLabel}>安排你的下一步</p>
            <p className={styles.popoverText}>从对应模块开始创建内容。</p>
            <Link className={styles.popoverLink} to="/app/courses?view=courses&create=course">课程<span>填写老师与周课表</span></Link>
            <Link className={styles.popoverLink} to="/app/courses?view=projects&create=project">项目<span>创建项目与分工</span></Link>
            <Link className={styles.popoverLink} to="/app/courses?view=work&create=task">学习任务<span>作业 / 考试 / 子任务</span></Link>
            <Link className={styles.popoverLink} to="/app/tasks?create=task">待办与计划<span>填写开始、截止与参考内容</span></Link>
            <Link className={styles.popoverLink} to="/app/calendar">校园日程<span>开发中</span></Link>
            <Link className={styles.popoverLink} to="/app/diary">生活日记<span>写日记 / 随手记</span></Link>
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
