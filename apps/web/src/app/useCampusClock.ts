import { useEffect, useState } from 'react';

const campusZone = 'Asia/Shanghai';
const dateFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: campusZone, month: 'long', day: 'numeric', weekday: 'long' });
const timeFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: campusZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const hourFormat = new Intl.DateTimeFormat('en-GB', { timeZone: campusZone, hour: '2-digit', hourCycle: 'h23' });

export function useCampusClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: number | undefined;
    const refresh = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      setNow(new Date());
      // 对齐真实秒边界，避免固定间隔累积漂移；后台页面暂停刷新。
      timer = window.setTimeout(refresh, 1000 - (Date.now() % 1000));
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  const hour = Number(hourFormat.format(now));
  const greeting = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好';
  return { date: dateFormat.format(now), time: timeFormat.format(now), greeting };
}
