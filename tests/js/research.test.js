import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  taipeiDate, requestedDate, dateGiven, httpsUrl, trimBareUrl, tableCells, isTableRule, pageRows, reportHref, issueSections,
} from '../../research/model.js';

// A minimal DOM: enough for research/render.js, with no HTML parser at all. If the renderer ever relied on
// innerHTML or string markup, these tests would fail instead of silently parsing it.
class Text { constructor(t) { this.data = String(t); } get textContent() { return this.data; } }
class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.className = ''; }
  append(...n) { for (const x of n) this.children.push(typeof x === 'string' ? new Text(x) : x); }
  replaceChildren(...n) { this.children = []; this.append(...n); }
  set textContent(t) { this.children = [new Text(t)]; }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  set innerHTML(_) { throw new Error('innerHTML used'); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(type, fn) { (this.listeners ||= {})[type] = fn; }
}
globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => new Text(t) };
const { renderMarkdown, renderIssue, archiveCard, dateCard } = await import('../../research/render.js');

const all = (el, out = []) => { if (el instanceof El) { out.push(el); el.children.forEach((c) => all(c, out)); } return out; };
const render = (md) => { const root = new El('article'); renderMarkdown(root, md); return root; };
const SAFE_TAGS = new Set(['ARTICLE', 'P', 'H2', 'H3', 'UL', 'OL', 'LI', 'STRONG', 'EM', 'CODE', 'PRE', 'A', 'SPAN', 'HR',
  'BLOCKQUOTE', 'DIV', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'H3', 'ARTICLE', 'DETAILS', 'SUMMARY', 'BUTTON']);

test('Taipei dates and ?date= validation', () => {
  assert.equal(taipeiDate(new Date('2026-12-13T16:01:00Z')), '2026-12-14');
  assert.equal(taipeiDate(new Date('2026-12-13T15:59:00Z')), '2026-12-13');
  assert.equal(requestedDate('?date=2026-12-14'), '2026-12-14');
  assert.equal(requestedDate('?date=2026-02-30'), null);
  assert.equal(requestedDate('?date=bad'), null);
  assert.equal(requestedDate(''), null);
  assert.equal(dateGiven('?date=bad'), true);
  assert.equal(dateGiven(''), false);
  assert.equal(reportHref('2026-12-14'), 'research.html?date=2026-12-14');
});

test('only plain https links survive', () => {
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'http://example.com/',
    'https://a:b@example.com/', '//example.com', 'vbscript:x', '', null, undefined]) assert.equal(httpsUrl(bad), null, String(bad));
  assert.equal(httpsUrl('https://example.com/p?q=1#f'), 'https://example.com/p?q=1#f');
  assert.equal(trimBareUrl('https://example.com/a).'), 'https://example.com/a');
  assert.equal(trimBareUrl('https://en.wikipedia.org/wiki/A_(b)'), 'https://en.wikipedia.org/wiki/A_(b)');
  assert.equal(trimBareUrl('https://example.com/x。'), 'https://example.com/x');
});

test('pagination and table helpers', () => {
  assert.deepEqual(pageRows([1, 2, 3], 2), { rows: [1, 2], more: true });
  assert.deepEqual(pageRows([], 50), { rows: [], more: false });
  assert.throws(() => pageRows(null));
  assert.deepEqual(tableCells('| a | b \\| c |'), ['a', 'b | c']);
  assert.equal(isTableRule('|---|:---:|'), true);
  assert.equal(isTableRule('| a | b |'), false);
});

test('markdown renders as safe elements and text nodes only', () => {
  const root = render([
    '# 研究動態', '', '## 1. <img src=x onerror=alert(1)>', '**結論：**<script>alert(1)</script> *重點* `code`',
    '[click](javascript:alert(1)) [ok](https://example.com/a) (see https://example.com/b).', '',
    '- one', '- two', '1. first', '2. second', '', '> 引言 **粗體**', '', '---', '',
    '| 模型 | 分數 |', '|---|---:|', '| A <b>x</b> | 1 |', '', '```', '<iframe src=https://evil>', '```',
  ].join('\n'));
  const els = all(root);
  for (const el of els) assert.ok(SAFE_TAGS.has(el.tagName), el.tagName);
  const links = els.filter((e) => e.tagName === 'A');
  assert.deepEqual(links.map((a) => a.href), ['https://example.com/a', 'https://example.com/b']);
  for (const a of links) { assert.equal(a.rel, 'noopener noreferrer'); assert.equal(a.target, '_blank'); }
  const text = root.textContent;
  assert.ok(text.includes('<script>alert(1)</script>'), 'markup stays literal text');
  assert.ok(text.includes('<img src=x onerror=alert(1)>'));
  assert.ok(text.includes('[click](javascript:alert(1))'), 'a non-https link stays text');
  assert.deepEqual(els.filter((e) => e.tagName === 'TD').map((e) => e.textContent), ['A <b>x</b>', '1']);
  assert.equal(els.filter((e) => e.tagName === 'BLOCKQUOTE').length, 1);
  assert.equal(els.find((e) => e.tagName === 'PRE').textContent, '<iframe src=https://evil>');
  assert.equal(els.filter((e) => e.tagName === 'UL')[0].children.length, 2);
  assert.equal(els.filter((e) => e.tagName === 'OL')[0].children.length, 2);
  assert.equal(els.filter((e) => e.tagName === 'EM').length, 1);
});

