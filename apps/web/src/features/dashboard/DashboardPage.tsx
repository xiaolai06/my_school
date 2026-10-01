import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  IconArrowRight, IconBook, IconCalendar, IconFolder, IconGrid, IconGrowth,
  IconMegaphone, IconMic, IconRobot, IconSettings, IconTasks, IconUsers, IconWallet,
} from '@/components/Icons';
import { AssetImage } from '@/components/Picture';
import { useAuth } from '@/features/auth/auth-context';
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

export function DashboardPage() {
  const { user } = useAuth();
  return (
    <div className={styles.dashboard}>
      <section className={styles.hero} aria-labelledby="dashboard-title">
        <AssetImage name="dashboardHeroCampus" className={styles.heroCampus} decorative />
        <div className={styles.heroWash} aria-hidden="true" />
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><IconRobot size={17} />你的校园智能伙伴</p>
          <h1 id="dashboard-title">智能伙伴<span>陪伴更好的你</span></h1>
          <p className={styles.heroWelcome}>你好，{user?.name}！</p>
          <p className={styles.heroText}>把学习安排得更从容，<br />把校园生活过得更精彩。</p>
          <Link className={styles.heroAction} to="/app/assistant"><IconMic size={21} />探索 AI 助手<IconArrowRight size={17} /></Link>
        </div>
        <div className={styles.robotStage}>
          <p className={styles.bubble}>很高兴见到你！<span>从今天的小目标开始吧。</span></p>
          <AssetImage name="robotDashboard" className={styles.heroRobot} />
        </div>
        <aside className={styles.summary} aria-labelledby="summary-title">
          <div className={styles.summaryHeading}><IconRobot size={21} /><h2 id="summary-title">AI 今日摘要</h2><span>待开放</span></div>
          <p>让每一天的重点，一目了然。</p>
          <ul>
            <li><span className={styles.blueDot} />课程与日程<span>待开放</span></li>
            <li><span className={styles.orangeDot} />今日待办<span>待开放</span></li>
            <li><span className={styles.purpleDot} />校园通知<span>待开放</span></li>
          </ul>
          <p className={styles.summaryNote}>功能开放后，这里会展示你的今日安排。</p>
        </aside>
      </section>

      <div className={styles.cardGrid}>
        <section className={`${styles.card} ${styles.courses}`} aria-labelledby="courses-title">
          <CardHeading id="courses-title" title="今日课程" icon={<IconCalendar size={23} />} to="/app/courses" label="查看课程" />
          <EmptyState icon={<IconBook size={29} />} title="让学习安排清晰起来" description="课程功能正在准备中，开放后将显示你的今日课表。" />
          <Link className={styles.cardFootLink} to="/app/calendar">查看校园日历<IconArrowRight size={16} /></Link>
        </section>
        <section className={`${styles.card} ${styles.tasks}`} aria-labelledby="tasks-title">
          <CardHeading id="tasks-title" title="今日待办" icon={<IconTasks size={23} />} to="/app/tasks" label="查看待办" tone="pink" />
          <EmptyState icon={<IconTasks size={28} />} title="把目标变成一步步行动" description="待办模块正在开发，暂时无法读取任务或完成状态。" />
        </section>
        <section className={`${styles.card} ${styles.reminders}`} aria-labelledby="reminders-title">
          <CardHeading id="reminders-title" title="校园提醒" icon={<IconMegaphone size={23} />} to="/app/campus" label="查看信息" tone="pink" />
          <EmptyState icon={<IconMegaphone size={28} />} title="不错过校园里的重要时刻" description="校园提醒功能暂未开放，之后可在这里查看重要通知。" />
        </section>
        <section className={`${styles.card} ${styles.shortcuts}`} aria-labelledby="shortcuts-title">
          <CardHeading id="shortcuts-title" title="快捷入口" icon={<IconGrid size={23} />} />
          <div className={styles.shortcutGrid}>{shortcuts.map((item) => <Link key={item.path} to={item.path} className={styles.shortcut}><span className={`${styles.shortcutIcon} ${styles[item.tone]}`}><item.icon size={21} /></span><span>{item.label}</span></Link>)}</div>
        </section>
        <section className={`${styles.card} ${styles.projects}`} aria-labelledby="projects-title">
          <CardHeading id="projects-title" title="项目进展" icon={<IconGrowth size={23} />} to="/app/courses" label="查看项目" />
          <EmptyState icon={<IconFolder size={28} />} title="每一份努力，都值得被记录" description="项目功能正在准备中，之后可在这里查看进度。" compact />
        </section>
        <section className={`${styles.card} ${styles.device}`} aria-labelledby="device-title">
          <CardHeading id="device-title" title="我的设备" icon={<IconSettings size={23} />} to="/app/devices" label="查看设备" />
          <div className={styles.deviceOverview}>
            <AssetImage name="robotDevice" className={styles.deviceRobot} loading="lazy" />
            <div><h3>智能伙伴</h3><p className={styles.deviceStatus}>暂时无法查看连接状态</p><p>设备功能正在准备中。</p></div>
          </div>
          <div className={styles.deviceChecks}>{['网络连接', '麦克风', '摄像头', '电量'].map((label) => <div key={label}><span>{label}</span><strong>未知</strong></div>)}</div>
        </section>
      </div>
    </div>
  );
}

function CardHeading({ id, title, icon, to, label, tone }: { id: string; title: string; icon: ReactNode; to?: string; label?: string; tone?: string }) {
  return <div className={styles.cardHeading}><span className={tone === 'pink' ? styles.pinkHeading : styles.blueHeading}>{icon}</span><h2 id={id}>{title}</h2>{to ? <Link to={to}>{label}<IconArrowRight size={15} /></Link> : null}</div>;
}

function EmptyState({ icon, title, description, compact = false }: { icon: ReactNode; title: string; description: string; compact?: boolean }) {
  return <div className={`${styles.emptyState} ${compact ? styles.compactEmpty : ''}`}><span className={styles.emptyIcon}>{icon}</span><h3>{title}</h3><p>{description}</p></div>;
}
