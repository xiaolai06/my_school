import type { Task } from '@orulink/shared';
import { IconCheck, IconClose } from '@/components/Icons';
import { taskStatusLabels } from './model';
import styles from './TasksPage.module.css';

const descriptions: Record<Task['status'], string> = {
  open: '待开始：可在详情中开始任务或设为完成',
  in_progress: '进行中：任务已经开始，尚未完成',
  submitted: '待验收：已提交，等待有权限的负责人处理',
  done: '已完成：可按权限重开，完成时间由服务器记录',
  cancelled: '已取消：不代表已完成，可按权限重开',
};
/** Workflow status is the persisted Task state, never inferred from overdue or calendar selection. */
export function TaskStatusBadge({ status }: { status: Task['status'] }) {
  return <span className={styles.badge} data-status={status} title={descriptions[status]}>
    <span className={styles.statusMark} aria-hidden="true">{status==='done'?<IconCheck size={13}/>:status==='cancelled'?<IconClose size={13}/>:null}</span>
    <span>{taskStatusLabels[status]}</span>
  </span>;
}
