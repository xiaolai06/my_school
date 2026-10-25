export const DAY_MS = 86400000;
const formatters = new Map<string, Intl.DateTimeFormat>();
export function addAcademicDays(date: string, days: number): string { return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10); }
export function academicWeekday(date: string): number { return new Date(date).getUTCDay() || 7; }
export function academicMonday(date: string): string { return addAcademicDays(date, 1 - academicWeekday(date)); }
export function academicLocalParts(time: string | Date, timezone = 'Asia/Shanghai'): { date: string; time: string } {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    if (formatters.size >= 32) { const oldest = formatters.keys().next().value; if (oldest) formatters.delete(oldest); }
    formatters.set(timezone,formatter);
  }
  const parts = formatter.formatToParts(new Date(time));
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}
/** Exact wall-clock conversion, including explicit rejection of DST gaps/ambiguity. */
export function academicUtc(date: string, time: string, timezone: string): string {
  const wall = Date.parse(`${date}T${time}:00Z`);
  let guess = wall;
  for (let i = 0; i < 4; i++) {
    const local = academicLocalParts(new Date(guess), timezone);
    const delta = wall - Date.parse(`${local.date}T${local.time}:00Z`);
    if (!delta) break;
    guess += delta;
  }
  const matches = (value: number) => { const p = academicLocalParts(new Date(value), timezone); return p.date === date && p.time === time; };
  if (!matches(guess) || [-7200000, -5400000, -3600000, -1800000, 1800000, 3600000, 5400000, 7200000].some(offset => matches(guess + offset))) throw new Error('本地时间不存在或有夏令时歧义，请选择其他时刻');
  return new Date(guess).toISOString();
}
