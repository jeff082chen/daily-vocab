// DOM rendering for the research pages. Report text comes from a scheduled model that read web pages, so it
// is untrusted: everything is built with createElement and text nodes (no HTML parsing anywhere), and only https
// links that pass httpsUrl() become anchors. Supported Markdown subset: headings, paragraphs, bullet and
// numbered lists, block quotes, fenced code, horizontal rules, simple pipe tables, **bold**, *italic*,
// `code`, [label](https://...) and bare https URLs.
import { httpsUrl, trimBareUrl, tableCells, isTableRule, categoryLabel, reportHref } from './model.js';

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
  if (sources) {
    const list = node('ul', null, 'sources');
    for (const s of sources) {
      const li = node('li');
      li.append(external(s.title || s.url, s.url), node('span', ' · ' + s.source + ' · ' + s.published, 'meta'));
      list.append(li);
    }
    card.append(list);
  } else if (r.title && r.title !== r.zh) card.append(node('p', r.title, 'meta en'));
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
