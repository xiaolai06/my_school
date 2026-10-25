import { useMemo, useState } from 'react';
import type { AcademicOrganization, OrganizationJoinCode } from '@orulink/shared';
import { OrganizationLogo } from './branding';
import { OrganizationSelect, OrganizationCopyField, OrganizationSection, OrganizationModal } from './controls';
import { JournalDatePicker } from '@/features/journal/JournalControls';
import { IconCalendar, IconChevronDown } from '@/components/Icons';
import { academicLocalParts } from '@orulink/shared';
import { organizationDateWindow, organizationPeriodLabel, type OrganizationPeriod } from './filters';
import { useOrganizationClient } from './context';
import { organizationJoinLink } from './sharing';
import styles from './OrganizationsPage.module.css';

export function OrganizationSwitcher({ organizations, current, onChange, disabled = false }: { organizations: AcademicOrganization[]; current?: AcademicOrganization; onChange: (id: string) => void; disabled?: boolean }) {
  const items = current && !organizations.some(org => org.id === current.id) ? [current, ...organizations] : organizations;
  const byId = useMemo(() => new Map(items.map(org => [org.id, org])), [items]);
  const content = (value: string, expanded = false) => {
    const org = byId.get(value);
    if (!org) return null;
    return <span className={styles.organizationOption}><OrganizationLogo org={org} small/><span><strong>{org.name}</strong>{expanded && <small>{org.type === 'club' ? '社团' : '组织'}{org.category ? ` · ${org.category}` : ''}</small>}</span></span>;
  };
  return <OrganizationSelect label="切换当前组织" value={current?.id ?? ''} options={items.map(org => ({ value: org.id, label: org.name }))} onChange={onChange} disabled={disabled} searchable renderValue={option => content(option.value)} renderOption={option => content(option.value, true)}/>;
}

export function OrganizationTimeFilter({ value, onChange, allowUndated = false, label = '时间检索' }: { value: OrganizationPeriod; onChange: (value: OrganizationPeriod) => void; allowUndated?: boolean; label?: string }) {
  const [open,setOpen]=useState(false),[draft,setDraft]=useState(value),[error,setError]=useState('');
  const today=academicLocalParts(new Date()).date;
  const show=()=>{setDraft({...value,from:value.from||today,to:value.to||today});setError('');setOpen(true);};
  return <div className={styles.timeFilter}><button type="button" className={styles.timeFilterTrigger} data-module-field aria-label={label} aria-haspopup="dialog" onClick={show}><IconCalendar size={17}/><span>{organizationPeriodLabel(value)}</span><IconChevronDown size={16}/></button>{open&&<OrganizationModal title={label} compact onClose={()=>setOpen(false)}><div className={styles.timeFilterForm}>
    <OrganizationSelect label="选择时间范围" value={draft.mode} options={[{value:'all',label:'全部时间'},{value:'today',label:'本日'},{value:'week',label:'本周'},{value:'month',label:'本月'},{value:'date',label:'指定日期'},{value:'range',label:'自选时间段'},...(allowUndated?[{value:'undated',label:'未设时间'}]:[])]} onChange={mode=>{setDraft(current=>({...current,mode:mode as OrganizationPeriod['mode']}));setError('');}}/>
    {['date','range'].includes(draft.mode)&&<div className={styles.formRow}><div className={styles.fieldLabel}>{draft.mode==='date'?'查询日期':'开始日期'}<JournalDatePicker label="时间检索开始日期" value={draft.from} onChange={from=>{setDraft(current=>({...current,from}));setError('');}}/></div>{draft.mode==='range'&&<div className={styles.fieldLabel}>结束日期<JournalDatePicker label="时间检索结束日期" value={draft.to} onChange={to=>{setDraft(current=>({...current,to}));setError('');}}/></div>}</div>}
    <p className={styles.hint}>按北京时间的自然日检索，包含选中结束日期。筛选不会修改记录或原始时间精度。</p>{error&&<p className={styles.error} role="alert">{error}</p>}<div className={styles.formFooter}><button type="button" className={styles.secondary} data-module-button="secondary" onClick={()=>setOpen(false)}>取消</button><button type="button" className={styles.primary} data-module-button="primary" onClick={()=>{try{organizationDateWindow(draft);onChange(draft);setOpen(false);}catch(cause){setError(cause instanceof Error?cause.message:'时间范围无效');}}}>应用筛选</button></div>
  </div></OrganizationModal>}</div>;
}

export function OrganizationSharePanel({ organization, code, busy, error, onGenerate, defaultOpen = true }: { organization: AcademicOrganization; code: OrganizationJoinCode | null; busy: boolean; error: string; onGenerate: () => void; defaultOpen?: boolean }) {
  const client = useOrganizationClient();
  const link = code ? organizationJoinLink(window.location.origin, code.code, client.mode) : '';
  const expired = !!code && Date.parse(code.expiresAt) <= Date.now();
  return <OrganizationSection title="分享加入入口" className={styles.sharePanel} defaultOpen={defaultOpen}>
    <p className={styles.hint}>分享加入码或链接，对方提交介绍后仍须由负责人审核。组织编号只用于识别。</p>
    <OrganizationCopyField label="组织编号" value={organization.id}/>
    <div className={styles.joinGenerateRow}><span>{organization.joinMode === 'approval' ? '加入码有效 7 天，重新生成会使旧码失效。' : '当前仅允许账号邀请；可在组织资料中开启申请加入。'}</span><button type="button" className={styles.primarySmall} data-module-button="primary" disabled={busy || organization.joinMode !== 'approval'} onClick={onGenerate}>{busy ? '正在生成…' : code ? '重新生成申请码' : '生成申请码'}</button></div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {code && <div className={styles.shareFields}><OrganizationCopyField label="组织加入码" value={code.code}/><OrganizationCopyField label="组织加入链接" value={link}/><p className={styles.hint}>{expired ? '此加入码已经过期，请重新生成。' : `有效至 ${new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(code.expiresAt))}`}</p></div>}
  </OrganizationSection>;
}
