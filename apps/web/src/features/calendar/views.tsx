import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { addAcademicDays, type CalendarOccurrence } from '@orulink/shared';
import { IconClose, IconPlus } from '@/components/Icons';
import { onDate, timeLabel, placeSegments, sourceLabels } from './model';
import { academicDisplayText } from '@/features/academics/presentation';
import styles from './CalendarPage.module.css';

export const weekNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const itemStyle = (item: CalendarOccurrence): CSSProperties => ({ '--event-color': item.color } as CSSProperties);
const monthType = (item: CalendarOccurrence) => item.typeName || ({ course: '课程', task: '考试', project: '项目', activity: '活动', personal: '个人', life: '生活' } as const)[item.source];
export function EventButton({ item, date, onOpen }: { item: CalendarOccurrence; date?: string; onOpen: (item: CalendarOccurrence) => void }) {
  return <button type="button" className={`${styles.event} ${item.cancelled ? styles.cancelled : ''}`} style={itemStyle(item)} onClick={() => onOpen(item)} aria-label={`${academicDisplayText(item.title)}${item.cancelled ? ' · 已取消' : ''} · ${timeLabel(item, date)}`} title={`${academicDisplayText(item.title)} · ${timeLabel(item, date)} · ${[item.location, item.teacher].filter(Boolean).map(academicDisplayText).join(' · ')}`}>
    <span className={styles.courseTime}>{timeLabel(item,date)}</span><strong>{academicDisplayText(item.title)}</strong><small className={styles.courseLocation} title={academicDisplayText(item.location) || '地点待定'}>{academicDisplayText(item.location) || '地点待定'}</small><small className={styles.courseTeacher} title={academicDisplayText(item.teacher) || '老师待定'}>{academicDisplayText(item.teacher) || '老师待定'}</small>{item.cancelled ? <span>已取消</span> : null}
  </button>;
}
export function MonthView({ days, month, items, selected, today, onSelect, onCreate, onOpen }: { days: string[]; month: string; items: CalendarOccurrence[]; selected: string; today: string; onSelect: (date: string) => void; onCreate: (date: string) => void; onOpen: (item: CalendarOccurrence) => void }) {
  const grid = useRef<HTMLDivElement>(null), popover = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement | null>(null);
  const [overflow, setOverflow] = useState<{ date: string; left: number; top: number; width: number } | null>(null);
  const close = () => { popover.current?.hidePopover(); setOverflow(null); };
  useEffect(() => {
    if (!overflow) return;
    popover.current?.showPopover(); popover.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    const dismiss = () => { popover.current?.hidePopover(); setOverflow(null); };
    const element = grid.current;
    element?.addEventListener('scroll', dismiss, { passive: true }); window.addEventListener('resize', dismiss);
    return () => { element?.removeEventListener('scroll', dismiss); window.removeEventListener('resize', dismiss); };
  }, [overflow]);
  const expand = (date: string, button: HTMLButtonElement) => {
    const bounds = button.getBoundingClientRect(), area = grid.current!.getBoundingClientRect(), width = Math.min(360, window.innerWidth - 32, area.width), height = Math.min(460, window.innerHeight - 32);
    trigger.current = button;
    setOverflow({ date, width, left: Math.max(16, area.left, Math.min(bounds.right - width, area.right - width, window.innerWidth - width - 16)), top: bounds.bottom + height + 8 <= window.innerHeight - 16 ? bounds.bottom + 8 : Math.max(16, bounds.top - height - 8) });
  };
  const overflowItems = overflow ? items.filter(item => item.showInMonth && !item.cancelled && onDate(item, overflow.date)) : [];
  return <><div ref={grid} className={styles.month} aria-label="月课表">
    {weekNames.map((name, index) => <div className={`${styles.monthWeekday} ${index >= 5 ? styles.weekendHeader : ''}`} key={name}>{name}</div>)}
    {days.map(date => { const values = items.filter(item => item.showInMonth && !item.cancelled && onDate(item, date)); return <div className={`${styles.monthDay} ${date.slice(0, 7) !== month ? styles.outside : ''} ${date === selected ? styles.selectedDay : ''}`} key={date}>
      <div className={styles.monthDayHead}><button className={styles.dayNumber} aria-label={`查看 ${date} 的安排`} aria-pressed={date === selected} aria-current={date === today ? 'date' : undefined} onClick={() => onSelect(date)}><span>{Number(date.slice(8))}</span>{date === today ? <small>今天</small> : null}</button>{values.length > 2 ? <button className={styles.more} title={`另有 ${values.length - 2} 项，查看当天全部 ${values.length} 项重要事项`} aria-label={`查看 ${date} 全部 ${values.length} 项重要事项，另有 ${values.length - 2} 项`} aria-haspopup="dialog" aria-expanded={overflow?.date === date} onClick={event => expand(date, event.currentTarget)}>＋{values.length - 2}</button> : null}<button className={styles.createOnDay} aria-label={`在 ${date} 新建重要日程`} onClick={() => onCreate(date)}><IconPlus size={14} /></button></div>
      <div className={styles.monthEvents}>{values.slice(0, 2).map(item => <button key={item.occurrenceId} className={styles.monthMark} style={itemStyle(item)} onClick={() => onOpen(item)} aria-label={`${monthType(item)} · ${academicDisplayText(item.title)}`} title={`${monthType(item)} · ${academicDisplayText(item.title)} · ${timeLabel(item, date)}${item.allDay && item.endDateExclusive > addAcademicDays(item.startDate, 1) ? ` · ${date === item.startDate ? '开始' : '进行中'}` : ''}`}><strong>{academicDisplayText(item.title)}</strong><span className={styles.monthType}>{monthType(item)}</span></button>)}</div>
      <button className={styles.monthBlank} aria-label={`选择 ${date}`} onClick={() => onSelect(date)} />
    </div>; })}
  </div>{overflow ? <div ref={popover} popover="auto" role="dialog" aria-label={`${overflow.date} 的重要事项`} className={styles.monthPopover} style={{ left: overflow.left, top: overflow.top, width: overflow.width }} onToggle={event => { if (event.newState === 'closed') setOverflow(null); }} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close(); trigger.current?.focus(); } }}>
    <header className={styles.overflowHeader}><div><h2>{Number(overflow.date.slice(5, 7))}月{Number(overflow.date.slice(8))}日</h2><p>{weekNames[(new Date(overflow.date).getUTCDay() + 6) % 7]} · {overflowItems.length} 项重要事项</p></div><button className={styles.iconButton} aria-label="关闭当天事项" onClick={() => { close(); trigger.current?.focus(); }}><IconClose size={19} /></button></header>
    <div className={styles.overflowList}>{overflowItems.map(item => <button key={item.occurrenceId} className={styles.overflowItem} style={itemStyle(item)} onClick={() => { close(); onOpen(item); }}><span className={styles.overflowMeta}><span className={styles.sourceBadge}>{monthType(item)}</span><span>{timeLabel(item, overflow.date)}</span></span><strong>{academicDisplayText(item.title)}</strong>{item.location || item.teacher ? <small>{[item.location, item.teacher].filter(Boolean).map(academicDisplayText).join(' · ')}</small> : null}</button>)}</div>
    <footer className={styles.overflowFooter}><button className={styles.secondary} data-module-button="secondary" onClick={() => { const date = overflow.date; close(); onSelect(date); }}>查看当天安排</button><button className={styles.primary} data-module-button="primary" onClick={() => { const date = overflow.date; close(); onCreate(date); }}>＋新建日程</button></footer>
  </div> : null}</>;
}
export function Timeline({ days, items, today, selected, onSelect, onOpen }: { days: string[]; items: CalendarOccurrence[]; today: string; selected: string; onSelect: (date: string) => void; onOpen: (item: CalendarOccurrence) => void }) {
  // Tasks and all-day events stay in the selected-day panel.
  const placed = days.map(date => placeSegments(items.filter(item => item.source === 'course'), date));
  const earliest = Math.min(480, ...placed.flatMap(values => values.map(value => value.start))), latest = Math.max(1200, ...placed.flatMap(values => values.map(value => value.end)));
  const startHour = Math.floor(earliest / 60), endHour = Math.min(24, Math.ceil(latest / 60)), hourHeight = 72, height = (endHour - startHour) * hourHeight;
  return <div className={styles.timelineScroll} tabIndex={0} aria-label="周课表滚动区域"><div className={styles.timeline} style={{ '--day-count': days.length } as CSSProperties} aria-label="周课表">
    <div className={styles.corner}>时段</div>{days.map(date => { const weekday = (new Date(date).getUTCDay() + 6) % 7; return <button key={date} className={`${styles.dayHeader} ${weekday >= 5 ? styles.weekendHeader : ''}`} aria-label={`查看 ${date} 的课程`} aria-current={date === today ? 'date' : undefined} aria-pressed={date === selected} onClick={() => onSelect(date)}><strong>{weekNames[weekday]}</strong><span>{Number(date.slice(5, 7))}月{Number(date.slice(8))}日</span>{date === today ? <em className={styles.todayBadge}>今天</em> : null}</button>; })}
    <div className={styles.hours} style={{ height }}>{Array.from({ length: endHour - startHour + 1 }, (_, index) => <span key={index} style={{ top: index * hourHeight }}>{String(startHour + index).padStart(2, '0')}:00</span>)}</div>
    {days.map((date, index) => <div key={date} className={`${styles.timeColumn} ${date === selected ? styles.selectedColumn : ''}`} style={{ height }}>
      {placed[index]!.map(segment => <div key={segment.item.occurrenceId} className={styles.placed} style={{ top: (segment.start / 60 - startHour) * hourHeight + 3, height: Math.max(26, (segment.end - segment.start) / 60 * hourHeight - 5), left: `calc(${segment.lane / segment.lanes * 100}% + 4px)`, width: `calc(${100 / segment.lanes}% - 8px)` }}><EventButton item={segment.item} date={date} onOpen={onOpen} /></div>)}
    </div>)}
  </div></div>;
}
export function DayView({ date, items, onOpen }: { date: string; items: CalendarOccurrence[]; onOpen: (item: CalendarOccurrence) => void }) {
  const courses = items.filter(item => item.source === 'course' && onDate(item, date));
  return <div className={styles.dayView} aria-label="日课表"><div className={styles.listHeading}><h2>当天课程</h2><span>{courses.filter(item => !item.cancelled).length} 节课程</span></div>{courses.length ? courses.map((item, index) => <button className={`${styles.dayRow} ${item.cancelled ? styles.cancelled : ''}`} key={item.occurrenceId} style={itemStyle(item)} onClick={() => onOpen(item)}><span className={styles.courseIndex}>{String(index + 1).padStart(2, '0')}</span><div className={styles.dayRowTitle}><strong>{academicDisplayText(item.title)}</strong><small>{[item.teacher, item.location].filter(Boolean).map(academicDisplayText).join(' · ') || '地点待定'}{item.cancelled ? ' · 已停课' : ''}</small></div><span className={styles.dayRowTime}>{timeLabel(item, date)}</span></button>) : <div className={styles.empty}>当天没有课程，其他安排与任务可在当天面板查看。</div>}</div>;
}
export function Agenda({ days, items, selected, onSelect, onOpen }: { days: string[]; items: CalendarOccurrence[]; selected: string; onSelect: (date: string) => void; onOpen: (item: CalendarOccurrence) => void }) {
  const grouped = days.map(date => ({ date, values: items.filter(item => onDate(item, date)) })).filter(day => day.values.length);
  return <div className={styles.agenda} tabIndex={0} aria-label="日程列表内容">{grouped.length ? <><div className={styles.agendaSummary}><strong>{grouped.length} 天有安排</strong><span>按日期、时间顺序查看 · 点击卡片查看详情</span></div>{grouped.map(({ date, values }) => <section className={styles.agendaGroup} key={date}><button className={styles.agendaDate} aria-label={`查看 ${date} 的当天安排`} aria-pressed={date === selected} onClick={() => onSelect(date)}><strong>{Number(date.slice(5, 7))}月{Number(date.slice(8))}日</strong><span>{weekNames[(new Date(date).getUTCDay() + 6) % 7]}</span><small>{values.length} 项安排</small></button><div className={styles.agendaCards}>{values.map(item => { const label = timeLabel(item, date), [first, last] = label.split('–'); return <button className={`${styles.agendaRow} ${item.cancelled ? styles.cancelled : ''}`} onClick={() => onOpen(item)} key={item.occurrenceId} style={itemStyle(item)} aria-label={`${academicDisplayText(item.title)} · ${label} · ${item.typeName || sourceLabels[item.source]}${item.cancelled ? ' · 已取消' : ''}`}><span className={styles.agendaTime}><strong>{first}</strong>{last ? <span>至 {last}</span> : <span>{item.allDay ? '全天事项' : item.marker ? '时间节点' : '当天安排'}</span>}</span><span className={styles.agendaContent}><span className={styles.agendaTitle}><strong>{academicDisplayText(item.title)}</strong><span className={styles.sourceBadge}>{item.typeName || sourceLabels[item.source]}</span>{item.cancelled ? <span className={styles.cancelledBadge}>已取消</span> : null}</span><span className={styles.agendaMeta}>{item.location ? <span>地点：{item.location}</span> : null}{item.teacher ? <span>老师：{item.teacher}</span> : null}{!item.location && !item.teacher ? <span>{item.showInMonth ? '月历重要事项' : item.marker ? '计划与截止节点' : '个人安排'}</span> : null}</span></span><span className={styles.agendaArrow} aria-hidden="true">›</span></button>; })}</div></section>)}</> : <div className={styles.empty}>这段时间暂无安排，可添加日程或前往课程模块设置课表。</div>}</div>;
}

