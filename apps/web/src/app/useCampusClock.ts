import { useEffect, useState } from 'react';

const campusZone = 'Asia/Shanghai';
const dateFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: campusZone, month: 'long', day: 'numeric', weekday: 'long' });
const timeFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: campusZone, hour: '2-digit', minute: '2-digit', hour12: false });
const hourFormat = new Intl.DateTimeFormat('en-GB', { timeZone: campusZone, hour: '2-digit', hourCycle: 'h23' });

export function useCampusClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const refresh = () => setNow(new Date());
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  const hour = Number(hourFormat.format(now));
  const greeting = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好';
  return { date: dateFormat.format(now), time: timeFormat.format(now), greeting };
}
