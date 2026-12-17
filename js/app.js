// The single-page app: review queue, today's lesson, leech clinic, word bank, settings.
// All scheduling happens in the database; this file records events and renders what comes back. Events go
// through an outbox kept on the device, so reviewing works offline and syncs later (N2).
import { $, esc, marked, safeUrl, uuid } from './util.js';
import { taipeiToday, diffDays, relDay } from './date.js';
import { reconcileQueue, figures as countFigures, isKnown } from './queue.js';
import { FILTERS, bankRows, intakeText } from './bank.js';
import { Outbox, applyEvent } from './outbox.js';
import { buildMatcher, annotate } from './lemma.js';
import { canSpeak, speak, onVoices } from './speech.js';
import { store } from './store.js';
import * as api from './api.js';

const LAST_USER = 'vocab:lastUser';
const snapKey = (uid) => 'snap:' + uid;
const outKey = (uid) => 'outbox:' + uid;

const initialState = () => ({
  today: taipeiToday(),
  loaded: false,
  status: '連線中…',
  session: null,
  uid: null,
  outbox: null,          // events not yet confirmed by the server
  offline: false,        // showing the copy saved on this device
  savedAt: null,         // when that copy was saved
  syncing: false,
  words: new Map(),      // word id -> word (shared catalogue + own words)
  cards: new Map(),      // word id -> the member's card
  days: [],
  plan: null,            // today's intake plan (R10, R11)
  settings: null,
  calibration: null,     // [{ lo, hi, n, predicted, actual }] (R37)
  requests: [],          // self-added words (R13-R17)
  feedback: new Map(),   // word id -> 'too_easy' | 'too_obscure' (R38)
  editingReq: null,      // request id being edited in the add-word form
  queue: null,
  qi: 0,
  revealed: false,
  hint: -1,
  undo: [],              // { eventId, wordId, prev, qi, hint }
  selDay: null,
  peek: null,            // word id shown under the passage (R39)
  filter: 'all',
  query: '',
  openId: null,
  busy: false,
  quizPick: new Map(),
  tab: 'new',            // today view: 'new' (today's words and passage) or 'clinic' (leech clinic)
  deckAt: 0,             // first clinic card in view, kept across re-renders
  lastLoad: 0,
  settingsDirty: false,
  page: 0,
});
const state = initialState();
let revision = 0;
let loadId = 0;
function resetUser() {
  revision++; loadId++;
  Object.assign(state, initialState());
  matcherCache = { key: '', m: null };
  $('#q').value = $('#password').value = '';
  $('#toast').style.display = 'none';
  $('#nav-research').hidden = true;
  fillAddForm(null);
  document.activeElement?.blur();
  showApp(false);
  render();
}

const rel = (d) => relDay(d, state.today);
const wordOf = (id) => state.words.get(id);
const label = (w) => esc(w.word || w.slug);
const dayOf = (iso) => taipeiToday(new Date(iso));
const online = () => navigator.onLine !== false;

function toast(m) {
  const t = $('#toast');
  t.textContent = m; t.style.display = 'block';
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.style.display = 'none'; }, 2800);
}
const failed = (what) => toast(online() ? `${what}失敗，請稍後再試` : `目前離線，${what}需要連線`);

// ---------------------------------------------------------------- small pieces

const SPEAKER = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 8.5a4.5 4.5 0 0 1 0 7M18.5 6a8 8 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const spk = (text, name) => (canSpeak() && text
  ? `<button class="spk" data-say="${esc(text)}" aria-label="朗讀 ${esc(name || text)}" title="朗讀">${SPEAKER}</button>` : '');

const examples = (list, n) => (Array.isArray(list) ? list : []).slice(0, n)
  .filter(e => e && typeof e.en === 'string' && typeof e.zh === 'string')
  .map((e) => `<div class="ex"><p>${marked(e.en)}${spk(e.en, '例句')}</p><p class="t">${esc(e.zh)}</p></div>`).join('');

const hintPool = (w, c) => [...(Array.isArray(w.examples) ? w.examples : []),
  ...(c && c.clinic && Array.isArray(c.clinic.examples) ? c.clinic.examples : [])].filter((e) => e && e.en);

const headword = (w) => `<div class="hwrow"><p class="hw">${label(w)}</p>${spk(w.word || w.slug)}</div>
  <span class="ipa">${esc(w.ipa)} ${esc(w.pos)}</span>`;

// ---------------------------------------------------------------- rendering

