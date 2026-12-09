// The word bank: which rows a filter and a search show. Pure functions over the loaded data.
import { isKnown } from './queue.js';

export const FILTERS = {
  all: '全部',
  learning: '學習中',
  weak: '常忘記',
  known: '已掌握',
  leech: '頑固字',
  queued: '待學',
  pending: '待補教材',
  archived: '已封存',
};

const cardFilter = {
  all: (c) => !c.archived,
  learning: (c) => !c.archived && !c.suspended && !isKnown(c),
  weak: (c) => !c.archived && (c.lapses || 0) >= 2,
  known: (c) => !c.archived && isKnown(c),
  leech: (c) => !c.archived && c.suspended,
  archived: (c) => !!c.archived,
};

const matches = (q, ...texts) => !q || texts.some((t) => (t || '').toLowerCase().includes(q));
const byText = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });

// Returns [{ type: 'card', word, card } | { type: 'word', word } | { type: 'request', request }].
//   words: Map id -> word; cards: Map word id -> card; requests: array.
export function bankRows({ words, cards, requests }, filter, query) {
  const q = (query || '').trim().toLowerCase();
  if (filter === 'pending') {
    return requests.filter((r) => r.status !== 'done')
      .filter((r) => matches(q, r.input, r.note))
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .map((request) => ({ type: 'request', request }));
  }
  if (filter === 'queued') {
    const ownSlugs = new Set([...words.values()].filter((w) => w.owner).map((w) => w.slug));
    return [...words.values()]
      .filter((w) => !cards.has(w.id) && !(w.owner == null && ownSlugs.has(w.slug)))
      .filter((w) => matches(q, w.word, w.zh))
      .sort((a, b) => (a.added < b.added ? -1 : a.added > b.added ? 1 : byText(a.slug, b.slug)))
      .map((word) => ({ type: 'word', word }));
  }
  const keep = cardFilter[filter] || cardFilter.all;
  return [...cards.values()]
    .map((card) => ({ type: 'card', card, word: words.get(card.word_id) }))
    .filter((r) => r.word && keep(r.card) && matches(q, r.word.word, r.word.zh))
    .sort((a, b) => byText(a.word.word || a.word.slug, b.word.word || b.word.slug));
}

// One line on how today's new words were decided (requirements R10, R11).
export function intakeText(plan) {
  if (!plan) return '';
  if (plan.skipped) return '今天已暫停新字。';
  const why = plan.auto < plan.cap
    ? `複習量偏高（今天還有 ${plan.due_left} 個待複習，未來 7 天平均每天 ${plan.forecast} 個，門檻 ${plan.limit}），自動新字從 ${plan.cap} 個減為 ${plan.auto} 個`
    : `複習量在門檻 ${plan.limit} 以內，自動新字 ${plan.auto} 個`;
  return `今天開始學 ${plan.started} 個新字。${why}${plan.extra ? `，另外手動多學 ${plan.extra} 個` : ''}。`;
}
