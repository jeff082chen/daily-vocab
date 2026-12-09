// Calendar days as 'YYYY-MM-DD' strings. The learning day changes at midnight Asia/Taipei for everyone.
const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' });

export const taipeiToday = (now = new Date()) => fmt.format(now);

export function addDays(day, n) {
  const t = new Date(day + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export const diffDays = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);

// "今天", "明天", "3 天後", "逾期 2 天" relative to today.
export function relDay(day, today) {
  if (!day) return '—';
  const n = diffDays(day, today);
  if (n < 0) return `逾期 ${-n} 天`;
  if (n === 0) return '今天';
  if (n === 1) return '明天';
  return `${n} 天後`;
}
