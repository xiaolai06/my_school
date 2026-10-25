import { useRef, useState, type FormEvent } from 'react';
import { academicMonday, addAcademicDays, academicLocalParts, academicUtc, z, termCreate, termPatch, courseCreate, coursePatch, projectCreate, projectPatch, type AcademicSnapshot, type Course, type CourseRule, type Project, type Term } from '@orulink/shared';
import { IconCheck } from '@/components/Icons';
import { AcademicDate, AcademicDateTime, AcademicSelect, AcademicTime } from './controls';
import styles from './AcademicsPage.module.css';
import { fixedDateRule, fixedRuleDate } from './schedule';
import { academicDisplayText, academicDisplayTags, academicSubmittedText, academicSubmittedTags } from './presentation';

const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const colors = [{ value: '#347cf0', label: '晴空蓝' }, { value: '#3977b7', label: '湖水蓝' }, { value: '#7d6bd1', label: '鸢尾紫' }, { value: '#278569', label: '薄荷绿' }, { value: '#b66a32', label: '杏橙色' }, { value: '#bc5876', label: '蔷薇粉' }, { value: '#486681', label: '蓝灰色' }, { value: '#88548c', label: '暮光紫' }];
const read = (form: FormData, name: string) => String(form.get(name) ?? '').trim();
export type EditorSave = (body: Record<string, unknown>, key: string) => Promise<void>;
function useSubmit(save: EditorSave, schema: z.ZodTypeAny) {
  const [error, setError] = useState(''); const retry = useRef({ body: '', key: '' });
  const submit = async (event: FormEvent<HTMLFormElement>, build: (form: FormData) => Record<string, unknown>) => {
    event.preventDefault(); setError('');
    try { const body = build(new FormData(event.currentTarget)); const parsed = schema.safeParse(body); if (!parsed.success) throw new Error(parsed.error.issues.map(issue => issue.message).join('；')); const fingerprint = JSON.stringify(body); if (retry.current.body !== fingerprint) retry.current = { body: fingerprint, key: `academic_${crypto.randomUUID()}` }; await save(body, retry.current.key); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败，输入已保留'); }
  };
  return { error, submit };
}

export function TermEditor({ entity, busy, onSave }: { entity?: Term; busy: boolean; onSave: EditorSave }) {
  const state = useSubmit(onSave, entity ? termPatch : termCreate), start = academicMonday(academicLocalParts(new Date()).date);
  const [startsOn, setStartsOn] = useState(entity?.startsOn ?? start), [endsOn, setEndsOn] = useState(entity?.endsOn ?? addAcademicDays(start, 111));
  const [teachingWeekStart, setTeachingWeekStart] = useState(entity?.teachingWeekStart ?? start);
  return <form noValidate className={styles.form} onSubmit={event => void state.submit(event, form => {
    if (!startsOn || !endsOn || !teachingWeekStart) throw new Error('请填写学期起止日期与第一教学周的周一');
    return { name: academicSubmittedText(read(form,'name'),entity?.name), startsOn, endsOn, teachingWeekStart, timezone: read(form, 'timezone'), ...(entity ? { expectedVersion: entity.version } : {}) };
  })}>
    {state.error ? <p role="alert" className={styles.error}>{state.error}</p> : null}
    <label>学期名称<input required name="name" aria-label="学期名称" maxLength={100} defaultValue={entity ? academicDisplayText(entity.name) : `${new Date().getFullYear()} 学期（手动）`} disabled={busy} /></label>
    <div className={styles.formRow}><div className={styles.field}><span>开学日期</span><AcademicDate label="开学日期" value={startsOn} onChange={setStartsOn} disabled={busy} /></div><div className={styles.field}><span>结束日期</span><AcademicDate label="学期结束日期" value={endsOn} onChange={setEndsOn} disabled={busy} /></div></div>
    <div className={styles.formRow}><div className={styles.field}><span>第一教学周的周一</span><AcademicDate label="第一教学周周一" value={teachingWeekStart} onChange={setTeachingWeekStart} disabled={busy} /></div><label>课程时区<input required name="timezone" aria-label="课程时区" defaultValue={entity?.timezone ?? 'Asia/Shanghai'} disabled={busy} /></label></div>
    <p className={styles.hint}>第一周从开学所在周的周一开始。修改学期时会重新校验已有课程，不会忽略课程冲突。</p>
    <footer className={styles.formFooter}><span className={styles.hint}>课程与教学周使用同一份学期设置。</span><button type="submit" className={styles.primaryButton} data-module-button="primary" disabled={busy}>{busy ? '正在保存…' : entity ? '保存学期' : '创建学期'}</button></footer>
  </form>;
}

interface RuleDraft { key: string; kind: 'weekly' | 'fixed'; fixedDate: string; weekday: number; startLocalTime: string; endLocalTime: string; startWeek: number; endWeek: number; weekParity: 'all' | 'odd' | 'even'; location: string }
export function CourseEditor({ data, entity, termId, busy, onSave, onTerm }: { data: AcademicSnapshot; entity?: Course; termId: string; busy: boolean; onSave: EditorSave; onTerm: () => void }) {
  const state = useSubmit(onSave, entity ? coursePatch : courseCreate);
  const [selectedTerm, setSelectedTerm] = useState(entity?.termId ?? termId), [color, setColor] = useState(entity?.color ?? '#347cf0');
  const initial = data.rules.filter(rule => rule.courseId === entity?.id);
  const actualTerm = data.terms.find(term => term.id === (selectedTerm || termId));
  const today = academicLocalParts(new Date()).date;
  const defaultDate = actualTerm && (today < actualTerm.startsOn || today > actualTerm.endsOn) ? actualTerm.startsOn : today;
  const draft = (rule?: CourseRule, kind: RuleDraft['kind'] = 'weekly'): RuleDraft => {
    const date = rule ? fixedRuleDate(rule, actualTerm) : null;
    return { key: crypto.randomUUID(), kind: date ? 'fixed' : kind, fixedDate: date ?? defaultDate, weekday: rule?.weekday ?? 1, startLocalTime: rule?.startLocalTime ?? '08:00', endLocalTime: rule?.endLocalTime ?? '09:40', startWeek: rule?.startWeek ?? 1, endWeek: rule?.endWeek ?? 16, weekParity: rule?.weekParity ?? 'all', location: rule?.location ?? '' };
  };
  const [rules, setRules] = useState(() => initial.length ? initial.map(rule => draft(rule)) : [draft()]);
  const changeRule = (key: string, patch: Partial<RuleDraft>) => setRules(values => values.map(rule => rule.key === key ? { ...rule, ...patch } : rule));
  return <form noValidate className={styles.form} onSubmit={event => void state.submit(event, form => {
    if (!rules.length) throw new Error('至少添加一条上课安排');
    const nextRules = rules.map(rule => {
      const time = { startLocalTime: rule.startLocalTime, endLocalTime: rule.endLocalTime, location: academicSubmittedText(read(form,`room-${rule.key}`),rule.location) };
      if (rule.kind === 'fixed') return fixedDateRule(rule.fixedDate, actualTerm, time);
      return { weekday: rule.weekday, ...time, startWeek: Number(read(form, `from-${rule.key}`)), endWeek: Number(read(form, `to-${rule.key}`)), weekParity: rule.weekParity };
    });
    const originalRules = initial.map(rule => ({ weekday: rule.weekday, startLocalTime: rule.startLocalTime, endLocalTime: rule.endLocalTime, startWeek: rule.startWeek, endWeek: rule.endWeek, weekParity: rule.weekParity, location: rule.location }));
    const comparable = (values: typeof nextRules) => values.map(rule => [rule.weekday, rule.startLocalTime, rule.endLocalTime, rule.startWeek, rule.endWeek, rule.weekParity, rule.location]);
    const changed = !entity || JSON.stringify(comparable(nextRules)) !== JSON.stringify(comparable(originalRules));
    return { termId: selectedTerm || termId, name: academicSubmittedText(read(form,'name'),entity?.name), teacherNote: academicSubmittedText(read(form,'teacherNote'),entity?.teacherNote), location: academicSubmittedText(read(form,'location'),entity?.location), color, ...(changed ? { rules: nextRules } : {}), ...(entity ? { expectedVersion: entity.version } : {}) };
  })}>
    {state.error ? <p className={styles.error} role="alert">{state.error}（输入已保留）</p> : null}
    {!data.terms.length ? <p className={styles.notice}>请先建立学期。<button type="button" className={styles.textButton} onClick={onTerm}>新建学期</button></p> : null}
    <div className={styles.editorGrid}><section className={styles.editorSection}><h3>课程信息</h3>
      <div className={styles.field}><span>所属学期</span><AcademicSelect label="所属学期" value={selectedTerm || termId} onChange={setSelectedTerm} disabled={busy || !!entity} options={[{ value: '', label: '请选择学期' }, ...data.terms.map(term => ({ value: term.id, label: academicDisplayText(term.name) }))]} />{entity ? <small className={styles.hint}>已有课程保留原学期，教学周和作业关联不会丢失。</small> : null}</div>
      <label>课程名称<input required name="name" aria-label="课程名称" maxLength={150} defaultValue={entity ? academicDisplayText(entity.name) : ''} placeholder="例如：数据结构与算法" disabled={busy} /></label>
      <label>任课老师<input required name="teacherNote" aria-label="任课老师" maxLength={200} defaultValue={entity ? academicDisplayText(entity.teacherNote) : ''} placeholder="例如：张老师" disabled={busy} /></label>
      <label>上课地点<input required name="location" aria-label="上课地点" maxLength={200} defaultValue={entity ? academicDisplayText(entity.location) : ''} placeholder="例如：教学楼 A301" disabled={busy} /></label>
      <div className={styles.field}><span>课程标识色</span><div className={styles.colorPicker} role="group" aria-label="课程颜色">{colors.map(option => <button key={option.value} type="button" aria-label={option.label} aria-pressed={color.toLowerCase() === option.value} style={{ background: option.value }} disabled={busy} onClick={() => setColor(option.value)}>{color.toLowerCase() === option.value ? <IconCheck size={17} /> : null}</button>)}</div><input aria-label="自定义课程色值" value={color} maxLength={7} onChange={event => setColor(event.target.value)} disabled={busy} placeholder="#347cf0" /></div>
    </section><section className={styles.editorSection}><div className={styles.sectionHeading}><h3>上课安排</h3><div className={styles.inlineActions}><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={busy || rules.length >= 20} onClick={() => setRules(values => [...values, draft()])}>＋添加时间段</button><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={busy || rules.length >= 20 || !actualTerm} onClick={() => setRules(values => [...values, draft(undefined, 'fixed')])}>＋添加固定时间</button></div></div>
      {rules.map((rule, index) => <fieldset key={rule.key} className={styles.ruleEditor}><legend>{rule.kind === 'fixed' ? '固定时间' : '时间段'} {index + 1}</legend>
        <div className={styles.ruleRow}>{rule.kind === 'fixed' ? <div className={styles.field}><span>上课日期（仅这一天）</span><AcademicDate label={`固定时间${index + 1}日期`} value={rule.fixedDate} onChange={value => changeRule(rule.key, { fixedDate: value })} disabled={busy}/></div> : <div className={styles.field}><span>星期</span><AcademicSelect label={`时间段${index + 1}星期`} value={String(rule.weekday)} onChange={value => changeRule(rule.key, { weekday: Number(value) })} disabled={busy} options={weekdays.map((day, i) => ({ value: String(i + 1), label: day }))} /></div>}<div className={styles.field}><span>开始时间</span><AcademicTime label={`时间段${index + 1}开始`} value={rule.startLocalTime} onChange={value => changeRule(rule.key, { startLocalTime: value })} disabled={busy} /></div><div className={styles.field}><span>结束时间</span><AcademicTime label={`时间段${index + 1}结束`} value={rule.endLocalTime} onChange={value => changeRule(rule.key, { endLocalTime: value })} disabled={busy} /></div></div>
        {rule.kind === 'weekly' ? <div className={styles.ruleRow}><label>开始周<input required type="number" min={1} max={60} name={`from-${rule.key}`} aria-label={`时间段${index + 1}开始周`} defaultValue={rule.startWeek} disabled={busy} /></label><label>结束周<input required type="number" min={1} max={60} name={`to-${rule.key}`} aria-label={`时间段${index + 1}结束周`} defaultValue={rule.endWeek} disabled={busy} /></label><div className={styles.field}><span>教学周</span><AcademicSelect label={`时间段${index + 1}单双周`} value={rule.weekParity} onChange={value => changeRule(rule.key, { weekParity: value as RuleDraft['weekParity'] })} disabled={busy} options={[{ value: 'all', label: '每周' }, { value: 'odd', label: '单周' }, { value: 'even', label: '双周' }]} /></div></div> : <p className={styles.hint}>固定日期只生成一次上课安排，不按每周重复。</p>}
        <label>此时间段地点<input maxLength={200} name={`room-${rule.key}`} aria-label={`时间段${index + 1}地点`} defaultValue={academicDisplayText(rule.location)} disabled={busy} placeholder="留空使用课程上课地点" /></label>
        <button type="button" className={styles.dangerButton} data-module-button="danger" disabled={busy || rules.length === 1} onClick={() => setRules(values => values.filter(value => value.key !== rule.key))}>{rule.kind === 'fixed' ? '删除固定时间' : '删除时间段'}</button>
      </fieldset>)}
    </section></div>
    <footer className={styles.formFooter}><span className={styles.hint}>每周时间段与一次性固定日期可以组合；保存时统一校验学期范围、起止时间与课表冲突。</span><button type="submit" className={styles.primaryButton} data-module-button="primary" disabled={busy || !(selectedTerm || termId)}>{busy ? '正在保存…' : entity ? '保存课程' : '创建课程'}</button></footer>
  </form>;
}

export function ProjectEditor({ data, userId, entity, busy, onSave, onPeople }: { data: AcademicSnapshot; userId: string; entity?: Project; busy: boolean; onSave: EditorSave; onPeople: () => void }) {
  const state = useSubmit(onSave, entity ? projectPatch : projectCreate), [organization, setOrganization] = useState(entity?.scope.organizationId ?? '');
  const [members, setMembers] = useState(new Set(entity?.memberIds ?? [userId])), [memberSearch, setMemberSearch] = useState('');
  const [courseId, setCourseId] = useState(entity?.courseId ?? ''), [status, setStatus] = useState(entity?.status ?? 'active');
  const due = entity?.dueAt ? academicLocalParts(entity.dueAt) : null;
  const [deadline, setDeadline] = useState(due ? `${due.date}T${due.time}` : '');
  const candidates = data.people.filter(person => (person.id === userId || !organization || person.organizationIds.includes(organization)) && person.name.toLowerCase().includes(memberSearch.toLowerCase()));
  return <form noValidate className={styles.form} onSubmit={event => void state.submit(event, form => ({
    name: academicSubmittedText(read(form,'name'),entity?.name), description: academicSubmittedText(read(form,'description'),entity?.description), tags: academicSubmittedTags(read(form,'tags').split(/[,，、\n]/).map(value=>value.trim()).filter(Boolean),entity?.tags), scope: organization ? { kind: 'organization', organizationId: organization } : { kind: 'personal', organizationId: null }, courseId: courseId || null, dueAt: deadline ? academicUtc(deadline.slice(0, 10), deadline.slice(11, 16), 'Asia/Shanghai') : null, memberIds: [...members], ...(entity ? { expectedVersion: entity.version, status } : {}),
  }))}>
    {state.error ? <p className={styles.error} role="alert">{state.error}（草稿已保留）</p> : null}
    <div className={styles.editorGrid}><section className={styles.editorSection}><h3>项目内容</h3>
      <label>项目名称<input required name="name" aria-label="项目名称" maxLength={150} defaultValue={entity ? academicDisplayText(entity.name) : ''} placeholder="例如：校园助手 App 设计" disabled={busy} /></label>
      <label>项目介绍<textarea name="description" aria-label="项目介绍" rows={5} maxLength={5000} defaultValue={entity ? academicDisplayText(entity.description) : ''} placeholder="项目目标、背景与预期成果" disabled={busy} /></label>
      <label>项目标签<input name="tags" aria-label="项目标签" maxLength={370} defaultValue={entity ? academicDisplayTags(entity.tags).join('，') : ''} placeholder="课程实践，校园服务（最多12个）" disabled={busy} /></label>
      <div className={styles.field}><span>关联课程（可选）</span><AcademicSelect label="项目关联课程" value={courseId} onChange={setCourseId} disabled={busy} options={[{ value: '', label: '不关联课程' }, ...data.courses.map(course => ({ value: course.id, label: academicDisplayText(course.name) }))]} /></div>
      <div className={styles.field}><span>项目截止（北京时间）</span><AcademicDateTime label="项目截止" value={deadline} onChange={setDeadline} disabled={busy} /></div>
      {entity ? <div className={styles.field}><span>项目状态</span><AcademicSelect label="项目状态" value={status} onChange={value => setStatus(value as Project['status'])} disabled={busy} options={[{ value: 'active', label: '进行中' }, { value: 'completed', label: '已完成' }, { value: 'archived', label: '已归档' }]} /></div> : null}
    </section><section className={styles.editorSection}><div className={styles.sectionHeading}><h3>项目成员</h3><button type="button" className={styles.textButton} onClick={onPeople} disabled={busy}>查看协作申请</button></div>
      <div className={styles.field}><span>项目归属</span><AcademicSelect label="项目归属" value={organization} onChange={value => { setOrganization(value); setMembers(new Set([userId])); }} disabled={busy} options={[{ value: '', label: '个人 / 学习协作项目' }, ...data.organizations.map(org => ({ value: org.id, label: `组织项目 · ${org.name}` }))]} /></div>
      <input aria-label="搜索项目成员" value={memberSearch} onChange={event => setMemberSearch(event.target.value)} placeholder="按姓名快速选择" disabled={busy} />
      <div className={styles.memberPicker}>{candidates.map(person => <label key={person.id} className={styles.memberOption}><input type="checkbox" checked={members.has(person.id)} disabled={busy || person.id === userId} onChange={event => setMembers(previous => { const value = new Set(previous); if (event.target.checked) value.add(person.id); else value.delete(person.id); return value; })} />{person.name}{person.id === userId ? '（我）' : ''}</label>)}{entity?.memberIds.filter(id => !data.people.some(person => person.id === id)).map(id => <label key={id} className={styles.memberOption}><input type="checkbox" checked={members.has(id)} disabled={busy} onChange={event => setMembers(previous => { const value = new Set(previous); if (event.target.checked) value.add(id); else value.delete(id); return value; })} />关系已失效成员（可移除）</label>)}</div>
      <p className={styles.hint}>默认包含自己。个人项目可选择已通过联系人或共同组织伙伴；组织项目仅选择该组织的真实成员，不会自动把整个组织加入项目。</p><p className={styles.hint}>没有“创建团队”步骤：临时学习小组就是一个项目；正式社团/组织请到“社团与组织”统一维护。</p>
    </section></div>
    <footer className={styles.formFooter}><span className={styles.hint}>成员、课程关联与截止时间一并保存。</span><button type="submit" className={styles.primaryButton} data-module-button="primary" disabled={busy}>{busy ? '正在保存…' : entity ? '保存项目' : '创建项目'}</button></footer>
  </form>;
}
