import { useOutletContext } from 'react-router-dom';
import { IconMenu } from './Icons';
import styles from './WorkspaceNavigation.module.css';

/** Dedicated workspaces keep mobile navigation within their own toolbar. */
export function WorkspaceNavigation() {
  const { openNavigation } = useOutletContext<{ openNavigation: () => void }>();
  return <button type="button" className={styles.button} onClick={openNavigation} aria-label="打开校园主导航" title="校园主导航"><IconMenu size={21} /></button>;
}
