import { Link } from 'react-router-dom';

import { LogoMark } from '@/components/BrandPanel.js';
import styles from './NotFoundPage.module.css';
import { useAuth } from '@/features/auth/auth-context';

/** 未匹配到路由时的兜底页。 */
export function NotFoundPage() {
  const { status } = useAuth();
  return (
    <div className={styles.root}>
      <div className={styles.card}>
        <div className={styles.logo}>
          <LogoMark size={40} />
        </div>
        <p className={styles.code}>404</p>
        <h1 className={styles.title}>这个页面走丢了</h1>
        <p className={styles.text}>你访问的地址不存在，或者已经被移动到别处。</p>
        <Link className={styles.action} to={status === 'authenticated' ? '/app' : '/login'}>
          {status === 'authenticated' ? '返回工作台' : '返回登录'}
        </Link>
      </div>
    </div>
  );
}
