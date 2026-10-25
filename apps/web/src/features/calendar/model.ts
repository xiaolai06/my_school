import { academicLocalParts, academicUtc, addAcademicDays, type CalendarOccurrence } from '@orulink/shared';
export const campusZone = 'Asia/Shanghai';
export const sourceLabels = { course: '课程', task: '任务', project: '项目节点', activity: '社团活动', personal: '个人日程', life: '生活' };
export const onDate = (item: CalendarOccurrence, date: string) => item.startDate <= date && item.endDateExclusive > date;
export const timeLabel = (item: CalendarOccurrence, date?: string) => {
  if (item.marker) return item.startsAt ? `${academicLocalParts(item.startsAt, campusZone).time} ${item.taskTiming === 'start' ? '开始' : '截止'}` : '当天任务';
  if (item.allDay) return '全天';
  const first = academicLocalParts(item.startsAt!, campusZone), last = academicLocalParts(item.endsAt!, campusZone);
  return `${date && date > first.date ? '00:00' : first.time}–${date && date < last.date ? '24:00' : last.time}${!date && first.date !== last.date ? '（跨日）' : ''}`;
};
export function segments(items: CalendarOccurrence[], date: string) {
  const day = Date.parse(academicUtc(date, '00:00', campusZone));
  return items.filter(item => onDate(item, date) && !item.marker && !item.allDay).map(item => ({ item, start: Math.max(0, (Date.parse(item.startsAt!) - day) / 60000), end: Math.min(1440, (Date.parse(item.endsAt!) - day) / 60000) })).sort((a, b) => a.start - b.start || b.end - a.end);
}
export function placeSegments(items: CalendarOccurrence[], date: string) {
  const values = segments(items, date), result: (typeof values[number] & { lane: number; lanes: number })[] = [];
  let group: typeof result = [], groupEnd = -1, ends: number[] = [];
  const flush = () => { for (const segment of group) segment.lanes = ends.length; result.push(...group); group = []; ends = []; };
  for (const segment of values) {
    if (segment.start >= groupEnd) { flush(); groupEnd = -1; }
    let lane = ends.findIndex(end => end <= segment.start); if (lane < 0) lane = ends.length;
    ends[lane] = segment.end; group.push({ ...segment, lane, lanes: 1 }); groupEnd = Math.max(groupEnd, segment.end);
  }
  flush(); return result;
}
export function conflicts(items: CalendarOccurrence[], date: string) {
  const values = segments(items.filter(item => !item.cancelled), date), result: { first: CalendarOccurrence; second: CalendarOccurrence; start: number; end: number }[] = [];
  for (let i = 0; i < values.length; i++) for (let j = i + 1; j < values.length && values[j]!.start < values[i]!.end; j++) {
    const first = values[i]!, second = values[j]!;
    result.push({ first: first.item, second: second.item, start: Math.max(first.start, second.start), end: Math.min(first.end, second.end) });
  }
  return result;
}
export const clockMinutes = (value: number) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
export const daysFrom = (date: string, count: number) => Array.from({ length: count }, (_, index) => addAcademicDays(date, index));
