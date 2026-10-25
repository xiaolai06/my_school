import { Link, isRouteErrorResponse, useLocation, useRouteError } from 'react-router-dom';
import { currentNavigation } from '../navigation';
import styles from './RouteErrorPage.module.css';

export function RouteLoadingPage() {
  return <section className={styles.loading} role="status">正在加载页面…</section>;
}

/** Static route boundary: remains available even when a lazy page module cannot be imported. */
export function RouteErrorPage() {
  const error = useRouteError();
  const { pathname } = useLocation();
  const page = currentNavigation(pathname);
  const message = error instanceof Error ? error.message : isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : '页面加载未成功';
  const moduleFailure = /does not provide an export|dynamically imported|loading chunk|failed to fetch.*module|failed to load.*module/i.test(message);
  const inApp = pathname === '/app' || pathname.startsWith('/app/');
  return (
    <section className={styles.panel} role="alert" data-route-error>
      <span className={styles.mark} aria-hidden="true">!</span>
      <h1>{page?.label ?? '页面'}暂时无法打开</h1>
      <p>{moduleFailure ? '页面代码未能完整加载，可能是开发服务刚更新。请刷新页面，重新加载最新版本。' : '页面出现了问题。可以刷新重试，或先返回其他页面；这不会删除已保存的数据。'}</p>
      <div className={styles.actions}>
        <button type="button" onClick={() => window.location.reload()}>刷新页面重试</button>
        <Link to={inApp ? '/app' : '/login'}>{inApp ? '返回工作台' : '返回登录'}</Link>
      </div>
      {import.meta.env.DEV ? <details className={styles.details}><summary>查看开发调试信息</summary><pre>{message}</pre></details> : null}
    </section>
  );
}
