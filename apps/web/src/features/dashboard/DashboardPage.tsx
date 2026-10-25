import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  academicLocalParts,
  addAcademicDays,
  formatLedgerAmount,
  type AcademicOrganization,
  type CalendarOccurrence,
  type CalendarWindow,
  type JournalOverview,
  type LedgerSummary,
  type Project,
  type ResourceWorkspace,
  type Task,
} from '@orulink/shared';
import {
  IconArrowRight, IconBook, IconCalendar, IconFolder, IconGrid, IconGrowth,
  IconMegaphone, IconRobot, IconTasks, IconUsers, IconWallet,
} from '@/components/Icons';
import { useAuth } from '@/features/auth/auth-context';
import { useDataRefresh } from '@/lib/useDataRefresh';
import { academicList } from '@/features/academics/api';
import { organizationList } from '@/features/organizations/api';
import { archiveApi } from '@/features/resources/api';
import { journalApi } from '@/features/journal/api';
import { apiRequest } from '@/lib/http';
import styles from './DashboardPage.module.css';

const shortcuts = [
  { label: '课程查询', path: '/app/courses', icon: IconBook, tone: 'blue' },
  { label: '待办计划', path: '/app/tasks', icon: IconTasks, tone: 'green' },
  { label: '学习资料', path: '/app/resources', icon: IconFolder, tone: 'purple' },
  { label: '生活账本', path: '/app/ledger', icon: IconWallet, tone: 'orange' },
  { label: '社团活动', path: '/app/organizations', icon: IconUsers, tone: 'pink' },
  { label: '校园日历', path: '/app/calendar', icon: IconCalendar, tone: 'cyan' },
  { label: '校园信息', path: '/app/campus', icon: IconMegaphone, tone: 'green' },
  { label: 'AI 助手', path: '/app/assistant', icon: IconRobot, tone: 'purple' },
] as const;

type DashboardData = {
  loading: boolean;
  partialError: boolean;
  calendar: CalendarWindow | null;
  projects: Project[] | null;
  ledger: LedgerSummary | null;
  journal: JournalOverview | null;
  resources: ResourceWorkspace | null;
  organizations: AcademicOrganization[] | null;
};

type DashboardPart = Exclude<keyof DashboardData, 'loading' | 'partialError'>;
const dashboardParts: DashboardPart[] = ['calendar','projects','ledger','journal','resources','organizations'];

const emptyData: DashboardData = {
  loading: true,
  partialError: false,
  calendar: null,
  projects: null,
  ledger: null,
  journal: null,
  resources: null,
  organizations: null,
};

const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Shanghai',
});
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  weekday: 'short',
  timeZone: 'Asia/Shanghai',
});

