// The word bank: which rows a filter and a search show. Pure functions over the loaded data.
import { isKnown } from './queue.js';
import { headwordForms } from './lemma.js';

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
const forms = new WeakMap();
function matchesWord(w, q) {
  if (matches(q, w.word, w.zh)) return true;
  if (!/^[a-z]/.test(q)) return false;
  // Whole surface forms only. Don't match arbitrary substrings of generated endings.
  if (!forms.has(w)) forms.set(w, new Set(headwordForms(w.word || w.slug).map(parts => parts.join(' '))));
  return forms.get(w).has(q.replace(/[\s-]+/g, ' '));
}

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
  let queued = [];
  if (filter === 'queued' || filter === 'all') {
    const ownSlugs = new Set([...words.values()].filter((w) => w.owner).map((w) => w.slug));
    queued = [...words.values()]
      .filter((w) => !cards.has(w.id) && !(w.owner == null && ownSlugs.has(w.slug)))
      .filter((w) => matchesWord(w, q))
      .map((word) => ({ type: 'word', word }));
    if (filter === 'queued') return queued.sort(({word: a}, {word: b}) =>
      a.added < b.added ? -1 : a.added > b.added ? 1 : byText(a.slug, b.slug));
  }
  const keep = cardFilter[filter] || cardFilter.all;
  return [...cards.values()]
    .map((card) => ({ type: 'card', card, word: words.get(card.word_id) }))
    .filter((r) => r.word && keep(r.card) && matchesWord(r.word, q))
    .concat(queued)
    .sort((a, b) => byText(a.word.word || a.word.slug, b.word.word || b.word.slug));
}

// One line on how today's new words were decided (requirements R10, R11).
export function intakeText(plan) {
  if (!plan) return '';
  if (plan.skipped) return '今天已暫停新字。';
  if (plan.lesson != null) {
    const counts = `今天開始學 ${plan.started} 個新字。當日教材 ${plan.lesson} 個、自訂 ${plan.custom} 個、補學 ${plan.backlog} 個。`;
    const high = plan.cap && plan.auto < plan.cap;
    const why = !plan.cap ? '已關閉自動排入新字。'
      : plan.review_day ? '今天是複習日：複習量超過門檻，排程沒有產生新字，短文改用掌握度較低的舊字。' + (high ? '自訂與補學也暫停。' : '')
      : high ? `複習量偏高（今天到期 ${plan.due_left} 個、未來七天日均 ${plan.forecast} 個、門檻 ${plan.limit}）。當日教材減為最多 ${plan.auto} 個，暫停自訂與補學。`
      : '';
    return counts + why + (plan.extra ? `今天另申請多學 ${plan.extra} 個，已排入的字算在上方總數內。` : '');
  }
  // Offline snapshots from before the three allowances were introduced.
  const why = plan.auto < plan.cap
    ? `複習量偏高（今天還有 ${plan.due_left} 個待複習，未來 7 天平均每天 ${plan.forecast} 個，門檻 ${plan.limit}），自動新字從 ${plan.cap} 個減為 ${plan.auto} 個`
    : `複習量在門檻 ${plan.limit} 以內，自動新字 ${plan.auto} 個`;
  return `今天開始學 ${plan.started} 個新字。${why}${plan.extra ? `，另外手動多學 ${plan.extra} 個` : ''}。`;
}
