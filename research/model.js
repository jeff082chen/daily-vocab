// Pure helpers for the AI research pages (no DOM), unit-tested in tests/js/research.test.js.

export const taipeiDate = (d = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const values = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return [values.year, values.month, values.day].join('-');
};

// The ?date= of a report link: a real calendar date or null. `given` tells an invalid value from none.
export function requestedDate(search) {
  const d = new URLSearchParams(search).get('date');
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const parsed = new Date(d + 'T00:00:00Z');
  return !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === d ? d : null;
}
export const dateGiven = (search) => new URLSearchParams(search).has('date');

// Research content is written by a scheduled model from web pages, so every link is untrusted: only plain
// https URLs without credentials become links.
export function httpsUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

// A bare URL in running text: drop trailing punctuation, and a closing parenthesis that has no opening
// one inside the URL, e.g. "(see https://example.com/a)".
export function trimBareUrl(s) {
  let url = s.replace(/[.,;:!?，。；：、！？」』）]+$/, '');
  while (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
    url = url.slice(0, -1).replace(/[.,;:!?，。；：、！？」』）]+$/, '');
  }
  return url;
}

// Splits a GitHub-style table row "| a | b |" into trimmed cells.
export function tableCells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}
export const isTableRule = (line) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);

// The archive RPCs return one row more than a page so the page knows whether more exist.
export const PAGE = 50;
export function pageRows(rows, size = PAGE) {
  if (!Array.isArray(rows)) throw new Error('Unexpected archive response');
  return { rows: rows.slice(0, size), more: rows.length > size };
}

export const categoryLabel = (c) => (c === 'research' ? '研究動態' : c === 'applied' ? '應用層面' : c === 'release' ? '前沿產品與模型發布' : '未分類');
export const reportHref = (date) => 'research.html?date=' + encodeURIComponent(date);