export function DashboardPage() {
  const { user } = useAuth();
  const [today, setToday] = useState(() => academicLocalParts(new Date(), 'Asia/Shanghai').date);
  const [revision, setRevision] = useState(0);
  useDataRefresh(user?.id ?? '', () => {
    setToday(academicLocalParts(new Date(), 'Asia/Shanghai').date);
    setRevision(value => value + 1);
  });
  const month = today.slice(0, 7);
  const [data, setData] = useState<DashboardData>(emptyData);
  const [pending, setPending] = useState<DashboardPart[]>(dashboardParts);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setData(current => ({ ...current, loading: true, partialError: false }));
    setPending(dashboardParts);
    const query = new URLSearchParams({
      from: today,
      to: addAcademicDays(today, 14),
      timezone: 'Asia/Shanghai',
    });

    const jobs: [DashboardPart, Promise<unknown>][] = [
      ['calendar', apiRequest<CalendarWindow>('/api/v1/calendar/window?' + query, { signal: controller.signal })],
      ['projects', academicList<Project>('/api/v1/projects', controller.signal)],
      ['ledger', apiRequest<LedgerSummary>('/api/v1/ledger/summary?month=' + month, { signal: controller.signal })],
      ['journal', journalApi.overview(month, controller.signal)],
      ['resources', archiveApi.workspace(controller.signal)],
      ['organizations', organizationList<AcademicOrganization>('/api/v1/organizations', controller.signal)],
    ];
    // Render each summary as it arrives; a slow module no longer holds all six cards.
    void Promise.allSettled(jobs.map(async ([key, request]) => {
      try {
        const value = await request;
        if (alive && !controller.signal.aborted) setData(current => ({ ...current, [key]: value }));
      } catch {
        if (alive && !controller.signal.aborted) setData(current => ({ ...current, [key]: null, partialError: true }));
      } finally {
        if (alive && !controller.signal.aborted) setPending(current => current.filter(part => part !== key));
      }
    })).then(() => {
      if (alive && !controller.signal.aborted) setData(current => ({ ...current, loading: false }));
    });

    return () => {
      alive = false;
      controller.abort();
    };
  }, [month, today, user?.id, revision]);

  const calendarItems = data.calendar?.items ?? [];
  const courseItems = uniqueCourses(calendarItems).slice(0, 3);
  const dueTasks = (data.calendar?.tasks ?? [])
    .filter(task => task.status !== 'done' && task.status !== 'cancelled')
    .sort((first, second) => taskSortValue(first).localeCompare(taskSortValue(second)))
    .slice(0, 3);
  const upcomingEvents = calendarItems
    .filter(item => !item.cancelled && ['activity', 'personal', 'life'].includes(item.source))
    .sort((first, second) => occurrenceSortValue(first).localeCompare(occurrenceSortValue(second)))
    .slice(0, 3);
  const projects = [...(data.projects ?? [])]
    .filter(project => project.status === 'active')
    .sort((first, second) => (first.dueAt ?? '9999').localeCompare(second.dueAt ?? '9999'))
    .slice(0, 3);
  const ledgerExpense = data.ledger ? formatLedgerAmount(data.ledger.expenseMinor, 'CNY') : '—';
  const journalCount = data.journal ? data.journal.diaryCount + data.journal.noteCount : null;
  const resourceCount = data.resources ? data.resources.fileCount + data.resources.linkCount : null;

  return (
    <div className={styles.dashboard}>
      <div className={styles.overview}>
        <h2 className="sr-only">我的校园概览</h2>
        <div className={styles.cardGrid} aria-busy={data.loading}>
          <section className={styles.card} aria-labelledby="courses-title">
            <CardHeading id="courses-title" title="近期课程" icon={<IconCalendar size={23} />} to="/app/courses" label="查看课程" badge={data.calendar ? String(data.calendar.items.filter(item => item.source === 'course').length) : undefined} />
            {pending.includes('calendar') ? <LoadingState /> : courseItems.length ? (
              <div className={styles.dataList}>
                {courseItems.map(item => <OverviewRow key={item.sourceId} title={item.title} meta={calendarLabel(item)} detail={item.location || '地点待补充'} />)}
              </div>
            ) : <EmptyState title={data.calendar ? '这段时间没有课程' : '课程安排暂不可读取'} description={data.calendar ? '课程加入后会自动出现在课表和日历中。' : '可以进入课程页面稍后重试。'} />}
          </section>

          <section className={styles.card} aria-labelledby="tasks-title">
            <CardHeading id="tasks-title" title="待办计划" icon={<IconTasks size={23} />} to="/app/tasks" label="查看待办" tone="pink" badge={data.calendar ? String(data.calendar.tasks.length) : undefined} />
            {pending.includes('calendar') ? <LoadingState /> : dueTasks.length ? (
              <div className={styles.dataList}>
                {dueTasks.map(task => <OverviewRow key={task.id} title={task.title} meta={taskLabel(task)} detail={taskStatus(task)} />)}
              </div>
            ) : <EmptyState title={data.calendar ? '暂时没有近期待办' : '待办数据暂不可读取'} description={data.calendar ? '新建待办后，会在这里和校园日历中同步显示。' : '可以进入待办页面稍后重试。'} />}
          </section>

          <section className={styles.card} aria-labelledby="events-title">
            <CardHeading id="events-title" title="近期日程" icon={<IconMegaphone size={23} />} to="/app/calendar" label="查看日历" tone="pink" />
            {pending.includes('calendar') ? <LoadingState /> : upcomingEvents.length ? (
              <div className={styles.dataList}>
                {upcomingEvents.map(item => <OverviewRow key={item.occurrenceId} title={item.title} meta={calendarLabel(item)} detail={item.location || (item.source === 'activity' ? '组织活动' : '个人日程')} />)}
              </div>
            ) : <EmptyState title={data.calendar ? '还没有近期活动' : '日程数据暂不可读取'} description={data.calendar ? '组织活动和个人日程会自动汇总到这里。' : '可以进入校园日历页面稍后重试。'} />}
          </section>

          <section className={styles.card} aria-labelledby="shortcuts-title">
            <CardHeading id="shortcuts-title" title="快捷入口" icon={<IconGrid size={23} />} />
            <div className={styles.shortcutGrid}>
              {shortcuts.map(item => (
                <Link key={item.path} to={item.path} className={styles.shortcut}>
                  <span className={[styles.shortcutIcon, styles[item.tone]].join(' ')}><item.icon size={24} /></span>
                  <span>{item.label}</span>
                </Link>
              ))}
            </div>
          </section>

          <section className={styles.card} aria-labelledby="projects-title">
            <CardHeading id="projects-title" title="项目进展" icon={<IconGrowth size={23} />} to="/app/courses?view=projects" label="查看项目" badge={data.projects ? String(data.projects.length) : undefined} />
            {pending.includes('projects') ? <LoadingState /> : projects.length ? (
              <div className={styles.dataList}>
                {projects.map(project => <OverviewRow key={project.id} title={project.name} meta={project.dueAt ? '计划于 ' + shortDate(project.dueAt) : '进行中'} detail={project.tags.length ? project.tags.slice(0, 2).join(' · ') : '项目任务已关联到统一待办'} />)}
              </div>
            ) : <EmptyState title={data.projects ? '还没有进行中的项目' : '项目数据暂不可读取'} description={data.projects ? '建立项目后，可将课程和待办关联起来。' : '可以进入课程与项目页面稍后重试。'} />}
          </section>

          <section className={styles.card} aria-labelledby="life-title">
            <CardHeading id="life-title" title="生活与成长" icon={<IconGrowth size={23} />} />
            <div className={styles.metricGrid}>
              <MetricLink to="/app/ledger" label="本月支出" value={ledgerExpense} icon={<IconWallet size={17} />} />
              <MetricLink to="/app/diary" label="日记与随手记" value={journalCount === null ? '—' : journalCount + ' 条'} icon={<IconCalendar size={17} />} />
              <MetricLink to="/app/resources" label="资料与链接" value={resourceCount === null ? '—' : resourceCount + ' 份'} icon={<IconFolder size={17} />} />
              <MetricLink to="/app/resources" label="实践成果" value={data.resources ? data.resources.achievementCount + ' 项' : '—'} icon={<IconGrowth size={17} />} />
              <MetricLink to="/app/organizations" label="我的组织" value={data.organizations ? data.organizations.length + ' 个' : '—'} icon={<IconUsers size={17} />} />
              <MetricLink to="/app/ledger" label="本月交易" value={data.ledger ? data.ledger.count + ' 笔交易' : '—'} icon={<IconWallet size={17} />} />
            </div>
            {data.partialError ? <p className={styles.summaryNote} role="status">部分模块暂时无法读取，其余摘要仍可查看。<button type="button" onClick={() => setRevision(value => value + 1)} disabled={data.loading}>重新读取</button></p> : null}
          </section>


        </div>
      </div>
    </div>
  );
}