test('cards render untrusted archive rows as text', () => {
  const card = archiveCard({ zh: '<b>標題</b>', title: 'Title', url: 'javascript:alert(1)', category: 'research', source: 'S',
    published: '2026-12-01', note: '<img onerror=x>', topics: ['<x>'], report_date: '2026-12-07', update_reason: null });
  const els = all(card);
  for (const el of els) assert.ok(SAFE_TAGS.has(el.tagName), el.tagName);
  assert.deepEqual(els.filter((e) => e.tagName === 'A').map((a) => a.href), ['research.html?date=2026-12-07']);
  assert.ok(card.textContent.includes('<b>標題</b>') && card.textContent.includes('<img onerror=x>'));
  const d = dateCard({ report_date: '2026-12-07', window_start: '2026-11-25', window_end: '2026-12-07', source_count: 18 });
  assert.equal(d.href, 'research.html?date=2026-12-07');
});

test('research pages stay separate from the vocabulary app and are in the offline shell', () => {
  const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
  const sw = read('sw.js'), index = read('index.html');
  for (const f of readdirSync(new URL('../../research/', import.meta.url))) assert.ok(sw.includes(`'research/${f}'`), `sw.js SHELL is missing research/${f}`);
  const lib = index.match(/https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@[^"]+/)[0];
  for (const page of ['research.html', 'research-history.html']) {
    assert.ok(sw.includes(`'${page}'`), page);
    const html = read(page);
    assert.ok(html.includes('src="research/app.js"'));
    assert.ok(!html.includes('js/app.js'), 'does not boot the vocabulary app');
    assert.ok(html.includes('href="companions.css"') && html.includes('id="research-cover"'));
    assert.ok(html.includes(lib), 'same pinned supabase-js as index.html');
  }
  const code = ['research/app.js', 'research/render.js', 'research/model.js', 'research/cover.js', 'js/scenery.js'].map(read).join('\n');
  for (const name of ['start_todays_words', 'record_event', 'undo_event', 'loadAll', 'indexedDB', 'signOut', 'save_report', 'service_role'])
    assert.ok(!code.includes(name), name);
  const imports = [...code.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ['../js/config.js', '../js/scenery.js', './cover.js', './model.js', './model.js', './render.js', './render.js'], 'only public config and isolated visuals are shared');
  assert.ok(!/\.from\s*\(\s*['"](?:days|words|my_cards)['"]/.test(code));
  assert.deepEqual([...new Set([...code.matchAll(/\brpc\('([a-z_]+)'/g)].map(m=>m[1]))].sort(),
    ['latest_lesson_topic','research_access','research_archive','research_report','research_report_dates']);
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(code), 'no HTML string sinks');
  assert.ok(index.includes('id="nav-research" hidden'), 'the research link starts hidden');
});

test('an entry with several sources lists each link on one card', () => {
  const card = archiveCard({ zh: '合併兩篇', title: 'Paper A', url: 'https://a.example/1', category: 'research', source: 'Lab',
    published: '2026-12-20', note: '結論。', topics: [], report_date: '2026-12-22', rank: 1,
    sources: [{ title: 'Paper A', url: 'https://a.example/1', source: 'Lab', published: '2026-12-20' },
      { title: '<b>B</b>', url: 'javascript:alert(1)', source: 'Other', published: '2026-12-21' },
      { title: 'Paper C', url: 'https://c.example/3', source: 'Other', published: '2026-12-21' }] });
  const els = all(card);
  for (const el of els) assert.ok(SAFE_TAGS.has(el.tagName), el.tagName);
  assert.deepEqual(els.filter((e) => e.tagName === 'A').map((a) => a.href),
    ['https://a.example/1', 'https://c.example/3', 'research.html?date=2026-12-22']);
  assert.equal(els.find((e) => e.tagName === 'H3').textContent, '合併兩篇');
  assert.ok(card.textContent.includes('<b>B</b>'), 'unsafe link stays text');
  const single = archiveCard({ zh: '單篇', title: 'Only', url: 'https://a.example/9', category: 'applied', source: 'Lab',
    published: '2026-12-20', note: 'n', topics: [], sources: [{ title: 'Only', url: 'https://a.example/9', source: 'Lab', published: '2026-12-20' }] });
  assert.deepEqual(all(single).filter((e) => e.tagName === 'A').map((a) => a.href), ['https://a.example/9']);
});

test('structured issues: collapsible categories, swipeable cards, folded sources', () => {
  const src = (url, extra = {}) => ({ title: 'T ' + url, url, source: 'Lab', published: '2026-12-21', ...extra });
  const content = {
    intro: '範圍延伸 **一天**',
    entries: [
      { category: 'research', headline: '<img onerror=x> 研究', summary: '結論一。', body: '- 點一\n- 點二', limits: '內部評測。',
        sources: [src('https://a.example/1'), src('javascript:alert(1)')] },
      { category: 'research', headline: '研究二', summary: '結論二。', limits: '小樣本。', sources: [src('https://a.example/2')] },
      { category: 'applied', tier: 2, coverage: ['B1', 'A1'], headline: '工具', summary: '新做法。', limits: '廠商自測。',
        update_reason: '新版', sources: [src('https://a.example/3')] },
    ],
    coverage_notes: { A2: '沒有合格內容' },
    vendors: [{ vendor: 'Lab', result: '<b>無</b>' }],
    limitations: ['某站無法載入'],
  };
  assert.deepEqual(issueSections(content).map((s) => s.entries.map((e) => e.n)), [[1, 2], [3], []]);
  const root = new El('article');
  renderIssue(root, content);
  const els = all(root);
  for (const el of els) assert.ok(SAFE_TAGS.has(el.tagName), el.tagName);
  const cats = root.children.filter((c) => c.tagName === 'DETAILS');
  assert.deepEqual(cats.map((d) => d.children[0].children[0].textContent), ['研究動態', '應用層面', '前沿產品與模型發布', '來源與工具限制']);
  assert.deepEqual(cats.map((d) => d.open), [true, true, true, false], 'categories open, limitations folded');
  assert.equal(cats[0].children[0].children[1].textContent, '2 項');
  const cards = els.filter((e) => e.className === 'issue-card');
  assert.equal(cards.length, 3);
  assert.ok(cards[0].textContent.includes('<img onerror=x> 研究'), 'headline is text');
  assert.ok(cards[0].textContent.startsWith('#1'));
  assert.ok(cards[2].textContent.startsWith('#3第二優先'), 'number and tier chip');
  assert.ok(cards[2].textContent.includes('新進展： 新版'));
  assert.deepEqual(all(cards[2]).filter((e) => e.className === 'pill').map((e) => e.textContent), ['A1 agent 架構與 harness', 'B1 安全、隱私與合規工具']);
  const refs = all(cards[0]).find((e) => e.className === 'refs');
  assert.equal(refs.open, undefined, 'sources start folded');
  assert.equal(refs.children[0].textContent, '原文（2）');
  assert.deepEqual(all(refs).filter((e) => e.tagName === 'A').map((a) => a.href), ['https://a.example/1'], 'only https links');
  assert.equal(els.filter((e) => e.tagName === 'UL' && e.className !== 'refs')[0].children.length, 2);
  const deck = els.find((e) => e.className === 'deck');
  assert.equal(deck.attrs.role, 'region');
  assert.ok(deck.listeners.scroll && deck.listeners.keydown);
  const pos = els.find((e) => e.className === 'pos');
  assert.equal(pos.textContent, '第 1 張，共 2 張');
  const [prev, next] = els.filter((e) => e.tagName === 'BUTTON');
  assert.equal(prev.disabled, true); assert.equal(next.disabled, false);
  next.listeners.click();
  assert.equal(pos.textContent, '第 2 張，共 2 張');
  const tds = els.filter((e) => e.tagName === 'TD').map((e) => e.textContent);
  assert.deepEqual(tds.slice(0, 6), ['A1 agent 架構與 harness', '#3', '', 'A2 agent 能力與工程機制', '未收錄', '沒有合格內容']);
  assert.ok(tds.includes('<b>無</b>'), 'vendor result stays text');
  assert.equal(all(cats[2]).find((e) => e.className === 'meta').textContent, '本期沒有收錄項目。');
});

test('release records have their own archive label and filter', () => {
  const card = archiveCard({ zh: '新版', title: 'Release', category: 'release',
    source: 'Lab', url: 'https://example.com/model', published: '2026-12-19', topics: [] });
  assert.match(card.textContent, /前沿產品與模型發布/);
  assert.match(readFileSync(new URL('../../research-history.html', import.meta.url), 'utf8'), /value="release"/);
});
