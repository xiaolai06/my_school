import type { Course } from '@orulink/shared';
import { IconBook, IconCalendar, IconClose, IconSearch, IconTasks, IconPlus } from '@/components/Icons';
import { AcademicDate, AcademicSelect } from './controls';
import { academicDisplayText } from './presentation';
import type { WorkDateQuery, WorkPeriod } from './work-filters';
import styles from './AcademicsPage.module.css';

export interface WorkSearchValue extends WorkDateQuery { kind: string; courseId: string }
export function WorkSearchBar({ value, courses, search, busy, onChange, onSearch, onReset, onCreate }: {
  value: WorkSearchValue; courses: Course[]; search: string; busy: boolean;
  onChange: (patch: Partial<WorkSearchValue>) => void; onSearch: (value: string) => void; onReset: () => void;
  onCreate: (kind: 'assignment' | 'exam') => void;
}) {
  const active = search || value.kind !== 'school' || value.courseId || value.period !== 'all';
  return <div className={styles.workSearchBar} role="search" aria-label="作业与考试检索" data-module-control-bar data-work-search data-period={value.period}>
    <label className={styles.workKeyword} data-module-search><IconSearch size={17}/><input type="search" aria-label="搜索课程项目任务" placeholder="搜索作业、考试或内容" value={search} onChange={event=>onSearch(event.target.value)}/></label>
    <div className={styles.workFilter} data-filter="kind"><span aria-hidden="true"><IconTasks size={16}/>类型</span><AcademicSelect label="学习任务筛选" value={value.kind} onChange={kind=>onChange({kind})} disabled={busy} options={[{value:'school',label:'作业与考试'},{value:'all',label:'全部学习任务'},{value:'assignment',label:'仅作业'},{value:'exam',label:'仅考试'},{value:'task',label:'独立任务'},{value:'project_task',label:'项目子任务'}]}/></div>
    <div className={`${styles.workFilter} ${styles.workCourseFilter}`} data-filter="course"><span aria-hidden="true"><IconBook size={16}/>课程</span><AcademicSelect label="筛选作业课程" value={value.courseId} onChange={courseId=>onChange({courseId})} disabled={busy} options={[{value:'',label:'不限课程'},...courses.map(course=>({value:course.id,label:academicDisplayText(course.name)}))]}/></div>
    <div className={styles.workFilter} data-filter="period" title="按北京时间自然日检索任务截止时间"><span aria-hidden="true"><IconCalendar size={16}/>截止</span><AcademicSelect label="作业截止时间范围" value={value.period} onChange={period=>onChange({period:period as WorkPeriod})} disabled={busy} options={[{value:'all',label:'全部时间'},{value:'today',label:'本日'},{value:'week',label:'本周'},{value:'month',label:'本月'},{value:'date',label:'指定日期'},{value:'range',label:'时间段'},{value:'undated',label:'无截止时间'}]}/></div>
    {value.period==='date' && <div className={styles.workDateInput}><AcademicDate label="作业截止指定日期" value={value.date} onChange={date=>onChange({date})} disabled={busy}/></div>}
    {value.period==='range' && <div className={styles.workRangeInputs} data-work-range><AcademicDate label="作业截止开始日期" value={value.from} onChange={from=>onChange({from})} disabled={busy}/><span>至</span><AcademicDate label="作业截止结束日期" value={value.to} onChange={to=>onChange({to})} disabled={busy}/></div>}
    {active && <button type="button" className={styles.resetWorkFilters} aria-label="清除作业检索" title="清除类型、课程、时间和关键词检索" disabled={busy} onClick={onReset}><IconClose size={16}/></button>}
    <div className={styles.workCreateActions}><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={busy} onClick={()=>onCreate('assignment')}><IconPlus size={16}/>新建作业</button><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={busy} onClick={()=>onCreate('exam')}><IconPlus size={16}/>新建考试</button></div>
  </div>;
}