function uniqueCourses(items: CalendarOccurrence[]) {
  const seen = new Set<string>();
  return items
    .filter(item => item.source === 'course' && !item.cancelled && Boolean(item.startsAt))
    .sort((first, second) => occurrenceSortValue(first).localeCompare(occurrenceSortValue(second)))
    .filter(item => {
      if (seen.has(item.sourceId)) return false;
      seen.add(item.sourceId);
      return true;
    });
}

function occurrenceSortValue(item: CalendarOccurrence) {
  return item.startsAt ?? item.startDate;
}

function taskSortValue(task: Task) {
  return task.dueAt ?? task.startsAt ?? task.plannedDate ?? '9999';
}

function calendarLabel(item: CalendarOccurrence) {
  if (item.startsAt) return dateTimeFormat.format(new Date(item.startsAt));
  return dateFormat.format(new Date(item.startDate + 'T12:00:00+08:00')) + (item.allDay ? ' · 全天' : '');
}

function shortDate(value: string) {
  return dateFormat.format(new Date(value));
}

function taskLabel(task: Task) {
  if (task.dueAt) return '截止 ' + dateTimeFormat.format(new Date(task.dueAt));
  if (task.plannedDate) return '计划 ' + dateFormat.format(new Date(task.plannedDate + 'T12:00:00+08:00'));
  return '未设置日期';
}

function taskStatus(task: Task) {
  return task.status === 'in_progress' ? '进行中' : task.priority === 'high' ? '高优先级' : '待完成';
}

function CardHeading({ id, title, icon, to, label, tone, badge }: { id: string; title: string; icon: ReactNode; to?: string; label?: string; tone?: string; badge?: string }) {
  return <div className={styles.cardHeading}><span className={tone === 'pink' ? styles.pinkHeading : styles.blueHeading}>{icon}</span><h3 id={id}>{title}</h3>{badge ? <span className={styles.countBadge}>{badge}</span> : null}{to ? <Link to={to}>{label}<IconArrowRight size={15} /></Link> : null}</div>;
}

function OverviewRow({ title, meta, detail }: { title: string; meta: string; detail: string }) {
  return <div className={styles.dataRow}><span className={styles.rowMarker} aria-hidden="true" /><div className={styles.rowCopy}><strong title={title}>{title}</strong><span>{meta}</span></div><span className={styles.rowDetail} title={detail}>{detail}</span></div>;
}

function MetricLink({ to, label, value, icon }: { to: string; label: string; value: string; icon: ReactNode }) {
  return <Link to={to} className={styles.metricLink}><span className={styles.metricIcon} aria-hidden="true">{icon}</span><span className={styles.metricCopy}><span>{label}</span><strong>{value}</strong></span></Link>;
}

function LoadingState() {
  return <div className={styles.loadingState} role="status" aria-label="正在读取账号数据"><span/><span/><span/></div>;
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return <div className={styles.emptyState}><span className={styles.emptyIcon}><IconBook size={28} /></span><h4>{title}</h4><p>{description}</p></div>;
}