function renderSync() {
  const el = $('#sync');
  const n = state.outbox ? state.outbox.size : 0;
  let text = '';
  if (!state.uid) { el.hidden = true; el.textContent = ''; return; }
  if (state.offline || !online()) {
    const at = state.savedAt ? new Date(state.savedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    text = `離線中${at ? `，顯示 ${at} 存在這台裝置的資料` : ''}。${n ? `${n} 筆紀錄會在連線後同步。` : '評分會先存在這台裝置，連線後同步。'}`;
  } else if (state.syncing) text = '同步中…';
  else if (n) text = `${n} 筆紀錄等待同步。`;
  el.textContent = text;
  el.hidden = !text;
}

function renderFigures() {
  const left = state.queue ? Math.max(0, state.queue.length - state.qi) : 0;
  $('#figs').hidden = $('#app').hidden || $('#v-today').hidden;
  const f = countFigures([...state.cards.values()], state.today, left);
  $('#figs').innerHTML = `<div class="fig due"><b>${f.left}</b><span>待複習</span></div>
  <div class="fig"><b>${f.learning}</b><span>學習中</span></div>
  <div class="fig"><b>${f.known}</b><span>已掌握</span></div>
  <div class="fig"><b>${f.leeches}</b><span>待特訓</span></div>`;
}

function renderReview() {
  const r = $('#review');
  if (!state.loaded) { r.innerHTML = `<div class="done"><b>${esc(state.status)}</b>${state.status.includes("失敗") ? '<button id="reload">重試</button>' : ""}</div>`; return; }
  const { queue, qi } = state;
  if (!queue || qi >= queue.length) {
    const n = queue ? queue.length : 0;
    r.innerHTML = `<div class="done"><b>${n ? '今天的複習完成了' : '今天沒有待複習的單字'}</b>
      <p class="meta">${n ? `共複習 ${n} 個字。` : '新單字會在隔天第一次出現在這裡。'}</p><a href="#tab-new" data-jump="tab-new">閱讀每日教材 ↓</a>
      ${state.undo.length ? '<button class="link" id="undo">復原上一個動作</button>' : ''}</div>`;
    return;
  }
  const w = wordOf(queue[qi]), c = state.cards.get(queue[qi]);
  if (!w || !c) { state.qi++; renderReview(); return; }
  const pct = Math.round(qi / queue.length * 100);
  const pv = c.preview || {};
  const pool = hintPool(w, c);
  const hinted = state.hint >= 0 && pool.length > 0;
  const hintBlock = hinted ? (() => {
    const e = pool[state.hint % pool.length];
    return `<div class="ex hint"><p>${marked(e.en)}</p></div>${!state.revealed && pool.length > 1
      ? '<button class="link" id="hint-next" style="align-self:flex-start">換一句例句</button>' : ''}`;
  })() : '';
  const answer = state.revealed ? `<div class="zh">${esc(w.zh)}</div><p class="def">${esc(w.en_def)}</p>${examples(w.examples, 2)}
    ${w.nuance ? `<p class="nu"><b>辨析</b>　${esc(w.nuance)}</p>` : ''}
    ${hinted ? '<p class="meta">看過例句才想起來，這次最高算「模糊」。</p>' : ''}
    <div class="btns">
      <button class="again" data-g="1">不記得<small>${rel(pv['1'])}再考</small></button>
      <button data-g="2" class="${hinted ? 'good' : ''}">模糊<small>${rel(pv['2'])}再考</small></button>
      ${hinted ? '' : `<button class="good" data-g="3">記得<small>${rel(pv['3'])}再考</small></button>`}
    </div>`
    : `<p class="meta">${hinted ? '看了例句後想起來的話，這次最高算「模糊」。' : '先回想意思與用法，再翻開答案；不確定可以先看一句例句。'}</p>
    <div class="btns">${!hinted && pool.length ? '<button id="hint">給我一個例句</button>' : ''}<button class="main" id="reveal">顯示釋義</button></div>`;
  r.innerHTML = `<div class="prog"><span>複習 ${qi + 1} / ${queue.length}</span><span>${c.lapses ? `忘記過 ${c.lapses} 次・` : ''}加入於 ${esc(c.introduced_on)}</span></div>
  <div class="bar"><i style="width:${pct}%"></i></div>
  <div>${headword(w)}</div>
  ${hintBlock}${answer}
  ${state.undo.length ? '<button class="link" id="undo" style="align-self:flex-start">復原上一個動作</button>' : ''}`;
}

function cardStatus(c) {
  if (!c) return '尚未開始學習：會在每日新字的名額內排入。';
  if (c.archived) return '已封存，不會出現在複習中';
  if (c.suspended) return '頑固字：暫停複習，等待特訓教材';
  if (isKnown(c)) return `已掌握，下次複習：${rel(c.due)}`;
  return `下次複習：${rel(c.due)}`;
}

const recall = (c) => (c && c.retrievability != null && !c.archived
  ? `目前記得的機率約 ${Math.round(c.retrievability * 100)}%。` : '');

function wordCard(w) {
  if (!w) return '';
  const c = state.cards.get(w.id);
  const col = Array.isArray(w.collocations) && w.collocations.length
    ? `<p class="col">常見搭配：${w.collocations.map(esc).join('；')}</p>` : '';
  const src = safeUrl(w.source && w.source.url);
  const id = esc(w.id);
  const main = !c || c.archived ? '' : isKnown(c) && c.manual_known
    ? `<button class="link" data-relearn="${id}">移回學習中</button>`
    : isKnown(c) ? '' : `<button data-known="${id}">這個字我本來就會</button>`;
  const arch = !c ? '' : c.archived
    ? `<button class="link" data-unarchive="${id}">取消封存</button>`
    : `<button class="link" data-archive="${id}">封存（移出學習）</button>`;
  const fb = state.feedback.get(w.id);
  const fbBtn = (kind, text) => `<button class="link${fb === kind ? ' on' : ''}" data-fb="${kind}" data-wid="${id}"
    aria-pressed="${fb === kind}">${text}</button>`;
  const actions = `<div class="acts">${main}${arch}${w.owner ? '' : fbBtn('too_easy', '太簡單') + fbBtn('too_obscure', '太冷僻')}</div>`;
  return `<article class="card${c && isKnown(c) ? ' known' : ''}">
  <div>${headword(w)}</div>
  <div class="zh">${esc(w.zh)}</div><p class="def">${esc(w.en_def)}</p>
  ${w.nuance ? `<p class="nu"><b>辨析</b>　${esc(w.nuance)}</p>` : ''}${col}${examples(w.examples, 3)}
  ${w.context ? `<p class="ctx">${esc(w.context)}${src ? ` <a href="${esc(src)}">來源</a>` : ''}</p>` : ''}
  ${c && c.clinic ? `<details><summary>特訓教材（${esc(c.clinic.date || '')}）</summary>${clinicHtml(w, c)}</details>` : ''}
  <p class="meta">${cardStatus(c)}</p>
  ${actions}
  </article>`;
}

function clinicHtml(w, c) {
  const k = c.clinic;
  if (!k) return '';
  const ct = Array.isArray(k.contrast) ? k.contrast.filter(x => x && x.word) : [];
  const qz = Array.isArray(k.quiz) ? k.quiz.filter(q => q && q.q && Array.isArray(q.options) && q.options.includes(q.answer)) : [];
  return `<div class="clin">
  ${k.diagnosis ? `<p class="nu"><b>可能卡住的原因</b>　${esc(k.diagnosis)}</p>` : ''}
  ${ct.length ? `<table class="stack"><thead><tr><th>容易混淆的字</th><th>中文</th><th>差別</th></tr></thead><tbody>${ct.map((x) => `<tr><td class="w" data-l="容易混淆的字">${esc(x.word)}</td><td data-l="中文">${esc(x.zh)}</td><td data-l="差別">${esc(x.diff)}</td></tr>`).join('')}</tbody></table>` : ''}
  ${k.roots ? `<p class="nu"><b>字源與構詞</b>　${esc(k.roots)}</p>` : ''}
  ${k.anchor ? `<p class="nu"><b>記憶點</b>　${esc(k.anchor)}</p>` : ''}
  ${examples(k.examples, 4)}
  ${qz.map((q, i) => {
    const key = w.id + ':' + i, pick = state.quizPick.get(key), ans = String(q.answer ?? '');
    const opts = (Array.isArray(q.options) ? q.options : []).map((o) => {
      const s = String(o);
      const cls = pick == null ? '' : s === ans ? 'ok' : s === pick ? 'bad' : '';
      return `<button data-quiz="${esc(key)}" data-opt="${esc(s)}" class="${cls}">${esc(s)}</button>`;
    }).join('');
    return `<div class="quiz"><p>${esc(q.q).replace(/_{3,}/, '<span class="blank"></span>')}</p><div class="opts">${opts}</div>${pick != null ? `<p class="why">${pick === ans ? '答對了。' : `正確答案是 ${esc(ans)}。`}${esc(q.why)}</p>` : ''}</div>`;
  }).join('')}
  </div>`;
}

function renderClinic() {
  const cards = [...state.cards.values()].filter((c) => !c.archived);
  const waiting = cards.filter((c) => c.suspended);
  const recent = cards.filter((c) => !c.suspended && c.clinic && c.clinic.date && diffDays(state.today, c.clinic.date) <= 6)
    .filter((c) => wordOf(c.word_id));
  const n = waiting.length + recent.length;
  const cnt = $('#clinic-n');
  cnt.hidden = !n;
  cnt.textContent = n;
  cnt.className = 'cnt' + (recent.length ? ' hot' : '');
  $('#tab-clinic').setAttribute('aria-label', `頑固字特訓${n ? `，${n} 個字` : ''}`);
  if (!n) {
    $('#clinic').innerHTML = '<p class="empty">目前沒有頑固字。自上次特訓後又忘記 4 次的字會暫停複習並移到這裡，隔天早上的排程會為它製作特訓教材。</p>';
    return;
  }
  $('#clinic').innerHTML = `
  ${waiting.length ? `<p class="note" style="margin:0 0 14px">等待特訓：${waiting.map((c) => label(wordOf(c.word_id) || {})).join('、')}。這些字已暫停複習，隔天早上的排程會為它們製作專門教材，之後重新開始複習。</p>` : ''}
  ${waiting.filter((c) => c.clinic_count >= 3).map((c) => `<p class="note">${label(wordOf(c.word_id) || {})} 已經特訓 ${c.clinic_count} 次仍記不住。如果只需要讀得懂、不必主動使用，可以封存它。</p>
    <div class="btns tight"><button data-archive="${esc(c.word_id)}">封存 ${label(wordOf(c.word_id) || {})}</button></div>`).join('')}
  ${recent.length ? `<div class="deck-nav" id="deck-nav">
      <span class="pos" id="deck-pos" aria-live="polite"></span>
      <span class="dots" aria-hidden="true">${recent.map(() => '<i></i>').join('')}</span>
      <button data-deck="-1" aria-label="上一張">‹</button><button data-deck="1" aria-label="下一張">›</button>
    </div>
    <div class="deck" id="deck" tabindex="0" role="region" aria-roledescription="字卡" aria-label="特訓字卡，可左右滑動">${recent.map((c) => {
    const w = wordOf(c.word_id);
    return `<article class="card"><div>${headword(w)}</div><div class="zh">${esc(w.zh)}</div>${clinicHtml(w, c)}<p class="meta">特訓日期 ${esc(c.clinic.date)}，下次複習：${rel(c.due)}</p>${c.clinic_count >= 3
      ? `<p class="note">這個字已經特訓 ${c.clinic_count} 次。如果只需要讀得懂、不必主動使用，可以封存它。</p><button data-archive="${esc(w.id)}">封存這個字</button>` : ''}</article>`;
  }).join('')}</div>` : ''}`;
  const deck = $('#deck');
  if (deck) {
    deck.addEventListener('scroll', () => { state.deckAt = deckFirst(deck); deckNav(); }, { passive: true });
    deckTo(Math.min(state.deckAt, recent.length - 1), true);
  }
}

// The clinic deck scrolls sideways one card at a time (two on wide screens); swipe, the arrow buttons or the
// arrow keys move it, and the position survives re-renders such as answering a quiz.
const deckCards = (deck) => [...deck.children];
function deckFirst(deck) {
  const cs = deckCards(deck);
  let best = 0;
  cs.forEach((c, i) => { if (Math.abs(c.offsetLeft - deck.scrollLeft) < Math.abs(cs[best].offsetLeft - deck.scrollLeft)) best = i; });
  return best;
}
function deckTo(i, instant) {
  const deck = $('#deck');
  if (!deck) return;
  const cs = deckCards(deck);
  const c = cs[Math.max(0, Math.min(i, cs.length - 1))];
  if (c) deck.scrollTo({ left: c.offsetLeft, behavior: instant ? 'instant' : undefined });
  if (instant) state.deckAt = deck.clientWidth ? deckFirst(deck) : state.deckAt;
  deckNav();
}
function deckNav() {
  const deck = $('#deck'), nav = $('#deck-nav');
  if (!deck || !nav) return;
  const cs = deckCards(deck);
  const vis = cs.map((c) => c.offsetLeft >= deck.scrollLeft - 4 && c.offsetLeft + c.offsetWidth <= deck.scrollLeft + deck.clientWidth + 4);
  const shown = vis.reduce((a, v) => a + v, 0) || 1;
  nav.hidden = !deck.clientWidth || shown >= cs.length;
  const first = Math.max(0, vis.indexOf(true));
  const last = first + shown - 1;
  $('#deck-pos').textContent = shown > 1 ? `第 ${first + 1}–${last + 1} 張，共 ${cs.length} 張` : `第 ${first + 1} 張，共 ${cs.length} 張`;
  nav.querySelectorAll('.dots i').forEach((d, i) => d.classList.toggle('on', vis[i]));
  nav.querySelector('[data-deck="-1"]').disabled = first <= 0;
  nav.querySelector('[data-deck="1"]').disabled = last >= cs.length - 1;
}

function renderTabs() {
  for (const t of ['new', 'clinic']) {
    const on = state.tab === t;
    const b = $('#tab-' + t);
    b.setAttribute('aria-selected', on);
    b.tabIndex = on ? 0 : -1;
    $('#p-' + t).hidden = !on;
  }
  if (state.tab === 'clinic') deckTo(state.deckAt, true);
}

function selectTab(t, focus) {
  state.tab = t;
  renderTabs();
  if (focus) $('#tab-' + t).focus();
}

// Words in the passage that the member has met can be tapped for their meaning and memory state (R39).
let matcherCache = { key: '', m: null };
function passageMatcher(d) {
  const key = `${d.date}:${state.words.size}:${state.cards.size}`;
  if (matcherCache.key === key) return matcherCache.m;
  const first = new Set([...(d.new_words || []), ...(d.weak || [])]);
  const entries = [...first, ...[...state.cards.keys()].filter((id) => !first.has(id))]
    .map((id) => wordOf(id)).filter(Boolean).map((w) => ({ id: w.id, word: w.word || w.slug }));
  matcherCache = { key, m: buildMatcher(entries) };
  return matcherCache.m;
}

function passageHtml(d) {
  return annotate(d.passage_en, passageMatcher(d)).map((s) => {
    const t = esc(s.text);
    const btn = s.id ? `<button class="lw" data-peek="${esc(s.id)}" aria-expanded="${state.peek === s.id}">${t}</button>` : t;
    return s.target ? `<mark>${btn}</mark>` : btn;
  }).join('');
}

function peekHtml() {
  const w = state.peek && wordOf(state.peek);
  if (!w) return '';
  const c = state.cards.get(w.id);
  return `<div class="peek" role="region" aria-label="${label(w)} 的釋義">
    <div>${headword(w)}</div>
    <div class="zh">${esc(w.zh)}</div><p class="def">${esc(w.en_def)}</p>
    <p class="meta">${cardStatus(c)}${c ? '　' + recall(c) : ''}</p>
    <button class="link" data-peek-close>關閉</button></div>`;
}

function renderDay() {
  const d = state.days.find((x) => x.date === state.selDay) || state.days[0];
  $('#days').innerHTML = state.days.map((x) => `<button data-day="${esc(x.date)}" aria-pressed="${x === d}">${x.date === state.today ? '今天' : esc(x.date.slice(5).replace('-', '/'))}</button>`).join('');
  const nav = $('#lesson-nav');
  if (nav) nav.innerHTML = d ? `<div class="lesson-nav"><h3>${d.date === state.today ? '今天的教材' : esc(d.date) + ' 教材'}</h3>
    ${d.passage_en ? '<a href="#passage-box" data-jump="passage-box">直接讀短文 ↓</a>' : ''}</div>
    ${!state.selDay && d.date !== state.today ? '<p class="note">尚未讀到今天的教材，以下顯示最近一期。</p>' : ''}` : '';
  const selected = $('#days [aria-pressed=true]');
  if (selected) $('#days').scrollLeft = Math.max(0, selected.offsetLeft - $('#days').offsetLeft - 8);
  if (!d) {
    $('#newwords').innerHTML = `<p class="empty">${state.loaded ? '還沒有任何課程。排程每天早上 6:51 會在這裡加入 5 個新字。' : esc(state.status)}</p>`;
    $('#passage-box').innerHTML = '';
    renderIntake(null);
    return;
  }
  renderIntake(d);
  $('#newwords').innerHTML = (d.new_words || []).map((id) => wordCard(wordOf(id))).join('');
  const hk = d.hook || {}, u = safeUrl(hk.url);
  const weak = (d.weak || []).map((id) => wordOf(id)).filter(Boolean);
  $('#passage-box').innerHTML = d.passage_en ? `<h2>短文練習</h2>
  ${hk.title ? `<p class="hook">新聞背景：${u ? `<a href="${esc(u)}">${esc(hk.title)}</a>` : esc(hk.title)}${hk.source ? `（${esc(hk.source)}）` : ''}</p>` : ''}
  <p class="passage">${passageHtml(d)}</p>
  <div id="peek" aria-live="polite">${peekHtml()}</div>
  <p class="note">點一下標示的字可以看釋義與記憶狀態，虛線底線是之前學過的字。${spk(d.passage_en, '整篇短文')}</p>
  ${d.passage_zh ? `<details><summary>顯示中文翻譯</summary><p>${esc(d.passage_zh)}</p></details>` : ''}
  ${weak.length ? `<p class="note">短文中也重複使用了較常忘記的舊字：${weak.map(label).join('、')}</p>` : ''}` : '';
}

// What the member started today, and the controls to learn more or skip (R10, R11).
function renderIntake(d) {
  const box = $('#intake');
  const p = state.plan;
  if (!p || (state.selDay && d && d.date !== state.today)) { box.innerHTML = ''; return; }
  const lesson = new Set(d?.date === state.today ? d.new_words : []);
  const extra = [...state.cards.values()]
    .filter((c) => c.introduced_on === state.today && !lesson.has(c.word_id))
    .map((c) => wordOf(c.word_id)).filter(Boolean);
  box.innerHTML = `<p class="note intake">${esc(intakeText(p))}</p>
  <div class="btns tight">
    ${p.skipped ? '<button data-intake="resume">恢復今天的新字</button>'
      : `<button data-intake="more">多學 3 個</button><button data-intake="skip">今天跳過新字</button>`}
  </div>
  ${extra.length ? `<h3>今天另外開始學的字</h3><p class="note">以下是從待學佇列排入的字，包含自己加的字或過往教材。</p>
    <div class="grid">${extra.map(wordCard).join('')}</div><h3>共用教材</h3>` : ''}`;
}

function pill(c) {
  if (c.archived) return '<span class="pill">已封存</span>';
  if (c.suspended) return '<span class="pill f">頑固字</span>';
  if (isKnown(c)) return '<span class="pill k">已掌握</span>';
  if ((c.lapses || 0) >= 2) return '<span class="pill f">常忘記</span>';
  return '<span class="pill">學習中</span>';
}

function requestStatus(r) {
  if (r.status === 'needs_confirmation') {
    return `<span class="pill f">需要確認</span>${r.suggestion ? `<p class="meta">${esc(r.suggestion)}</p>` : ''}`;
  }
  return '<span class="pill">等待排程補教材</span><p class="meta">下一次排程（每天 06:51）會補齊教材。</p>';
}

function renderBank() {
  $('#chips').innerHTML = Object.entries(FILTERS).map(([k, v]) =>
    `<button data-f="${k}" aria-pressed="${state.filter === k}">${v}</button>`).join('');
  const rows = bankRows({ words: state.words, cards: state.cards, requests: state.requests }, state.filter, state.query);
  $('#tb-empty').hidden = rows.length > 0;
  const size = 50;
  state.page = Math.min(state.page, Math.max(0, Math.ceil(rows.length / size) - 1));
  const start = state.page * size;
  const controls = rows.length > size ? `<div><button data-page="-1" ${start ? '' : 'disabled'}>上一頁</button>
    <button data-page="1" ${start + size >= rows.length ? 'disabled' : ''}>下一頁</button></div>` : '';
  const top = $('#bank-nav'), bottom = $('#bank-bottom');
  if (top) top.innerHTML = `<span>${FILTERS[state.filter]} · ${controls ? (start + 1) + '–' + Math.min(rows.length, start + size) + ' / ' : ''}${rows.length} 筆</span>${controls}`;
  if (bottom) bottom.innerHTML = controls;
  const visible = top ? rows.slice(start, start + size) : rows;
  $('#tb').innerHTML = visible.map((r) => {
    if (r.type === 'request') {
      const q = r.request;
      return `<tr><td class="w" data-l="單字">${esc(q.input)}</td><td data-l="備註">${esc(q.note || q.sentence || '')}</td><td colspan="2" data-l="狀態">${requestStatus(q)}</td>
        <td class="n" data-l=""><button class="link" data-req-edit="${esc(q.id)}">修改</button> <button class="link" data-req-del="${esc(q.id)}">刪除</button></td></tr>`;
    }
    const w = r.word, c = r.card;
    const row = c
      ? `<td data-l="狀態">${pill(c)}</td><td class="d" data-l="下次複習">${c.suspended || c.archived ? '—' : rel(c.due)}</td><td class="n" data-l="忘記次數">${+c.lapses || 0}</td>`
      : `<td data-l="狀態"><span class="pill">待學</span></td><td class="d" data-l="下次複習">—</td><td class="n" data-l="忘記次數">—</td>`;
    return `<tr class="row" data-open="${esc(w.id)}" tabindex="0" aria-expanded="${state.openId === w.id}"><td class="w" data-l="單字">${label(w)}</td><td data-l="中文">${esc(w.zh)}</td>${row}</tr>`
      + (state.openId === w.id ? `<tr class="det"><td colspan="5">${wordCard(w)}</td></tr>` : '');
  }).join('');
}

const RETENTIONS = [
  [0.8, '0.80', '複習最少，較常忘記'],
  [0.85, '0.85', ''],
  [0.9, '0.90', '預設'],
  [0.95, '0.95', '複習最多，最少忘記'],
];

function renderSettings() {
  const s = state.settings || {};
  const ret = s.desired_retention ?? 0.9;
  const form = $('#settings-form');
  if (!state.settingsDirty && !form.contains(document.activeElement)) {
    $('#s-new').value = s.daily_new_max ?? 5;
    $('#s-limit').value = s.review_limit ?? 30;
    $('#s-ret').innerHTML = RETENTIONS.map(([v, t, hint]) => `<label class="opt"><input type="radio" name="ret" value="${v}"
      ${Math.abs(v - ret) < 1e-9 ? 'checked' : ''}> ${t}${hint ? `<small>${hint}</small>` : ''}</label>`).join('');
  }
  $('#s-weights').innerHTML = weightsText(s);
  $('#s-calib').innerHTML = calibrationHtml(state.calibration);
  const n = state.outbox ? state.outbox.size : 0;
  $('#s-sync').textContent = n ? `這台裝置還有 ${n} 筆紀錄等待同步，同步完成前無法登出。` : '這台裝置的紀錄都已同步。';
}

const FIT_MIN = 400;   // reviews before the monthly optimizer fits personal parameters (private.fsrs_training_data)
const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;

// Which FSRS parameters are in use, and how the personal ones were fitted (R36).
function weightsText(s) {
  const m = s.weights_meta || {};
  if (s.weights) {
    const gain = m.log_loss_baseline ? 1 - m.log_loss / m.log_loss_baseline : null;
    return `目前使用<b>依你的評分紀錄擬合的個人參數</b>，${m.fitted_at ? `擬合於 ${esc(String(m.fitted_at).slice(0, 10))}，` : ''}`
      + `使用 ${esc(m.reviews)} 筆評分。${gain != null ? `在分卡交叉驗證中，預測誤差（log loss）比原本的參數低 ${pct(gain, 1)}。` : ''}`;
  }
  const n = (state.calibration || []).reduce((a, b) => a + Number(b.n), 0);
  return `目前使用 <b>FSRS-6 的預設參數</b>。每月 1 日的排程會在有效樣本達 ${FIT_MIN} 筆後，用官方 optimizer 擬合你的個人參數；`
    + `只有在預測得比目前更準時才會換用。${state.calibration ? `目前校準表有 ${n} 筆評分。擬合會排除每張卡的首筆評分及標過「本來就會」的卡片，實際筆數可能不同。` : ''}`
    + (m.fitted_at && m.reason ? `（${esc(m.reason)}）` : '');
}

// Calibration table (R37): does "80% likely to remember" really mean 80%?
function calibrationHtml(rows) {
  if (!rows) return `<p class="meta">${online() ? '讀取中…' : '需要連線才能計算。'}</p>`;
  const used = rows.filter((r) => Number(r.n) > 0);
  if (!used.length) return '<p class="meta">還沒有足夠的複習紀錄。至少要隔天複習過的字才會出現在這裡。</p>';
  const total = used.reduce((a, r) => a + Number(r.n), 0);
  const avg = (k) => used.reduce((a, r) => a + Number(r.n) * r[k], 0) / total;
  return `<table class="calib"><thead><tr><th>預測記得的機率</th><th class="n">次數</th><th class="n">預測平均</th><th class="n">實際記得</th><th class="n">差距</th></tr></thead><tbody>
  ${used.map((r) => {
    const few = Number(r.n) < 20;
    const diff = r.actual - r.predicted;
    return `<tr class="${few ? 'few' : ''}"><td>${pct(r.lo)}–${pct(r.hi)}</td><td class="n">${r.n}</td><td class="n">${pct(r.predicted)}</td>
      <td class="n">${pct(r.actual)}</td><td class="n">${diff >= 0 ? '+' : '−'}${pct(Math.abs(diff))}</td></tr>`;
  }).join('')}
  <tr class="sum"><td>全部</td><td class="n">${total}</td><td class="n">${pct(avg('predicted'))}</td><td class="n">${pct(avg('actual'))}</td><td></td></tr>
  </tbody></table>
  <p class="note">「實際記得」是評為模糊或記得的比例。差距為正代表你記得的比預測好，負的代表比預測差。灰色的組樣本少於 20 次，差距主要是隨機波動，不宜解讀。預測以目前使用的參數重新計算。</p>`;
}

async function loadCalibration() {
  if (!state.session || !online()) return;
  const token = revision;
  try {
    const rows = await api.myCalibration();
    if (token !== revision) return;
    state.calibration = rows;
  } catch (e) { /* keep the old one */ }
  if (location.hash === '#settings') renderSettings();
}

// The add-word form doubles as the editor for an open request.
function fillAddForm(r) {
  state.editingReq = r ? r.id : null;
  $('#aw-input').value = r ? r.input : '';
  $('#aw-sentence').value = r ? r.sentence || '' : '';
  $('#aw-url').value = r ? r.url || '' : '';
  $('#aw-note').value = r ? r.note || '' : '';
  $('#aw-more').open = !!(r && (r.sentence || r.url || r.note));
  $('#aw-submit').textContent = r ? '儲存修改' : '加入';
  $('#aw-cancel').hidden = !r;
  if (r) $('#aw-input').focus();
}

async function submitAddForm() {
  const token = revision;
  const f = { input: $('#aw-input').value.trim(), sentence: $('#aw-sentence').value.trim(),
    url: $('#aw-url').value.trim(), note: $('#aw-note').value.trim() };
  if (!f.input) { toast('請輸入英文單字或片語'); return; }
  if (f.url && !/^https?:\/\//.test(f.url)) { toast('網址要以 http:// 或 https:// 開頭'); return; }
  if (state.busy) return;
  state.busy = true;
  try {
    if (state.editingReq) {
      const r = await api.updateRequest(state.editingReq, f);
    if (token !== revision) return;
      state.requests = state.requests.map((x) => (x.id === r.id ? r : x));
      toast('已修改，下一次排程會重新處理');
    } else {
      const r = await api.addWord(f);
    if (token !== revision) return;
      state.requests = [r, ...state.requests];
      if (r.status === 'done') {
        const c = state.cards.get(r.word_id);
        toast(c ? `${f.input} 已經在你的單字本裡` : `${f.input} 已有教材，會優先排入學習`);
      } else toast(`已加入 ${f.input}，排程會補齊教材`);
    }
    fillAddForm(null);
  } catch (e) {
    failed('儲存');
  } finally {
    state.busy = false;
  }
  renderBank();
}

const VIEWS = ['today', 'words', 'settings'];

function route() {
  const v = VIEWS.find((x) => location.hash === '#' + x) || 'today';
  for (const x of VIEWS) {
    $('#v-' + x).hidden = v !== x;
    $('#nav-' + x).setAttribute('aria-current', v === x ? 'page' : 'false');
  }
  renderFigures();
  if (v === 'settings') { renderSettings(); loadCalibration(); }
  if (v === 'words') renderBank();
}

function render() {
  $('#today').textContent = state.today.replace(/-/g, ' / ') + '　台北時間';
  renderSync(); renderFigures(); renderReview(); renderClinic(); renderDay(); renderTabs();
  if (!state.loaded || !$('#v-words').hidden) renderBank();
  renderSettings();
}

// ---------------------------------------------------------------- events and sync

// The card with every event still waiting in the outbox applied on top.
function withPending(card) {
  let c = card;
  for (const ev of state.outbox ? state.outbox.items : []) {
    if (c && ev.word_id === c.word_id) c = applyEvent(c, ev, dayOf(ev.at));
  }
  return c;
}

// Patch the saved server snapshot with confirmed cards only. Pending effects are replayed on open.
async function cacheCard(card) {
  await store.update(snapKey(state.uid), snap => {
    if (snap) snap.cards = snap.cards.map(c => c.word_id === card.word_id ? card : c);
    return snap;
  }).catch(() => {});
}

async function sync() {
  const ob = state.outbox;
  if (!ob || !ob.size || !state.session || state.session.user.id !== state.uid) { renderSync(); return; }
  state.syncing = true; renderSync();
  let r;
  try {
    r = await ob.flush(async ev => {
      if (state.outbox !== ob || state.session?.user.id !== state.uid) throw Error('session changed');
      const card = await api.recordEvent(ev);
      if (!card) throw Error('missing confirmation');
      if (state.outbox === ob) await cacheCard(card);
      return card;
    }, {
      onSent: (ev, card) => {
        if (state.outbox !== ob) return;
        const before = state.cards.get(card.word_id);
        state.cards.set(card.word_id, withPending(card));
        if (card.suspended && !(before && before.suspended)) {
          toast(`${wordOf(card.word_id)?.word || ''} 已多次忘記，移到頑固字，排程會製作專門教材`);
        }
      },
      onRejected: (ev, err) => {
        if (state.outbox !== ob) return;
        const prev = state.undo.find(u => u.eventId === ev.id)?.prev;
        if (prev) state.cards.set(ev.word_id, withPending(prev));
        state.undo = state.undo.filter((u) => u.eventId !== ev.id);
        toast(`有一筆紀錄無法儲存，已略過（${err.message || err.code}）`);
      },
    });
  } catch {
    if (state.outbox === ob) toast('無法更新裝置紀錄，稍後會再同步');
  }
  if (state.outbox !== ob) return;
  state.syncing = false;
  if (!r) { renderSync(); return; }
  if (r.rejected) { state.queue = null; state.undo = []; void load(); }
  ensureQueue();
  if (r.left && !state.offline) state.offline = !online();
  render();
}

// Records an event on this device first, so it is never lost, then tries to send it.
async function send(ev, undoEntry, msg) {
  if (!state.outbox) return false;
  const ob = state.outbox;
  try { await ob.add(ev); }
  catch { toast('裝置無法儲存紀錄，這次操作未送出。請檢查儲存空間後再試。'); return false; }
  if (state.outbox !== ob) return false;
  loadId++;
  const prev = state.cards.get(ev.word_id);
  if (prev) state.cards.set(ev.word_id, applyEvent(prev, ev, state.today));
  state.undo.push({ ...undoEntry, eventId: ev.id, wordId: ev.word_id, prev });
  if (msg) toast(msg);
  sync();
  return true;
}

async function grade(g) {
  const id = state.queue && state.queue[state.qi];
  if (!id || state.busy || !state.revealed || checkDay()) return;
  const hinted = state.hint >= 0;
  if (hinted && g === 3) g = 2;
  const ev = { id: uuid(), word_id: id, kind: 'grade', grade: g, hinted, at: new Date().toISOString() };
  state.busy = true;
  try {
    if (await send(ev, { qi: state.qi, hint: state.hint })) { state.qi++; state.revealed = false; state.hint = -1; }
  } finally { state.busy = false; }
  render();
  if ($('#review').getBoundingClientRect().top < 0) $('#review').scrollIntoView();
}

async function manual(kind, wordId, msg) {
  if (state.busy) return;
  state.busy = true;
  try { await send({ id: uuid(), word_id: wordId, kind, at: new Date().toISOString() }, { qi: null }, msg); }
  finally { state.busy = false; }
  ensureQueue(); render();
}

async function undo() {
  if (state.busy || !state.undo.length) return;
  const ob = state.outbox;
  const u = state.undo.pop();
  loadId++;
  state.busy = true;
  try {
    if (await state.outbox.remove(u.eventId)) {
      if (ob !== state.outbox) return;
      if (u.prev) state.cards.set(u.wordId, u.prev);
    } else {
      if (ob.running) await ob.running;
      if (ob !== state.outbox) return;
      if (ob.has(u.eventId)) throw Error('unconfirmed');
      if (!state.session) throw new Error('offline');
      const card = await api.undoEvent(u.eventId);
      if (ob !== state.outbox) return;
      if (!card) throw Error('missing confirmation');
      state.cards.set(card.word_id, withPending(card));
      cacheCard(card);
    }
    ensureQueue();
    if (u.qi != null && state.queue.includes(u.wordId)) {
      const pos = state.queue.indexOf(u.wordId);
      state.queue.splice(pos, 1);
      state.queue.splice(state.qi, 0, u.wordId);
      state.revealed = true; state.hint = u.hint ?? -1;
    }
    toast('已復原');
  } catch (e) {
    if (ob !== state.outbox) return;
    state.undo.push(u);
    failed('復原已同步的紀錄');
  } finally {
    state.busy = false;
  }
  render();
}

async function feedback(wordId, kind) {
  const token = revision;
  if (state.busy) return;
  state.busy = true;
  const previous = state.feedback.get(wordId);
  const next = previous === kind ? null : kind;
  try {
    await api.setFeedback(wordId, next, previous);
    if (token !== revision) return;
    if (next) state.feedback.set(wordId, next); else state.feedback.delete(wordId);
    toast(next ? '已記錄回饋，排程選字時會參考' : '已撤回回饋');
  } catch (e) { if (token === revision) failed('儲存回饋'); }
  finally { if (token === revision) state.busy = false; }
  render();
}

async function intake(action) {
  const token = revision;
  if (state.busy) return;
  state.busy = true;
  try {
    const p = state.plan || { extra: 0 };
    const plan = action === 'more' ? await api.setIntake({ extra: (p.extra || 0) + 3 })
      : await api.setIntake({ skip: action === 'skip' });
    if (token !== revision) return;
    state.plan = plan;
  } catch (e) { failed('更新新字數量'); }
  state.busy = false;
  await load();
}

async function removeRequest(id) {
  const token = revision;
  try {
    await api.deleteRequest(id);
    if (token !== revision) return;
    state.requests = state.requests.filter((r) => r.id !== id);
    if (state.editingReq === id) fillAddForm(null);
    toast('已刪除');
  } catch (e) { failed('刪除'); }
  renderBank();
}

async function saveSettings() {
  const token = revision;
  if (state.busy) return;
  const dailyNewMax = +$('#s-new').value, reviewLimit = +$('#s-limit').value;
  const picked = document.querySelector('#s-ret input:checked');
  if (!Number.isInteger(dailyNewMax) || dailyNewMax < 0 || dailyNewMax > 30) { toast('每天新字上限要在 0 到 30 之間'); return; }
  if (!Number.isInteger(reviewLimit) || reviewLimit < 5 || reviewLimit > 500) { toast('複習量門檻要在 5 到 500 之間'); return; }
  const retention = picked ? +picked.value : null;
  const changedRet = retention != null && Math.abs(retention - (state.settings?.desired_retention ?? 0.9)) > 1e-9;
  state.busy = true;
  try {
    const settings = await api.saveSettings({ retention, dailyNewMax, reviewLimit });
    if (token !== revision) return;
    state.settingsDirty = false;
    state.settings = settings;
    toast(changedRet ? '已儲存，所有字的下次複習日已重新計算' : '已儲存設定');
    document.activeElement?.blur();
  } catch (e) { failed('儲存設定'); state.busy = false; return; }
  state.busy = false;
  await load();
}

async function exportData() {
  try {
    const token = revision;
    if (!state.loaded || state.outbox?.size || state.offline) return toast('請先連線並完成同步，再匯出資料');
    const log = await api.exportData();
    if (revision !== token || state.outbox?.size) return;
    const own = new Set(state.cards.keys());
    const data = {
      exported_at: new Date().toISOString(),
      settings: state.settings,
      cards: [...state.cards.values()],
      words: [...state.words.values()].filter((w) => own.has(w.id) || w.owner),
      review_log: log,
      requests: state.requests,
      feedback: [...state.feedback].map(([word_id, kind]) => ({ word_id, kind })),
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `daily-vocab-${state.today}.json`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (e) { failed('匯出'); }
}

// ---------------------------------------------------------------- data

function ensureQueue() {
  reconcileQueue(state);
}

function hydrate(data) {
  state.words = new Map(data.words.map((w) => [w.id, w]));
  state.cards = new Map(data.cards.map((c) => [c.word_id, withPending(c)]));
  state.days = data.days;
  state.plan = data.savedAt && dayOf(data.savedAt) !== state.today ? null : data.plan;
  matcherCache.key = '';
  state.settings = data.settings || null;
  state.requests = data.requests;
  state.feedback = new Map(data.feedback.map((f) => [f.word_id, f.kind]));
  state.loaded = true;
  ensureQueue();
}

// Opens this member's outbox and saved copy; shows the saved copy at once if nothing is loaded yet.
async function openUser(uid) {
  if (state.uid !== uid) {
    resetUser();
    const token = revision;
    state.uid = uid;
    const [ob, snap] = await Promise.all([new Outbox(store, outKey(uid)).load(), store.get(snapKey(uid))]);
    if (token !== revision) return false;
    state.outbox = ob;
    if (snap) {
      try { hydrate(snap); state.savedAt = snap.savedAt; state.offline = true; }
      catch { state.loaded = false; }
    }
  }
  try { localStorage.setItem(LAST_USER, uid); } catch {}
  return state.loaded;
}

async function load() {
  if (!state.session || !state.outbox || state.session.user.id !== state.uid) return;
  const token = ++loadId;
  await sync();
  if (token !== loadId) return;
  try {
    const data = await api.loadAll();
    if (token !== loadId) return;
    hydrate(data);
    state.offline = false;
    state.savedAt = new Date().toISOString();
    state.lastLoad = Date.now();
    store.set(snapKey(state.uid), { ...data, savedAt: state.savedAt });
    showResearchLink();
    if (location.hash === '#settings') loadCalibration();
  } catch (e) {
    if (token !== loadId) return;
    if (state.loaded) { state.offline = true; ensureQueue(); }
    else state.status = online() ? '讀取單字庫失敗：' + (e?.message || '') : '目前離線，這台裝置上也還沒有存過單字本。';
  }
  render();
}

// The link to the AI research pages is shown only to accounts on the research reader list. A failed check
// leaves it as it is; it never affects loading or syncing the vocabulary data.
function showResearchLink() {
  const token = revision;
  api.researchAccess().then((ok) => { if (token === revision) $('#nav-research').hidden = !ok; }).catch(() => {});
}

// No session, but this device has a saved copy and is offline: show the copy and keep recording.
async function openOffline() {
  let uid = null;
  try { uid = localStorage.getItem(LAST_USER); } catch (e) { /* ignore */ }
  if (!uid || online() && api.ready()) return false;
  if (!(await openUser(uid)) || state.session || state.uid !== uid) return false;
  state.offline = true;
  showApp(true);
  render();
  return true;
}

// The learning day changes at midnight Taipei: start a fresh queue and pull the new day's words.
function checkDay() {
  const now = taipeiToday();
  if (now === state.today) return false;
  state.today = now;
  state.queue = null; state.qi = 0; state.undo = []; state.selDay = null;
  state.plan = state.peek = null;
  state.hint = -1; state.revealed = false;
  ensureQueue(); render();
  if (state.session) load();
  return true;
}

async function signOut() {
  if (state.busy || !state.uid) return;
  const token = revision;
  const pending = await store.get(outKey(state.uid));
  if (token !== revision || state.busy) return;
  if (pending?.length && state.outbox && !state.outbox.running) await state.outbox.load();
  if (state.outbox && state.outbox.size) {
    toast(`還有 ${state.outbox.size} 筆紀錄尚未同步，連線同步後再登出`);
    sync();
    return;
  }
  const uid = state.uid;
  if (!api.ready()) return failed('登出');
  try { if ((await api.signOut()).error) return failed('登出'); }
  catch { return failed('登出'); }
  if (uid) await store.del(snapKey(uid));
  try { if (localStorage.getItem(LAST_USER) === uid) localStorage.removeItem(LAST_USER); } catch {}
}

// ---------------------------------------------------------------- wiring

function showApp(on) {
  $('#auth').hidden = on;
  $('#app').hidden = !on;
  for (const x of document.querySelectorAll('.appbit')) x.hidden = !on;
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('button,tr.row');
  if (!t) return;
  const d = t.dataset;
  if (d.jump) {
    e.preventDefault();
    if (d.jump === 'tab-new') selectTab('new');
    const el = document.getElementById(d.jump);
    el.focus({preventScroll:true}); el.scrollIntoView();
  } else if (d.page) {
    state.page = Math.max(0, state.page + Number(d.page));
    state.openId = null; renderBank(); $('#bank-nav').scrollIntoView();
    $('#bank-nav button:not(:disabled)')?.focus({preventScroll:true});
  } else if (t.id === 'reveal') { state.revealed = true; renderReview(); }
  else if (t.id === 'hint') { state.hint = 0; renderReview(); }
  else if (t.id === 'hint-next') { state.hint++; renderReview(); }
  else if (d.say) speak(d.say);
  else if (d.g) grade(+d.g);
  else if (t.id === 'undo') undo();
  else if (t.id === 'reload') load();
  else if (t.id === 'signout') signOut();
  else if (t.id === 'export') exportData();
  else if (d.known) manual('known', d.known, `已將 ${wordOf(d.known)?.word || ''} 標為掌握`);
  else if (d.archive) manual('archive', d.archive, `已封存 ${wordOf(d.archive)?.word || ''}，不會再出現在複習中`);
  else if (d.unarchive) manual('unarchive', d.unarchive, `已取消封存 ${wordOf(d.unarchive)?.word || ''}`);
  else if (d.fb) feedback(d.wid, d.fb);
  else if (d.intake) intake(d.intake);
  else if (d.reqEdit) fillAddForm(state.requests.find((r) => r.id === d.reqEdit));
  else if (d.reqDel) removeRequest(d.reqDel);
  else if (t.id === 'aw-cancel') fillAddForm(null);
  else if (d.relearn) manual('relearn', d.relearn, `${wordOf(d.relearn)?.word || ''} 明天會再出現`);
  else if (d.quiz) { if (!state.quizPick.has(d.quiz)) { state.quizPick.set(d.quiz, d.opt); renderClinic(); renderDay(); renderBank(); } }
  else if (d.peek) { state.peek = state.peek === d.peek ? null : d.peek; renderDay(); }
  else if ('peekClose' in d) { const id = state.peek; state.peek = null; renderDay(); document.querySelector(`[data-peek="${CSS.escape(id || '')}"]`)?.focus(); }
  else if (d.day) { state.selDay = d.day; state.peek = null; renderDay(); }
  else if (d.tab) selectTab(d.tab);
  else if (d.deck) { const deck = $('#deck'); if (deck) deckTo(deckFirst(deck) + Number(d.deck)); }
  else if (d.f) {
    state.page = 0; state.filter = d.f;
    for (const b of document.querySelectorAll('#chips button')) b.setAttribute('aria-pressed', b === t);
    renderBank();
    $('#chips [aria-pressed=true]')?.focus();
  } else if (d.open) { state.openId = state.openId === d.open ? null : d.open; renderBank(); }
});

document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.repeat || e.target.matches('input,textarea,select') || (e.key === ' ' && e.target.closest('button,summary,a'))) return;
  if (e.target.matches('[role=tab]') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
    e.preventDefault();
    const tabs = ['new', 'clinic'], i = tabs.indexOf(e.target.dataset.tab);
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    selectTab(tabs[j], true);
    return;
  }
  if (e.key === 'Enter' && e.target.matches('tr.row')) {
    state.openId = state.openId === e.target.dataset.open ? null : e.target.dataset.open; renderBank(); return;
  }
  if (e.key === 'Escape' && state.peek) { state.peek = null; renderDay(); return; }
  if ($('#app').hidden) return;
  const { queue, qi } = state;
  if (location.hash === '#words' || location.hash === '#settings' || !queue || qi >= queue.length) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const w = wordOf(queue[qi]);
  if (e.key === ' ' && !state.revealed) { e.preventDefault(); state.revealed = true; renderReview(); }
  else if (e.key === 's' || e.key === 'S') { if (w) speak(w.word || w.slug); }
  else if (!state.revealed && (e.key === 'h' || e.key === 'H')) {
    if (w && hintPool(w, state.cards.get(queue[qi])).length) { state.hint = state.hint < 0 ? 0 : state.hint + 1; renderReview(); }
  } else if (state.revealed && ['1', '2', '3'].includes(e.key)) grade(+e.key);
});

