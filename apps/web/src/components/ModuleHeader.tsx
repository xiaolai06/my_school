import { Link } from 'react-router-dom';
import { IconArrowRight, IconCalendar, IconGrid, IconLock, IconTasks } from './Icons';
import { currentNavigation } from '@/app/navigation';

/** Every signed-in module shares the journal's heading height and motto treatment. */
export function ModuleHeader({ pathname }: { pathname: string }) {
  const page = currentNavigation(pathname);
  const PageIcon = page?.icon ?? IconGrid;
  return <header data-module-header aria-labelledby="module-title">
    <h1 id="module-title" className="sr-only">{page?.label ?? '页面未找到'}</h1>
    <PageIcon size={24} data-module-theme-icon />
    <p data-page-motto>{page?.motto ?? '循着微光，再启旅程'}</p>
    {page?.path === '/app/diary' && <span data-module-header-note><IconLock size={14} />属于你的私人时光</span>}
    {page?.path === '/app' && <nav data-module-header-actions aria-label="工作台快捷操作">
      <Link data-module-button="primary" to="/app/tasks"><IconTasks size={19} />安排今天<IconArrowRight size={17} /></Link>
      <Link data-module-button="secondary" to="/app/calendar"><IconCalendar size={19} />查看日历</Link>
    </nav>}
  </header>;
}
