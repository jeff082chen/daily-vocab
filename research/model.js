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

// Structured issues (reports.content): the same direction names the database uses in its Markdown.
export const DIRECTIONS = [['A1', 'agent 架構與 harness'], ['A2', 'agent 能力與工程機制'], ['A3', '開源 agent 框架'],
  ['A4', '推論與部署工具'], ['A5', 'MCP 工程'], ['A6', '專業領域 skill 與工作流程'], ['A7', 'AI 使用方法論與人機協作'],
  ['B1', '安全、隱私與合規工具'], ['B2', 'AI 法律爭端'], ['C1', '模型比較'], ['C2', '評測工具與 leaderboard']];
export const tierLabel = (t) => ({ 1: '第一優先', 2: '第二優先', 3: '第三優先' })[t] || '';
export const CATEGORIES = ['research', 'applied', 'release'];

// Numbers entries by their position and groups them by category, in display order.
export function issueSections(content) {
  const entries = Array.isArray(content?.entries) ? content.entries : [];
  const groups = new Map(CATEGORIES.map((c) => [c, []]));
  entries.forEach((e, i) => { if (e && groups.has(e.category)) groups.get(e.category).push({ ...e, n: i + 1 }); });
  return CATEGORIES.map((c) => ({ category: c, entries: groups.get(c) }));
}

// "第 2 張，共 9 張" for the deck position line.
export const deckPosition = (i, total) => `第 ${i + 1} 張，共 ${total} 張`;
