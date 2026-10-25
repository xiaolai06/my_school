import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { academicLocalParts, type AcademicSnapshot, type Contact } from '@orulink/shared';
import { IconArrowRight, IconUsers } from '@/components/Icons';
import styles from './AcademicsPage.module.css';

type View = 'incoming' | 'sent' | 'accepted' | 'organizations';
type Confirmation = { title: string; description: string; label: string; danger?: boolean; perform: () => Promise<void> };
const shortDate = (value: string) => { const part = academicLocalParts(value); return `${part.date} ${part.time}`; };
const emptyMessages = {
  incoming: { title: '没有等待你处理的申请', description: '别人向你发送联系人申请后，会在这里显示；组织邀请请到校园组织处理。' },
  sent: { title: '还没有发出协作申请', description: '发送申请后，这里会显示等待通过、已通过或被婉拒的状态。' },
  accepted: { title: '还没有已通过的联系人', description: '对方同意后会在这里出现。你也可以先创建只包含自己的项目。' },
  organizations: { title: '', description: '' },
};

/** Contacts are consented collaborators; campus membership is managed by the organization module. */
export function CollaborationPanel({ data, userId, busy, onAction, onConfirm, onRefresh }: {
  data: AcademicSnapshot; userId: string; busy: boolean; onAction: (path: string, body: Record<string, unknown>, method?: 'POST' | 'DELETE') => Promise<void>;
  onConfirm: (value: Confirmation) => void; onRefresh: () => Promise<void>;
}) {
  const [view, setView] = useState<View>('sent'), [identifier, setIdentifier] = useState(''), [error, setError] = useState(''), [refreshing, setRefreshing] = useState(false);
  const latest = useRef({ onRefresh, busy }); latest.current = { onRefresh, busy };
  const mounted = useRef(false), reading = useRef(false);
  const reload = async () => {
    if (!mounted.current || latest.current.busy || reading.current) return;
    reading.current = true; setRefreshing(true);
    try { await latest.current.onRefresh(); if (mounted.current) setError(''); }
    catch (cause) { if (mounted.current && !(cause instanceof DOMException && cause.name === 'AbortError')) setError(cause instanceof Error ? cause.message : '申请读取失败，请重试'); }
    finally { reading.current = false; if (mounted.current) setRefreshing(false); }
  };
  const reloadRef = useRef(reload); reloadRef.current = reload;
  useEffect(() => {
    mounted.current = true;
    const refreshVisible = () => { if (document.visibilityState === 'visible') void reloadRef.current(); };
    refreshVisible(); const timer = window.setInterval(refreshVisible, 30000);
    window.addEventListener('focus', refreshVisible); document.addEventListener('visibilitychange', refreshVisible);
    return () => { mounted.current = false; window.clearInterval(timer); window.removeEventListener('focus', refreshVisible); document.removeEventListener('visibilitychange', refreshVisible); };
  }, []);
  const incoming = data.contacts.filter(contact => contact.recipientUserId === userId && contact.state === 'pending');
  const sent = data.contacts.filter(contact => contact.requesterUserId === userId);
  const accepted = data.contacts.filter(contact => contact.state === 'accepted');
  const invitations = data.invitations.filter(invite => invite.state === 'pending' && invite.targetUserId === userId && invite.expiresAt > new Date().toISOString());
  const tabs = [{ id: 'sent', label: '我发出的', count: sent.length }, { id: 'incoming', label: '待我处理', count: incoming.length }, { id: 'accepted', label: '已通过', count: accepted.length }, { id: 'organizations', label: '校园组织', count: data.organizations.length }] as const;
  const items = { incoming, sent, accepted, organizations: [] }[view];
  const run = async (path: string, body: Record<string, unknown>) => { try { setError(''); await onAction(path, body); return true; } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : '操作失败，输入已保留'); return false; } };
  const submit = async (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (busy || !identifier.trim()) return; if (await run('/api/v1/contacts', { identifier: identifier.trim() }) && mounted.current) { setIdentifier(''); setView('sent'); } };
  const stateLabel = (contact: Contact) => {
    if (contact.state === 'accepted') return '已通过';
    if (contact.state === 'pending') return contact.requesterUserId === userId ? '等待对方通过' : '等待我处理';
    if (contact.state === 'declined') return contact.requesterUserId === userId ? '对方已婉拒' : '我已婉拒';
    return '关系已解除';
  };
  return <div className={styles.collaboration} data-collaboration-panel>
    <div className={styles.collaborationGuide}><div><strong>学习协作，用项目组织</strong><p>课程学习或临时小组先创建项目，再从已通过联系人中选择伙伴；不需要额外创建“团队”。</p></div><div><strong>校园组织，统一管理</strong><p>社团、学生组织与成员职务都在“社团与组织”维护。联系人申请不等于组织加入申请；组织申请与审核请在组织页面查看，通过联系也不会自动加入项目。</p></div></div>
    <form className={styles.collaborationInvite} noValidate onSubmit={event => void submit(event)}><label className={styles.field}><span>添加协作联系人</span><input aria-label="协作联系人账号" value={identifier} onChange={event => setIdentifier(event.target.value)} maxLength={200} placeholder="对方完整学号或邮箱" disabled={busy}/></label><button type="submit" className={styles.primaryButton} data-module-button="primary" disabled={busy || !identifier.trim()}>发送协作申请</button></form>
    <div className={styles.collaborationHeading}><div className={styles.collaborationTabs} role="tablist" aria-label="协作申请视图">{tabs.map((tab,index) => <button type="button" key={tab.id} id={`collaboration-tab-${tab.id}`} role="tab" aria-selected={view === tab.id} aria-controls="collaboration-list" tabIndex={view === tab.id ? 0 : -1} onClick={() => setView(tab.id)} onKeyDown={event => { if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return; event.preventDefault(); let i=(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length; if(event.key==='Home')i=0; if(event.key==='End')i=tabs.length-1; setView(tabs[i]!.id); document.getElementById(`collaboration-tab-${tabs[i]!.id}`)?.focus(); }}>{tab.label}<span>{tab.count}</span></button>)}</div><button type="button" className={styles.textButton} disabled={busy || refreshing} onClick={() => void reload()}>{refreshing ? '正在更新…' : '刷新申请'}</button></div>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    <div id="collaboration-list" role="tabpanel" aria-labelledby={`collaboration-tab-${view}`} className={styles.collaborationList}>
      {['incoming','sent','accepted'].includes(view) && <>{items.map(contact => <article key={contact.id} className={styles.applicationCard} data-contact-id={contact.id}><div className={styles.applicationPerson}><span className={styles.personAvatar}>{contact.person.name.slice(0,1) || '同'}</span><div><strong>{contact.person.name}</strong><p>{contact.requesterUserId === userId ? '我发出的申请' : '我收到的申请'} · {shortDate(contact.createdAt)}</p></div><span className={`${styles.applicationStatus} ${contact.state==='accepted'?styles.applicationAccepted:''}`}>{stateLabel(contact)}</span></div>{contact.state==='accepted'?<p className={styles.hint}>通过于 {shortDate(contact.updatedAt)} · 可以在创建或编辑项目时选择这位伙伴。</p>:null}<div className={styles.applicationActions}>
        {contact.state==='pending' && contact.recipientUserId===userId ? <><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={busy} onClick={() => void run(`/api/v1/contacts/${contact.id}/decline`,{expectedVersion:contact.version})}>婉拒申请</button><button type="button" className={styles.primaryButton} data-module-button="primary" disabled={busy} onClick={() => { void run(`/api/v1/contacts/${contact.id}/accept`,{expectedVersion:contact.version}).then(ok => { if (ok && mounted.current) setView('accepted'); }); }}>通过申请</button></> : null}
        {contact.state==='pending' && contact.requesterUserId===userId ? <button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={busy} onClick={() => onConfirm({title:'撤回这条协作申请？',description:'对方将不能再处理这条申请。撤回不会删除课程、项目或其他联系人。',label:'确认撤回',perform:()=>onAction(`/api/v1/contacts/${contact.id}`,{expectedVersion:contact.version},'DELETE')})}>撤回申请</button> : null}
        {contact.state==='accepted' ? <button type="button" className={styles.dangerButton} data-module-button="danger" disabled={busy} onClick={() => onConfirm({title:'解除联系人关系？',description:'没有共同校园组织的项目访问权限会立即失效，但不会退出校园组织或删除项目。',label:'确认解除',danger:true,perform:()=>onAction(`/api/v1/contacts/${contact.id}`,{expectedVersion:contact.version},'DELETE')})}>解除联系</button> : null}
        {contact.state==='declined' && contact.requesterUserId===userId && !data.contacts.some(other=>other.person.id===contact.person.id&&['pending','accepted'].includes(other.state)) ? <p className={styles.hint}>如需再次联系，可在上方输入对方账号重新申请。</p> : null}
      </div></article>)}{items.length === 0 && <div className={styles.collaborationEmpty}><IconUsers size={30}/><h3>{emptyMessages[view].title}</h3><p>{emptyMessages[view].description}</p></div>}</>}
      {view === 'organizations' && <>
        <div className={styles.organizationBridge}><div><strong>与“社团与组织”共用同一份成员关系</strong><p>这里不再单独创建团队。已有组织会保留，可作为组织项目归属；新建、加入和邀请统一前往组织页面。</p></div><Link className={styles.secondaryButton} data-module-button="secondary" to="/app/organizations?demo=0" target="_blank" rel="noopener noreferrer" aria-disabled={busy} onClick={event=>{if(busy)event.preventDefault();}}>打开社团与组织<IconArrowRight size={15}/></Link></div>
        {invitations.length ? <div className={styles.organizationInvitation}><strong>你有 {invitations.length} 条待处理组织邀请</strong><p>{invitations.map(invite=>invite.organizationName??'受邀组织').join('、')}</p><Link className={styles.textButton} to="/app/organizations?demo=0" target="_blank" rel="noopener noreferrer">前往查看并处理邀请<IconArrowRight size={14}/></Link></div> : null}
        {data.organizations.map(org=><article className={styles.organizationRow} key={org.id} data-collaboration-org={org.id}><span className={styles.personAvatar}><IconUsers size={20}/></span><div><strong>{org.name}</strong><p>{org.type==='club'?'兴趣社团':'校园组织'} · {org.ownerUserId===userId?'我是负责人':'我已加入'} · 可创建归属本组织的项目</p></div><Link className={styles.textButton} to={`/app/organizations?demo=0&organization=${encodeURIComponent(org.id)}`} target="_blank" rel="noopener noreferrer">查看组织<IconArrowRight size={14}/></Link></article>)}{data.organizations.length === 0 && <p className={styles.hint}>尚未加入校园组织，不影响个人学习项目或已通过联系人的协作。</p>}
      </>}
    </div><p className={styles.hint}>仅使用完整学号或邮箱精确匹配，不公开全校账号目录。当前窗口每30秒更新申请，重新回到窗口也会刷新。</p>
  </div>;
}
