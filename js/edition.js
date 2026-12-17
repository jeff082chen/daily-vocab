// Presentation helpers for the reading desk. Dates here are Taipei calendar days.
import { addDays } from './date.js';

export const topics = {
  markets: '國際財經', 'tech-stocks': '科技產業', taiwan: '台灣新聞',
  'ethics-psych-gender': '心理與社會', music: '音樂', film: '影視與漫畫', 'taiwan-opinion': '台灣評論',
};
export const weekday = day => '日一二三四五六'[new Date(day + 'T00:00:00Z').getUTCDay()];
export const fullDate = day => {
  const [y,m,d] = day.split('-');
  return `${y} 年 ${+m} 月 ${+d} 日　星期${weekday(day)}`;
};

export function upcoming(cards, today) {
  const days = Array.from({length: 7}, (_,i) => ({ day: addDays(today, i + 1), count: 0 }));
  const byDay = new Map(days.map(d => [d.day,d]));
  for (const c of cards) {
    if (!c.archived && !c.suspended && byDay.has(c.due)) byDay.get(c.due).count++;
  }
  return days;
}

export function newToday(cards, today, lesson) {
  const order = new Map((lesson?.new_words ?? []).map((id,i) => [id,i]));
  return [...cards].filter(c => c.introduced_on === today && !c.archived)
    .sort((a,b) => (order.get(a.word_id) ?? Infinity) - (order.get(b.word_id) ?? Infinity))
    .map(c => c.word_id);
}

export function sortRows(rows, order) {
  if (order === 'alpha') return rows[0]?.type === 'word'
    ? [...rows].sort((a,b) => (a.word.word || a.word.slug).localeCompare(b.word.word || b.word.slug,'en',{sensitivity:'base'}))
    : rows;
  const stamp = r => r.card?.introduced_on || r.word?.added || r.request?.created_at || '';
  const due = r => !r.card || r.card.archived || r.card.suspended ? '' : r.card.due || '';
  // ISO calendar dates compare directly. Keep unscheduled cards last in every locale.
  const byDue = (x,y) => !x || !y ? Number(!x) - Number(!y) : x < y ? -1 : Number(x > y);
  const cmp = order === 'due' ? (a,b) => byDue(due(a),due(b))
    : order === 'lapses' ? (a,b) => (b.card?.lapses || 0) - (a.card?.lapses || 0)
    : (a,b) => stamp(b).localeCompare(stamp(a));
  return [...rows].sort(cmp);
}

const paths = {
  home:'M3 10 12 3l9 7v11h-6v-7H9v7H3z',
  book:'M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5Q16 3 12 6v15',
  books:'M4 4v16M8 4v16M12 6v14M16 4l5 15M3 8h6m-6 9h6',
  sheet:'M4 3h16v18H4zM8 7h8M8 11h8M8 15h4',
  research:'M12 2 2 7l10 5 10-5zM3 12l9 5 9-5M3 17l9 5 9-5',
  gear:'M10 2h4l.6 2.5 2 .98 2.35-.91 2.02 3.46L19 10v4l1.97 1.97-2.02 3.46-2.35-.91-2 .98L14 22h-4l-.6-2.5-2-.98-2.35.91-2.02-3.46L5 14v-4L3.03 8.03l2.02-3.46 2.35.91 2-.98zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  plus:'M12 5v14M5 12h14', minus:'M5 12h14', close:'M5 5l14 14M5 19 19 5',
  next:'m9 5 7 7-7 7', back:'m15 5-7 7 7 7', down:'m5 9 7 7 7-7', arrow:'M4 12h16m-6-6 6 6-6 6',
  external:'M6 18 18 6M6 6h12v12', undo:'M9 5 3 11l6 6M4 11h10q7 0 7 8',
  calendar:'M4 5h16q1 0 1 1v14q0 1-1 1H4q-1 0-1-1V6q0-1 1-1M7 3v4m10-4v4M3 10h18M8 15h2',
  cards:'M5 7h15q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V9q0-2 2-2ZM6 3h13M8 12h9m-9 4h5',
  bulb:'M9 18v-1c0-3-4-3-4-8a7 7 0 1 1 14 0c0 5-4 5-4 8v1zM10 22h4',
  eye:'M2 12Q12-4 22 12 12 28 2 12M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  hide:'M3 3l18 18M8 5q7-3 14 7l-3 4M5 8l-3 4q7 10 14 7',
  sound:'M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8m3-11q7 7 0 14',
  focus:'M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5',
  exit:'M3 8h5V3m8 0v5h5M3 16h5v5m8 0v-5h5',
  keys:'M2 6h20v13H2zM6 10h.1m3.9 0h.1m4 0h.1m3.9 0h.1M7 15h10',
  sliders:'M4 7h9m5 0h2M4 17h2m5 0h9M18 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M11 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  sprout:'M12 22v-7C12 6 6 6 2 6c0 5 1 9 10 9zm0-2C12 4 16 3 22 3c0 6-2 10-10 10Z',
  activity:'M3 18h3v3H3zm7-7h3v10h-3zm7-8h3v18h-3z',
  check:'m5 12 5 5 9-10', search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  bolt:'m14 2-11 12h8l-1 8 11-12h-8z',
  bookmark:'M6 3h12v18l-6-4-6 4z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon:'M20.7 14A9 9 0 0 1 10 3.3 9 9 0 1 0 20.7 14Z',
  translate:'M2 6h12M8 3v3m3 0q-1 7-8 11M5 9q2 4 6 6m1 6 5-12 5 12m-8-4h6',
  checkring:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0m-14 0 3 3 5-6',
};
export function icon(name, size = 19) {
  return `<svg class="ic" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}
