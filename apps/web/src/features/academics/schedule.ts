import { academicDate, academicWeekday, addAcademicDays, ruleCreate, type CourseRule, type Term } from '@orulink/shared';

const DAY_MS = 86400000;
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** One teaching week + one weekday is one real occurrence, not a second calendar/storage source. */
export function fixedDateRule(date: string, term: Term | undefined, time: { startLocalTime: string; endLocalTime: string; location: string }) {
  if (!term) throw new Error('请先选择所属学期');
  if (!date) throw new Error('请选择固定上课日期');
  academicDate.parse(date);
  if (date < term.startsOn || date > term.endsOn) throw new Error('固定日期必须在所属学期的起止日期内');
  if (time.startLocalTime >= time.endLocalTime) throw new Error('上课开始时间必须早于结束时间');
  const week = Math.floor((Date.parse(date) - Date.parse(term.teachingWeekStart)) / (DAY_MS * 7)) + 1;
  return ruleCreate.parse({ ...time, weekday: academicWeekday(date), startWeek: week, endWeek: week, weekParity: 'all' });
}

/** Only infer the all-parity, single-week form, so ordinary odd/even rules round-trip untouched. */
export function fixedRuleDate(rule: Pick<CourseRule, 'weekday' | 'startWeek' | 'endWeek' | 'weekParity'>, term: Term | undefined): string | null {
  if (!term || rule.startWeek !== rule.endWeek || rule.weekParity !== 'all') return null;
  const date = addAcademicDays(term.teachingWeekStart, (rule.startWeek - 1) * 7 + rule.weekday - 1);
  return date >= term.startsOn && date <= term.endsOn ? date : null;
}

export function academicDateLabel(date: string, includeYear = false): string {
  return `${includeYear ? `${date.slice(0, 4)}年` : ''}${Number(date.slice(5, 7))}月${Number(date.slice(8))}日（${weekdays[academicWeekday(date) - 1]}）`;
}
