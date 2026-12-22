// DOM rendering for the research pages. Report text comes from a scheduled model that read web pages, so it
// is untrusted: everything is built with createElement and text nodes (no HTML parsing anywhere), and only https
// links that pass httpsUrl() become anchors. Supported Markdown subset: headings, paragraphs, bullet and
// numbered lists, block quotes, fenced code, horizontal rules, simple pipe tables, **bold**, *italic*,
// `code`, [label](https://...) and bare https URLs.
import { httpsUrl, trimBareUrl, tableCells, isTableRule, categoryLabel, reportHref, DIRECTIONS, tierLabel, issueSections, deckPosition } from './model.js';

export function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text !== undefined && text !== null) el.textContent = String(text);
  if (cls) el.className = cls;
  return el;
}

function external(label, url) {
  const href = httpsUrl(url);
  if (!href) return node('span', label);
  const a = node('a', label);
  a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
  return a;
}

const INLINE = /(\[[^\]\n]+\]\(https:\/\/[^\s)]+\)|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*|`[^`\n]+`|https:\/\/[^\s<>]+)/g;

export function inline(parent, text) {
  let pos = 0;
  for (const m of String(text).matchAll(INLINE)) {
    const s = m[0];
    parent.append(document.createTextNode(text.slice(pos, m.index)));
    if (s.startsWith('**')) { const b = node('strong'); inline(b, s.slice(2, -2)); parent.append(b); }
    else if (s.startsWith('*')) { const i = node('em'); inline(i, s.slice(1, -1)); parent.append(i); }
    else if (s.startsWith('`')) parent.append(node('code', s.slice(1, -1)));
    else if (s.startsWith('[')) { const at = s.indexOf(']('); parent.append(external(s.slice(1, at), s.slice(at + 2, -1))); }
    else {
      const url = trimBareUrl(s);
      parent.append(external(url, url), document.createTextNode(s.slice(url.length)));
    }
    pos = m.index + s.length;
  }
  parent.append(document.createTextNode(text.slice(pos)));
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;

export function renderMarkdown(target, markdown) {
  target.replaceChildren();
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  let paragraph = [], list = null, quote = null;
  const flush = () => {
    if (paragraph.length) { const p = node('p'); inline(p, paragraph.join('\n')); (quote || target).append(p); paragraph = []; }
    list = null;
  };
  const endQuote = () => { flush(); quote = null; };
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (line.trim().startsWith('```')) {
      endQuote();
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith('```'); i++) code.push(lines[i]);
      target.append(node('pre', code.join('\n')));
      continue;
    }
    const q = line.match(/^\s*>\s?(.*)$/);
    if (q) {
      if (!quote) { flush(); quote = node('blockquote'); target.append(quote); }
      line = q[1];
      if (!line.trim()) { flush(); continue; }
    } else if (quote) endQuote();
    const parent = quote || target;
    if (!line.trim()) { flush(); continue; }
    if (!quote && TABLE_ROW.test(line) && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      flush();
      const wrap = node('div', null, 'table-wrap'), table = node('table'), head = node('tr'), body = node('tbody');
      for (const c of tableCells(line)) { const th = node('th'); inline(th, c); head.append(th); }
      const thead = node('thead'); thead.append(head); table.append(thead, body);
      for (i += 2; i < lines.length && TABLE_ROW.test(lines[i]); i++) {
        const tr = node('tr');
        for (const c of tableCells(lines[i])) { const td = node('td'); inline(td, c); tr.append(td); }
        body.append(tr);
      }
      i--;
      wrap.append(table); target.append(wrap);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/);
    if (heading) { flush(); const h = node(heading[1].length <= 2 ? 'h2' : 'h3'); inline(h, heading[2]); parent.append(h); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); parent.append(node('hr')); continue; }
    const item = line.match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.+)$/);
    if (item) {
      if (paragraph.length) flush();
      const kind = item[2] ? 'ol' : 'ul';
      if (!list || list.tagName.toLowerCase() !== kind) {
        list = node(kind);
        if (item[2]) list.start = Number(item[2]);
        parent.append(list);
      }
      const li = node('li');
      if (item[2]) li.value = Number(item[2]);
      inline(li, item[3]);
      list.append(li);
      continue;
    }
    // A line that follows a list item without a blank line continues the paragraph after the list.
    if (list) list = null;
    paragraph.push(line);
  }
  endQuote();
}

export function dateCard(r) {
  const a = node('a', null, 'date-card');
  a.href = reportHref(r.report_date);
  a.append(node('strong', r.report_date), node('span', r.window_start + ' – ' + r.window_end + ' · ' + r.source_count + ' 個來源', 'meta'));
  return a;
}

