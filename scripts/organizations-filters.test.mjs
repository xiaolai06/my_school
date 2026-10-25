import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allOrganizationTime, organizationDateWindow, organizationActivityMatches, organizationTaskMatches, organizationPeriodLabel } from '../apps/web/src/features/organizations/filters.ts';
const now = new Date('2026-10-04T04:00:00.123Z');
const day = { mode:'date', from:'2026-10-04', to:'' };
const range = { mode:'range', from:'2026-10-04', to:'2026-10-06' };
const activity=(start,end)=>({time:{startsAt:start,endsAt:end,timezone:'Asia/Shanghai'}});
const task=(due,start=null)=>({dueAt:due,startsAt:start});

test('组织活动检索按自然日区间重叠：跨午夜、排他结束与范围末日',()=>{
  assert.equal(organizationDateWindow(allOrganizationTime,now),null);
  const window=organizationDateWindow(day,now);assert.equal(window.fromMs,Date.parse('2026-10-03T16:00:00Z'));assert.equal(window.toExclusiveMs,Date.parse('2026-10-04T16:00:00Z'));
  assert.equal(organizationActivityMatches(activity('2026-10-03T15:30:00Z','2026-10-03T16:30:00Z'),day,now),true);
  assert.equal(organizationActivityMatches(activity('2026-10-03T14:00:00Z','2026-10-03T16:00:00Z'),day,now),false);
  assert.equal(organizationActivityMatches(activity('2026-10-06T15:00:00.999Z','2026-10-06T16:00:00Z'),range,now),true);
  assert.equal(organizationActivityMatches(activity('2026-10-06T16:00:00Z','2026-10-06T17:00:00Z'),range,now),false);
});
test('任务时间依据区分开始和截止，不丢秒毫秒，不改变原记录',()=>{
  const value=task('2026-10-06T15:59:59.987Z','2026-10-01T01:00:00.321Z'),before=structuredClone(value);
  assert.equal(organizationTaskMatches(value,range,'deadline',now),true);
  assert.equal(organizationTaskMatches(value,range,'start',now),false);
  assert.equal(organizationTaskMatches(task(null),range,'deadline',now),false);
  assert.equal(organizationTaskMatches(task(null),{mode:'undated',from:'',to:''},'deadline',now),true);
  assert.equal(organizationTaskMatches(task('2026-10-04T16:00:00Z'),day,'deadline',now),false);
  assert.deepEqual(value,before);
});
test('快捷时间与非法范围有明确语义，不把错误当作空数据',()=>{
  assert.equal(organizationDateWindow({mode:'today',from:'',to:''},now).from,'2026-10-04');
  assert.equal(organizationDateWindow({mode:'week',from:'',to:''},now).from,'2026-09-28');
  assert.equal(organizationDateWindow({mode:'month',from:'',to:''},now).to,'2026-10-31');
  assert.throws(()=>organizationDateWindow({mode:'range',from:'2026-10-06',to:'2026-10-04'},now),/开始日期/);
  assert.throws(()=>organizationDateWindow({mode:'date',from:'2026-02-30',to:''},now));
  assert.equal(organizationPeriodLabel(range),'2026-10-04 至 2026-10-06');
});
