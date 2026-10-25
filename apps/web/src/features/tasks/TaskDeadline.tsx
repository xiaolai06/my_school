import { taskDeadlineParts } from './model';
import styles from './TasksPage.module.css';

/** A readable deadline, without inferring a missing date or changing its precision. */
export function TaskDeadline({value}: {value:string | null}) {
  const parts=taskDeadlineParts(value);
  if (!parts || !value) return <span className={styles.noDeadline} data-task-no-deadline>未设截止时间</span>;
  return <time className={styles.deadlineValue} data-task-deadline dateTime={value} aria-label={`${parts.date} ${parts.weekday} ${parts.time}，北京时间`}>
    <span className={styles.deadlineDate}>{parts.date}</span>
    <span className={styles.deadlineClock}>{parts.weekday}<span aria-hidden="true"> · </span>{parts.time}<span className="sr-only"> 北京时间</span></span>
  </time>;
}