export function archiveCard(r) {
  const card = node('article', null, 'item'), h = node('h3');
  // An entry that cites several sources lists each of them; a single source stays the heading link.
  const sources = Array.isArray(r.sources) && r.sources.length > 1 ? r.sources : null;
  h.append(sources ? node('span', r.zh || r.title) : external(r.zh || r.title, r.url));
  card.append(h);
  if (sources) card.append(refs(sources));
  else if (r.title && r.title !== r.zh) card.append(node('p', r.title, 'meta en'));
  const meta = node('div', null, 'tags');
  const cls = r.category === 'research' || r.category === 'applied' || r.category === 'release' ? ' ' + r.category : '';
  meta.append(node('span', categoryLabel(r.category), 'pill' + cls), node('span', r.source + ' · 發布 ' + r.published, 'meta'));
  card.append(meta);
  card.append(node('p', r.note));
  if (r.update_reason) card.append(node('p', '新進展：' + r.update_reason, 'note'));
  if (Array.isArray(r.topics) && r.topics.length) {
    const tags = node('div', null, 'tags');
    for (const topic of r.topics) tags.append(node('span', topic, 'pill'));
    card.append(tags);
  }
  if (r.report_date) {
    const a = node('a', '閱讀 ' + r.report_date + ' 摘要', 'more');
    a.href = reportHref(r.report_date);
    card.append(a);
  }
  return card;
}

// Source links stay folded away until asked for, so they never lengthen the text.
function refs(sources) {
  const box = node('details', null, 'refs'), list = node('ul');
  box.append(node('summary', '原文（' + sources.length + '）'));
  for (const s of sources) {
    const li = node('li');
    li.append(external(String(s.title || s.url), s.url), node('span', ' · ' + s.source + ' · ' + s.published, 'meta'));
    list.append(li);
  }
  box.append(list);
  return box;
}

function table(head, rows) {
  const wrap = node('div', null, 'table-wrap'), t = node('table'), thead = node('thead'), tr = node('tr'), body = node('tbody');
  for (const h of head) tr.append(node('th', h));
  thead.append(tr); t.append(thead, body);
  for (const r of rows) { const row = node('tr'); for (const c of r) row.append(node('td', c)); body.append(row); }
  wrap.append(t);
  return wrap;
}

function labelled(label, text, cls) {
  const p = node('p', null, cls);
  const b = node('strong', label + '：');
  p.append(b, document.createTextNode(' '));
  inline(p, String(text));
  return p;
}

function issueCard(e, total, index) {
  const card = node('article', null, 'issue-card');
  card.setAttribute('aria-roledescription', '字卡');
  card.setAttribute('aria-label', deckPosition(index, total));
  const kicker = node('p', null, 'kicker');
  kicker.append(node('strong', '#' + e.n));
  if (e.category === 'applied' && tierLabel(e.tier)) kicker.append(node('span', tierLabel(e.tier)));
  if (e.category === 'release' && e.vendor) kicker.append(node('span', String(e.vendor)));
  card.append(kicker);
  const h = node('h3'); inline(h, String(e.headline || '')); card.append(h);
  const srcs = Array.isArray(e.sources) ? e.sources : [];
  const names = [...new Set(srcs.map((s) => String(s.source)))].join('、');
  const dates = [...new Set(srcs.map((s) => String(s.published)))].sort().join('、');
  card.append(node('p', names + (dates ? ' · ' + dates : ''), 'meta'));
  if (e.category === 'release' && e.status) card.append(labelled('狀態', e.status, 'status'));
  if (e.update_reason) card.append(labelled('新進展', e.update_reason, 'note'));
  card.append(e.category === 'research' ? labelled('結論', e.summary || '', 'lead') : (() => { const p = node('p', null, 'lead'); inline(p, String(e.summary || '')); return p; })());
  if (e.body) { const body = node('div', null, 'body'); renderMarkdown(body, e.body); card.append(body); }
  if (e.limits) card.append(labelled('限制', e.limits, 'limits'));
  if (e.category === 'applied' && Array.isArray(e.coverage) && e.coverage.length) {
    const tags = node('div', null, 'tags');
    for (const [code, label] of DIRECTIONS) if (e.coverage.includes(code)) tags.append(node('span', code + ' ' + label, 'pill'));
    card.append(tags);
  }
  if (srcs.length) card.append(refs(srcs));
  return card;
}