$('#q').addEventListener('input', (e) => { state.page = 0; state.query = e.target.value; renderBank(); });
$('#add-word').addEventListener('submit', (e) => { e.preventDefault(); submitAddForm(); });
$('#settings-form').addEventListener('input', () => { state.settingsDirty = true; });
$('#settings-form').addEventListener('submit', (e) => { e.preventDefault(); saveSettings(); });
window.addEventListener('hashchange', route);
window.addEventListener('online', async () => {
  renderSync();
  if (!api.ready()) { location.reload(); return; }
  const token = revision;
  const s = await api.currentSession().catch(() => null);
  if (token !== revision) return;
  if (s) {
    if (state.uid !== s.user.id || !state.session) handleSession(s);
    else load();
  }
  else if (!state.session) { showApp(false); $('#auth-msg').textContent = '請重新登入，這台裝置上的紀錄會在登入後同步。'; }
});
window.addEventListener('offline', () => { state.offline = true; renderSync(); });
window.addEventListener('resize', () => deckNav(), { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.uid) return;
  if (!checkDay() && Date.now() - state.lastLoad > 60000 && !state.busy) load();
});
setInterval(() => {
  if (!state.loaded || checkDay() || state.busy || !online() || !state.session) return;
  if (state.offline) load();
  else if (state.outbox?.size && !state.syncing) sync();
}, 60000);
onVoices(() => { if (state.loaded) render(); });

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#email').value.trim(), password = $('#password').value;
  const msg = $('#auth-msg');
  if (!email || !password) { msg.textContent = '請輸入 email 與密碼。'; return; }
  msg.textContent = '登入中…';
  const { error } = await api.signIn(email, password);
  if (error) {
    msg.textContent = error.message === 'Email not confirmed' ? '這個 email 還沒確認，請先點確認信的連結。'
      : online() ? '登入失敗：email 或密碼錯誤。' : '目前離線，無法登入。';
  }
});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Right after a deploy the browser can still hold an older index.html (GitHub Pages sends max-age=600) next to
// this newer script, and rendering then fails on elements the old page lacks. Signing in must not depend on
// that, so a failed first render does not stop the Supabase client below from starting; the page fetches a
// fresh copy of itself and reloads once (at most once a minute, so a real bug cannot loop).
try { route(); render(); } catch (e) {
  console.error(e);
  let last = 0;
  try { last = +sessionStorage.getItem('vocab:staleReload') || 0; } catch (x) { /* storage may be blocked */ }
  if (Date.now() - last > 60000) {
    try { sessionStorage.setItem('vocab:staleReload', String(Date.now())); } catch (x) { /* ignore */ }
    Promise.all(['./', 'index.html'].map((u) => fetch(u, { cache: 'reload' }).catch(() => {})))
      .then(() => location.reload());
  }
}
async function handleSession(s) {
  if (s) {
    if (state.uid === s.user.id && state.session) { state.session = s; return; }
    await openUser(s.user.id);
    if (state.uid !== s.user.id || !state.outbox) return;
    state.session = s;
    $('#password').value = '';
    showApp(true);
    if (!state.loaded) state.status = '讀取中…';
    render();
    load();
  } else if (state.uid && (state.session || online())) {
    resetUser();
    try { localStorage.removeItem(LAST_USER); } catch {}
    $('#auth-msg').textContent = '';
  } else if (!(await openOffline()) && !state.session) showApp(false);
}
// Leave Supabase's auth callback before issuing any RPCs.
const started = api.init(s => { void handleSession(s); });

if (!started) {
  openOffline().then((ok) => {
    if (ok) return;
    state.status = '無法載入 Supabase 程式庫，請檢查網路後重新整理。';
    showApp(true); render();
  });
}
