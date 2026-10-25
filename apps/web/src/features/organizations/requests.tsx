import { useId, useState, type ReactNode } from 'react';
import { academicLocalParts, type AcademicInvitation, type OrganizationApplication } from '@orulink/shared';
import { IconBell, IconUsers } from '@/components/Icons';
import { OrganizationCopyField, OrganizationModal } from './controls';
import styles from './OrganizationsPage.module.css';

const roles = { owner: '负责人', manager: '管理员', member: '普通成员' };
const applicationStatus = { pending: '等待审核', accepted: '已同意加入', declined: '未通过', withdrawn: '已撤回' };
const invitationStatus = { pending: '等待接受', accepted: '已接受', declined: '已婉拒', revoked: '已撤回', expired: '已过期' };
const shortDate = (value: string) => { const parts = academicLocalParts(value); return `${Number(parts.date.slice(5, 7))}月${Number(parts.date.slice(8))}日 ${parts.time}`; };
export const invitationState = (invite: AcademicInvitation) => invite.state === 'pending' && Date.parse(invite.expiresAt) <= Date.now() ? 'expired' : invite.state;
export interface PersonalRequestsProps {
  invitations: AcademicInvitation[];
  applications: OrganizationApplication[];
  busy: boolean;
  error?: string;
  loading?: boolean;
  loadError?: string;
  act: (path: string, body: unknown, method?: 'POST' | 'PATCH' | 'DELETE') => Promise<boolean>;
  select: (id: string) => void;
}

export function OrganizationRequestButton({ count, results = 0, disabled, onClick }: { count: number; results?: number; disabled?: boolean; onClick: () => void }) {
  return <button type="button" className={styles.requestTrigger} data-module-button="secondary" aria-haspopup="dialog" disabled={disabled} onClick={onClick} aria-label={`申请与邀请，${count} 项待处理${results ? `，${results} 条申请结果` : ''}`}>
    <IconBell size={17} /><span>申请与邀请</span>{count > 0 && <span className={styles.requestBadge}>{count > 99 ? '99+' : count}</span>}{results > 0 && <span className={styles.resultBadge}>有申请结果</span>}
  </button>;
}

export interface RequestSection { id: string; label: string; count: number; content: ReactNode }
export function OrganizationRequestCenter({ sections, initialTab, busy, error, onClose }: { sections: RequestSection[]; initialTab?: string; busy: boolean; error?: string; onClose: () => void }) {
  const [selected, setSelected] = useState(initialTab ?? sections[0]?.id), id = useId();
  const current = sections.find(section => section.id === selected) ?? sections[0];
  return <OrganizationModal title="申请与邀请" busy={busy} onClose={onClose}>
    <div className={styles.requestCenter}>
      <div className={styles.requestTabs} role="tablist" aria-label="申请与邀请分类" onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = sections.findIndex(section => section.id === current?.id);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + sections.length) % sections.length;
        const section = sections[next]; if (section) { setSelected(section.id); document.getElementById(`${id}-${section.id}`)?.focus(); }
      }}>
        {sections.map(section => <button key={section.id} id={`${id}-${section.id}`} type="button" role="tab" aria-selected={current?.id === section.id} aria-controls={`${id}-panel`} tabIndex={current?.id === section.id ? 0 : -1} onClick={() => setSelected(section.id)}>{section.label}<span>{section.count}</span></button>)}
      </div>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${current?.id}`} className={styles.requestContent}>{current?.content}</div>
    </div>
  </OrganizationModal>;
}

function RequestEmpty({ title, description }: { title: string; description: string }) {
  return <div className={styles.requestEmpty}><span className={styles.requestIcon}><IconUsers size={24} /></span><h3>{title}</h3><p>{description}</p></div>;
}

export function PersonalRequestList({ kind, invitations, applications, busy, loading, loadError, act, select }: PersonalRequestsProps & { kind: 'invitations' | 'applications' }) {
  if (loadError) return <p role="alert" className={styles.error}>申请与邀请暂时读取失败：{loadError}</p>;
  if (loading) return <p role="status" className={styles.hint}>正在读取申请与邀请…</p>;
  if (kind === 'invitations') return invitations.length ? <div className={styles.requestList}>{invitations.map(invite => {
    const state = invitationState(invite);
    return <article className={styles.invitation} key={invite.id}>
      <span className={styles.requestIcon}><IconUsers size={21} /></span>
      <div><strong>{invite.organizationName ?? '组织邀请'}</strong><p>{invite.jobTitle === roles[invite.role] ? roles[invite.role] : `${invite.jobTitle} · ${roles[invite.role]}`}</p><p><b>{shortDate(invite.expiresAt)}</b> 前有效</p></div>
      <span className={state === 'accepted' ? styles.greenBadge : styles.badge}>{invitationStatus[state]}</span>
      {state === 'pending' && <div className={styles.actions}>
        <button className={styles.secondary} data-module-button="secondary" disabled={busy} onClick={() => void act(`/api/v1/invitations/${invite.id}/decline`, { expectedVersion: invite.version })}>婉拒</button>
        <button className={styles.primarySmall} data-module-button="primary" disabled={busy} onClick={() => void act(`/api/v1/invitations/${invite.id}/accept`, { expectedVersion: invite.version }).then(ok => { if (ok) select(invite.organizationId); })}>接受并进入</button>
      </div>}
    </article>;
  })}</div> : <RequestEmpty title="暂时没有收到邀请" description="收到组织邀请后，可在这里查看并决定是否加入。" />;
  return applications.length ? <div className={styles.requestList}>{applications.map(application => <article className={styles.invitation} key={application.id}>
    <span className={styles.requestIcon}><IconUsers size={21} /></span>
    <div><strong>{application.organizationName}</strong><p>{shortDate(application.createdAt)} 提交</p><details className={styles.detailDisclosure}><summary>申请介绍与回复</summary><p className={styles.preserve}>{application.message}</p>{application.reviewNote && <p>组织回复：{application.reviewNote}</p>}<OrganizationCopyField label="申请编号" value={application.id} compact /></details></div>
    <span className={application.state === 'accepted' ? styles.greenBadge : styles.badge}>{applicationStatus[application.state]}</span>
    {application.state === 'pending' && <button className={styles.secondary} data-module-button="secondary" disabled={busy} onClick={() => void act(`/api/v1/organization-applications/${application.id}/withdraw`, { expectedVersion: application.version })}>撤回申请</button>}
  </article>)}</div> : <RequestEmpty title="还没有加入申请" description="通过组织分享的申请码提交申请后，可在这里查看审核结果。" />;
}