// A row of cards that scrolls sideways one card at a time: swipe, the arrow buttons, or the arrow keys
// while the row has focus.
function deck(entries, label) {
  const wrap = node('div', null, 'deck-wrap'), nav = node('div', null, 'deck-nav'), pos = node('span', null, 'pos');
  const prev = node('button', '‹'), next = node('button', '›'), row = node('div', null, 'deck');
  const bar = node('span', null, 'bar'), fill = node('span');
  bar.append(fill);
  prev.setAttribute('aria-label', '上一張'); next.setAttribute('aria-label', '下一張');
  pos.setAttribute('aria-live', 'polite');
  row.tabIndex = 0;
  row.setAttribute('role', 'region');
  row.setAttribute('aria-label', label + '，可左右滑動');
  const cards = entries.map((e, i) => issueCard(e, entries.length, i));
  row.append(...cards);
  nav.append(bar, pos, prev, next);
  wrap.append(nav, row);
  let at = 0;
  const current = () => {
    let best = 0;
    const x = (c) => Math.abs(c.offsetLeft - cards[0].offsetLeft - row.scrollLeft);
    cards.forEach((c, i) => { if (x(c) < x(cards[best])) best = i; });
    return best;
  };
  // The row is as tall as the card in view, so a short card leaves no gap under it.
  const fit = () => { if (row.style && cards[at].offsetHeight) row.style.height = cards[at].offsetHeight + 12 + 'px'; };
  const show = () => {
    pos.textContent = deckPosition(at, cards.length);
    if (fill.style) fill.style.width = ((at + 1) / cards.length) * 100 + '%';
    prev.disabled = at <= 0; next.disabled = at >= cards.length - 1;
  };
  // After moving to another card while reading further down, bring the top of the new card back into view.
  const settle = () => {
    fit();
    if (wrap.getBoundingClientRect?.().top < 0) wrap.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  const go = (i) => {
    at = Math.max(0, Math.min(cards.length - 1, i));
    row.scrollTo?.({ left: cards[at].offsetLeft - cards[0].offsetLeft });
    show();
  };
  let last = 0, timer = 0;
  const settled = () => { if (at !== last) { last = at; settle(); } else fit(); };
  prev.addEventListener('click', () => go(at - 1));
  next.addEventListener('click', () => go(at + 1));
  row.addEventListener('scroll', () => {
    at = current(); show();
    clearTimeout(timer); timer = setTimeout(settled, 140);  // scrollend is not available everywhere
  }, { passive: true });
  // Opening the sources or resizing changes the card's height.
  row.addEventListener('toggle', fit, true);
  if (globalThis.ResizeObserver) { const ro = new ResizeObserver(fit); cards.forEach((c) => ro.observe(c)); }
  row.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); go(at + (ev.key === 'ArrowLeft' ? -1 : 1)); }
  });
  show();
  return wrap;
}

function section(title, count, open, category) {
  const box = node('details', null, 'cat' + (category ? ' cat-' + category : '')), sum = node('summary');
  box.open = open;
  sum.append(node('h2', title));
  if (count !== null) sum.append(node('span', count + ' 項', 'count'));
  box.append(sum);
  return box;
}

// Structured issues: each category is a collapsible section whose entries are a swipeable deck.
export function renderIssue(target, content) {
  target.replaceChildren();
  if (content?.intro) { const p = node('p', null, 'intro'); inline(p, String(content.intro)); target.append(p); }
  for (const { category, entries } of issueSections(content)) {
    if (!entries.length && category !== 'release') continue;
    const box = section(categoryLabel(category), entries.length, true, category);
    if (entries.length) box.append(deck(entries, categoryLabel(category)));
    else box.append(node('p', '本期沒有收錄項目。', 'meta'));
    if (category === 'applied') {
      const sub = node('details', null, 'sub');
      sub.append(node('summary', '主題覆蓋檢核'));
      const notes = content.coverage_notes || {};
      sub.append(table(['方向', '收錄', '說明'], DIRECTIONS.map(([code, label]) => {
        const hit = entries.filter((e) => Array.isArray(e.coverage) && e.coverage.includes(code)).map((e) => '#' + e.n);
        return [code + ' ' + label, hit.length ? hit.join('、') : '未收錄', String(notes[code] || '')];
      })));
      box.append(sub);
    }
    if (category === 'release' && Array.isArray(content.vendors) && content.vendors.length) {
      const sub = node('details', null, 'sub');
      sub.append(node('summary', '各廠商查核結果'));
      sub.append(table(['廠商', '查核結果'], content.vendors.map((v) => [String(v.vendor), String(v.result)])));
      box.append(sub);
    }
    target.append(box);
  }
  if (Array.isArray(content?.limitations) && content.limitations.length) {
    const box = section('來源與工具限制', null, false), list = node('ul');
    for (const l of content.limitations) { const li = node('li'); inline(li, String(l)); list.append(li); }
    box.append(list);
    target.append(box);
  }
}
