// The single-page app: review queue, today's lesson, leech clinic, word bank, settings.
// All scheduling happens in the database; this file records events and renders what comes back. Events go
// through an outbox kept on the device, so reviewing works offline and syncs later (N2).
import { $, esc, marked, safeUrl, uuid } from './util.js';
import { taipeiToday, diffDays, relDay } from './date.js';
import { reconcileQueue, figures as countFigures, isKnown } from './queue.js';
import { FILTERS, bankRows, intakeText } from './bank.js?v=review';
import { Outbox, applyEvent } from './outbox.js';
import { buildMatcher, annotate } from './lemma.js';
import { lessonItems, shuffled, stemParts, score } from './comprehension.js';
import { canSpeak, speak, onVoices } from './speech.js';
import { store } from './store.js';
import * as api from './api.js';

import { setupCompanions, quizPortrait } from './companions.js';
import { cacheVisibleScene, followScene, rememberScene, setScene } from './scenery.js';
import { icon, fullDate, topics, weekday, newToday, upcoming, sortRows } from './edition.js';

if (!$('#v-reading')) {
  // A cached pre-redesign document can briefly load this newer script.
  const url = new URL(location.href);
  if (!url.searchParams.has('refresh')) {
    url.searchParams.set('refresh', 'edition');
    location.replace(url);
  }
  throw Error('Outdated app shell');
}
function readerFont() {
  try {
    const n = Number(localStorage.getItem('vocab:font'));
    if (Number.isInteger(n) && n>=16 && n<=30) return n;
  } catch {}
  return 22;
}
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
  lookup: null, group: null,
  translated: false, mode: 'marked', font: readerFont(), mask: false,
  // Sentence comprehension (R43): items of the lesson in view, the member's picks and the option order
  // of this attempt, both keyed by item index. Kept on this device only.
  items: [], picks: new Map(), orders: new Map(), ask: null, lastResult: null,
});
const state = initialState();
const companions = setupCompanions();
cacheVisibleScene();

const showCover = followScene(api.coverTopic, topic => {
  const cover = $('#login-scene');
  if (!cover) return;
  const editor = setScene(cover,topic);
  $('#place-label').textContent = `${topics[topic]}　·　${editor.place}`;
}, () => !$('#auth').hidden);

const quizzing = () => state.mode === 'quiz' && state.items.length > 0;
function updateReadingArt() {
  const quiz = quizzing() && !!$('#quiz-score');
  companions.reading(currentLesson()?.topic, quiz ? {quiz, result: state.lastResult, ...score(state.items, state.picks)} :
    {looking: !!state.peek});
}
function resetReading(mode = 'marked') {
  state.peek = null; state.translated = false; state.mode = mode;
  state.picks.clear(); state.orders.clear(); state.ask = null; state.lastResult = null;
}
document.addEventListener('companionchange', () => {
  companions.home(state.days[0]?.topic, state);
  if (!$('#v-reading').hidden) updateReadingArt();
});
let revision = 0;
let loadId = 0;
function resetUser() {
  revision++; loadId++;
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  document.body.classList.remove('focused');
  $('#sort').value = 'alpha';
  $('#dict-body').replaceChildren();
  Object.assign(state, initialState());
  matcherCache = { key: '', m: null };
  lastAnchor = null;
  $('#q').value = $('#password').value = $('#email').value = '';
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
  (document.querySelector('dialog[open]') || document.body).append(t);
  t.textContent = m; t.style.display = 'block';
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.style.display = 'none'; }, 2800);
}
const failed = (what) => toast(online() ? `${what}失敗，請稍後再試` : `目前離線，${what}需要連線`);

// ---------------------------------------------------------------- small pieces

const SPEAKER = icon('sound',20);

const spk = (text, name) => (canSpeak() && text
  ? `<button class="spk" data-say="${esc(text)}" aria-label="朗讀 ${esc(name || text)}" title="朗讀">${SPEAKER}</button>` : '');

const examples = (list, n) => (Array.isArray(list) ? list : []).slice(0, n)
  .filter(e => e && typeof e.en === 'string' && typeof e.zh === 'string')
  .map((e) => `<div class="ex"><p>${marked(e.en)}${spk(e.en, '例句')}</p><p class="t">${esc(e.zh)}</p></div>`).join('');

const hintPool = (w, c) => [...(Array.isArray(w.examples) ? w.examples : []),
  ...(c && c.clinic && Array.isArray(c.clinic.examples) ? c.clinic.examples : [])].filter((e) => e && e.en);

const headword = (w) => `<div class="hwrow"><p class="hw" lang="en" style="--letters:${Math.max(1,(w.word || w.slug || '').length)}">${label(w)}</p>${spk(w.word || w.slug)}</div>
  <span class="ipa">${esc(w.ipa)} <em>${esc(w.pos)}</em></span>`;

// ---------------------------------------------------------------- rendering

function renderSync() {
  const el = $('#sync');
  const n = state.outbox ? state.outbox.size : 0;
  let text = '';
  if (!state.uid) { el.hidden = true; el.textContent = ''; return; }
  el.classList.toggle('quiet', !!state.syncing && !state.offline && online());
  if (state.offline || !online()) {
    const at = state.savedAt ? new Date(state.savedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    text = `離線中${at ? `，顯示 ${at} 存在這台裝置的資料` : ''}。${n ? `${n} 筆紀錄會在連線後同步。` : '評分會先存在這台裝置，連線後同步。'}`;
  } else if (state.syncing) text = '同步中…';
  else if (n) text = `${n} 筆紀錄等待同步。`;
  el.textContent = text;
  el.hidden = !text;
}

function renderFigures() {
  const cards = [...state.cards.values()];
  const left = Math.max(0, (state.queue?.length || 0) - state.qi);
  const f = countFigures(cards, state.today, left);
  const learning = cards.filter(c => !c.suspended && !c.archived && !isKnown(c)).length;
  const counts = [['待複習', left, 'review'], ['學習中', learning, 'learning'], ['已掌握', f.known, 'known']];
  $('#figs').innerHTML = counts.map(([label, value, to]) =>
    `<button data-stat="${to}"><b>${state.loaded ? value : '–'}</b>${label}</button>`).join('');
  const week = upcoming(cards, state.today);
  const max = Math.max(1, ...week.map(d => d.count));
  $('#outlook').innerHTML = `<div class="panelbar"><h2>${icon('activity')}未來 7 天</h2>
    <span class="meta">已排定的複習</span></div>
    <div class="chart">${week.map(({day, count},i) =>
      `<div aria-label="${day} 到期 ${count} 個" title="${day} 到期 ${count} 個">
        <b>${count}</b><i style="height:${Math.round(68 * count / max)}px"></i><span>${i ? '週' + weekday(day) : '明天'}</span></div>`).join('')}</div>`;
}

function focusMode(on) {
  document.body.classList.toggle('focused', on);
  renderReview();
  $('#review').focus({ preventScroll:true });
  window.scrollTo(0,0);
}

const control = (action, symbol, title) =>
  `<button class="icon-btn" ${action} title="${title}" aria-label="${title}">${icon(symbol)}</button>`;

function renderReview() {
  const r = $('#review');
  companions.home(state.days[0]?.topic,state);
  const focused = document.body.classList.contains('focused');
  const { queue, qi } = state;
  const total = queue?.length || 0;
  const bar = `<div class="panelbar"><h2>${icon('cards',21)}單字複習</h2>
    <div class="tools">
    ${state.undo.length ? `<button class="ghost" id="undo" title="復原上一個動作 (Z)">${icon('undo',17)}復原</button>` : ''}
    ${control('data-dialog="shortcuts"','keys','快捷鍵與評分方式')}
    ${control('id="focus"',focused ? 'exit' : 'focus', focused ? '離開專注模式 (F)' : '專注模式 (F)')}
    </div></div>`;
  r.classList.remove('flipped');
  if (!state.loaded) {
    r.innerHTML = bar + `<div class="done"><p>${esc(state.status)}</p>${state.uid && state.status !== '讀取中…' ? '<button id="reload">重試</button>' : ''}</div>`;
    return;
  }
  if (!total || qi >= total) {
    const fresh = groupIds('today');
    const next = fresh[0];
    r.innerHTML = bar + `<div class="done"><div class="seal">${icon('checkring',44)}</div>
      <h2>${total ? '今天的複習完成了' : '目前沒有到期的字'}</h2>
      <p>${total ? `這一輪共複習 ${total} 個字。` : '今天開始學的新字，明天第一次複習。'}</p>
      <div class="done-actions">
        ${next ? `<button class="primary" data-lookup="${esc(next)}" data-group="today">看今天的 ${fresh.length} 個新字 ${icon('arrow')}</button>` : ''}
        ${state.days.length ? `<a class="${next ? 'more' : 'primary'}" href="#reading" data-latest>閱讀最新短文 ${icon('book')}</a>` : ''}</div></div>`;
    return;
  }
  const w = wordOf(queue[qi]), c = state.cards.get(queue[qi]);
  if (!w || !c) { r.innerHTML = bar + '<div class="done">尚未取得字卡。<button id="reload">重試</button></div>'; return; }
  const pv = c.preview || {};
  const pool = hintPool(w,c);
  const hinted = state.hint >= 0 && pool.length > 0;
  const example = hinted ? pool[state.hint % pool.length] : null;
  const hintBlock = !state.revealed && example ? `<div class="hint"><p lang="en">${marked(example.en)}</p>
    ${pool.length > 1 ? '<button class="link" id="hint-next">換一句例句</button>' : ''}
    <span class="note">看過提示，這次最高評為「模糊」。</span></div>` : '';
  const answer = state.revealed ? `<div class="answer"><div class="zh">${esc(w.zh)}</div>
    <p class="def" lang="en">${esc(w.en_def)}</p>${examples(w.examples, 2)}
    ${w.nuance ? `<p class="nu"><b>辨析</b>${esc(w.nuance)}</p>` : ''}
    ${hinted ? '<p class="note">已使用提示，最高評為「模糊」。</p>' : ''}</div>
    <div class="grade btns">${['不記得','模糊','記得'].slice(0, hinted ? 2 : 3).map((label,i) =>
      `<button class="${!i ? 'again' : i === 2 || hinted ? 'good' : ''}" data-g="${i+1}">
        <span>${label}<kbd>${i+1}</kbd></span><small>${pv[i+1] ? rel(pv[i+1])+'再考' : '同步後排程'}</small></button>`).join('')}</div>`
    : `<div class="recall btns">${!hinted && pool.length ? `<button id="hint" title="看過提示後，這次最高評為模糊">${icon('bulb')}例句提示<kbd>H</kbd></button>` : ''}
      <button class="primary" id="reveal">顯示釋義<kbd>Space</kbd></button></div>`;
  r.classList.toggle('flipped', state.revealed);
  r.innerHTML = bar + `<div class="progress">
    <div class="track" role="progressbar" aria-label="目前複習位置" aria-valuenow="${qi+1}" aria-valuemin="1" aria-valuemax="${total}"><i class="${qi ? '' : 'start'}" style="width:${(qi+1) / total * 100}%"></i></div>
    <span><b>${qi+1}</b> / ${total}</span></div>
    <div class="prompt">${headword(w)}${hintBlock}</div>${answer}
    <div class="reviewfoot"><span>${esc(c.introduced_on?.replaceAll('-','/'))} 加入</span>
      <span>${c.lapses ? '忘記過 '+ Number(c.lapses)+' 次' : '尚無忘記紀錄'}</span></div>`;
}

function reveal() {
  state.revealed = true; renderReview();
  const review = $('#review');
  if (review.getBoundingClientRect().bottom > window.innerHeight - 70) review.scrollIntoView({block:'start'});
}


function cardStatus(c) {
  if (!c) return '尚未學習 · 已在待學清單中，查看字卡不會開始複習。';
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

const quizzes = k => Array.isArray(k?.quiz) ? k.quiz.filter(q => q?.q && Array.isArray(q.options) && q.options.includes(q.answer)) : [];

function quizResult(q, pick) {
  if (pick == null) return '';
  const answer = String(q.answer), correct = pick === answer;
  const topic = $('#v-reading').hidden ? state.days[0]?.topic : currentLesson()?.topic;
  return `${quizPortrait(topic,correct)}<span><strong>${correct ? '答對了。' : `正確答案是 ${esc(answer)}。`}</strong>${esc(q.why)}</span>`;
}

function pickAnswer(button) {
  const {quiz:key,opt:pick} = button.dataset;
  if (state.quizPick.has(key)) return;
  const split = key.lastIndexOf(':');
  const q = quizzes(state.cards.get(key.slice(0,split))?.clinic)[Number(key.slice(split+1))];
  if (!q) return;
  state.quizPick.set(key,pick);
  // Keep the open details, current deck card and focus intact, including in
  // the dictionary dialog. Update every rendered copy of this one question.
  for (const el of document.querySelectorAll(`[data-question="${CSS.escape(key)}"]`)) {
    for (const opt of el.querySelectorAll('[data-quiz]')) {
      opt.className = opt.dataset.opt === String(q.answer) ? 'ok' : opt.dataset.opt === pick ? 'bad' : '';
      opt.setAttribute('aria-disabled','true');
    }
    $('.why',el).innerHTML = quizResult(q,pick);
  }
  $('.why',button.closest('.quiz')).scrollIntoView({block:'nearest'});
}

function clinicHtml(w, c) {
  const k = c.clinic;
  if (!k) return '';
  const ct = Array.isArray(k.contrast) ? k.contrast.filter(x => x && x.word) : [];
  const qz = quizzes(k);
  return `<div class="clin">
  ${k.diagnosis ? `<p class="nu"><b>可能卡住的原因</b>　${esc(k.diagnosis)}</p>` : ''}
  ${ct.length ? `<table class="stack"><thead><tr><th>容易混淆的字</th><th>中文</th><th>差別</th></tr></thead><tbody>${ct.map((x) => `<tr><td class="w" data-l="容易混淆的字">${esc(x.word)}</td><td data-l="中文">${esc(x.zh)}</td><td data-l="差別">${esc(x.diff)}</td></tr>`).join('')}</tbody></table>` : ''}
  ${k.roots ? `<p class="nu"><b>字源與構詞</b>　${esc(k.roots)}</p>` : ''}
  ${k.anchor ? `<p class="nu"><b>記憶點</b>　${esc(k.anchor)}</p>` : ''}
  ${examples(k.examples, 4)}
  ${qz.map((q, i) => {
    const key = w.id + ':' + i, pick = state.quizPick.get(key), ans = String(q.answer ?? '');
    const opts = q.options.map((o) => {
      const s = String(o);
      const cls = pick == null ? '' : s === ans ? 'ok' : s === pick ? 'bad' : '';
      return `<button data-quiz="${esc(key)}" data-opt="${esc(s)}" class="${cls}"${pick == null ? '' : ' aria-disabled="true"'}>${esc(s)}</button>`;
    }).join('');
    return `<div class="quiz" data-question="${esc(key)}"><p>${esc(q.q).replace(/_{3,}/, '<span class="blank"></span>')}</p><div class="opts">${opts}</div><p class="why" role="status">${quizResult(q,pick)}</p></div>`;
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

// The clinic deck scrolls sideways one card at a time; swipe, the arrow buttons or the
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

const waiting = id => id && !state.cards.has(id) && !!wordOf(id);

function passageHtml(segments) {
  const quiz = quizzing();
  return segments.map((s) => {
    const pending = s.target && waiting(s.id) && state.mode !== 'plain';
    const t = esc(s.text) + (pending ? '<span class="waiting" lang="zh-Hant">待學</span>' : '');
    if (quiz) {
      if (!s.target) return t;
      const i = s.id ? state.items.findIndex(it => it.wordId === s.id) : -1;
      if (i < 0) return `<mark>${t}</mark>`;
      const pick = state.picks.get(i), it = state.items[i];
      const result = pick == null ? '' : pick === it.answer ? ' ok' : ' bad';
      return `<mark class="q${result}"><button class="lw" data-item="${i}" aria-expanded="${state.ask === i}"
        aria-label="第 ${i+1} 題，${esc(s.text)}${pending ? '，尚未學習' : ''}${result ? (result === ' ok' ? '，答對' : '，答錯') : ''}">${t}</button></mark>`;
    }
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
    <button class="link" data-lookup="${esc(w.id)}" data-group="lesson">完整字卡 ${icon('arrow',16)}</button>
    ${control('data-peek-close','close','關閉釋義')}</div>`;
}

function wordList(ids, group) {
  return ids.map((id, i) => {
    const w = wordOf(id);
    if (!w) return '';
    const pending = waiting(id);
    return `<button class="wordline${pending || (w.word || w.slug).length>13 ? ' wide' : ''}" data-lookup="${esc(id)}" data-group="${group}">
      <span class="idx">${String(i+1).padStart(2,'0')}</span>
      <span class="term" lang="en">${label(w)}${pending ? '<span class="waiting" lang="zh-Hant">尚未學習</span>' : ''}</span>
      <span class="brief">${esc(String(w.zh || '').split(/[；;]/)[0])}</span>${icon('next',15)}</button>`;
  }).join('');
}

// A review day (R10): the scheduled task wrote no new words, only a passage around weak old words.
const reviewDay = day => !!day && !(day.new_words || []).length && !!(day.weak || []).length;

function currentLesson() {
  return state.days.find(x => x.date === state.selDay) || state.days[0];
}

function groupIds(group) {
  if (group === 'single') return [];
  if (group === 'today') return newToday(state.cards.values(), state.today, state.days.find(d => d.date === state.today));
  const day = currentLesson();
  return group === 'weak' ? day?.weak || [] : day?.new_words || [];
}

function renderLookup() {
  const w = wordOf(state.lookup);
  if (!w) { $('#dictionary').close(); $('#dict-body').replaceChildren(); return; }
  const ids = groupIds(state.group);
  const i = ids.indexOf(w.id);
  const multi = i >= 0 && ids.length > 1;
  const body = $('#dict-body');
  body.innerHTML = `<div class="dict-head"><span id="dict-title">${multi ? (state.group === 'today' ? '今日新字' : '短文單字') : '單字詳解'}${multi ? '　'+(i+1)+' / '+ids.length : ''}</span>
    ${multi ? `<div class="tools">${control('data-step="-1"','back','上一張') + control('data-step="1"','next','下一張')}</div>` : ''}</div>${wordCard(w)}`;
}

function lookup(id,group) {
  if (!wordOf(id)) return;
  state.lookup = id; state.group = group;
  renderLookup();
  const modal = $('#dictionary');
  if (!modal.open) modal.showModal();
  $('#dict-body').scrollTop = 0;
}
function stepCard(n) {
  const ids = groupIds(state.group), i = ids.indexOf(state.lookup);
  if (i < 0 || ids.length < 2) return;
  lookup(ids[(i+n+ids.length)%ids.length],state.group);
  $('#dictionary [data-step="'+n+'"]')?.focus({preventScroll:true});
}

let lastAnchor = null;
function showPeek(id, anchor) {
  state.peek = state.peek === id ? null : id;
  for (const b of document.querySelectorAll('[data-peek]')) b.setAttribute('aria-expanded', b.dataset.peek === state.peek);
  $('#peek').innerHTML = peekHtml();
  $('#passage-box').classList.toggle('looking', !!state.peek);
  updateReadingArt();
  if (!state.peek) return;
  lastAnchor = anchor;
  if (anchor.textContent.toLowerCase() !== (wordOf(id)?.word || '').toLowerCase()) {
    const form = document.createElement('p');
    form.className = 'meta form-in-passage';
    form.textContent = '文中用法　' + anchor.textContent;
    $('.peek').prepend(form);
  }
  const peek = $('.peek');
  if (getComputedStyle(peek).position === 'fixed') {
    const area = anchor.getBoundingClientRect(), top = peek.getBoundingClientRect().top;
    if (area.bottom > top - 28) window.scrollBy(0, Math.ceil(area.bottom - top + 60));
  } else $('.reading-side').scrollTop = 0;
}
function closePeek() {
  showPeek(null);
  if (lastAnchor?.isConnected) lastAnchor.focus({preventScroll:true});
  lastAnchor = null;
}

// A question belongs to a word, not to one occurrence: every mark of that word opens it.
// Picking an option never creates a review event.
function progressHtml() {
  return state.items.map((it, i) => {
    const pick = state.picks.get(i), cls = pick == null ? '' : pick === it.answer ? 'ok' : 'bad';
    return `<button data-item="${i}" class="${cls}" aria-pressed="${state.ask === i}"
      aria-label="第 ${i+1} 題${cls ? (cls === 'ok' ? '，答對' : '，答錯') : ''}">${i+1}</button>`;
  }).join('');
}
function nextOpen(i) {
  const n = state.items.length;
  for (let k = 1; k <= n; k++) if (!state.picks.has((i + k) % n)) return (i + k) % n;
  return null;
}
// Only the tested word stays emphasised when the sentence also marks other target words.
function questionSentence(it) {
  const w = wordOf(it.wordId);
  const segments = w ? annotate(it.sentence, buildMatcher([{ id: w.id, word: w.word || w.slug }])) : [];
  if (!segments.some(s => s.target && s.id === it.wordId)) return marked(it.sentence);
  return segments.map(s => s.target && s.id === it.wordId ? `<em>${esc(s.text)}</em>` : esc(s.text)).join('');
}
function questionHtml() {
  const i = state.ask, it = state.items[i];
  if (!it) return '';
  if (!state.orders.has(i)) state.orders.set(i, shuffled(it));
  const pick = state.picks.get(i), correct = pick === it.answer;
  const stem = stemParts(it.stem, pick == null ? null : it.answer).map(p => p.text != null ? esc(p.text) :
    p.fill != null ? `<b class="fill">${esc(p.fill)}</b>` : '<span class="blank" aria-label="空格"></span>').join('');
  const opts = state.orders.get(i).map((o, k) => {
    const cls = pick == null ? '' : o === it.answer ? 'ok' : o === pick ? 'bad' : '';
    return `<button data-pick="${k}" class="${cls}"${pick == null ? '' : ' aria-disabled="true"'}><kbd aria-hidden="true">${k+1}</kbd>${esc(o)}</button>`;
  }).join('');
  const next = pick == null ? null : nextOpen(i), w = wordOf(it.wordId);
  return `<div class="peek question" role="region" aria-label="第 ${i+1} 題">
    <p class="meta">句意　${i+1} / ${state.items.length}</p>
    ${waiting(it.wordId) && pick == null ? `<button class="link waiting-card" data-lookup="${esc(w.id)}" data-group="single">尚未學習 · 查看字卡 ${icon('arrow',16)}</button>` : ''}
    <p class="q-en" lang="en">${questionSentence(it)}</p>
    <p class="q-zh">${stem}</p>
    <div class="opts choice">${opts}</div>
    ${pick == null ? '' : `<p class="why" role="status"><span><strong>${correct ? '答對了。' : `意思是「${esc(it.answer)}」。`}</strong>${esc(it.why)}</span></p>
    <div class="q-foot">${w ? `<button class="link" data-lookup="${esc(w.id)}" data-group="single">${label(w)} 字卡 ${icon('arrow',16)}</button>` : '<span></span>'}
      ${next != null ? `<button class="primary" data-item="${next}">下一題 ${icon('next',16)}</button>` :
        `<button class="primary" id="restart">再練一次 ${icon('undo')}</button>`}</div>`}
    ${control('data-peek-close','close','關閉題目')}</div>`;
}
function paintQuiz(focus) {
  const segments = annotate(currentLesson().passage_en, passageMatcher(currentLesson()));
  $('.passage').innerHTML = passageHtml(segments);
  $('#peek').innerHTML = questionHtml();
  $('#progress-list').innerHTML = progressHtml();
  const {answered, total} = score(state.items, state.picks);
  $('#quiz-score').textContent = `${answered} / ${total}`;
  $('#passage-box').classList.toggle('looking', state.ask != null);
  updateReadingArt();
  if (focus) (focus === 'anchor' ? $(`.passage [data-item="${state.ask}"]`) : $(focus))?.focus({preventScroll:true});
}
function askItem(i, anchor) {
  i = Number(i);
  if (!state.items[i]) return;
  const fromPassage = !!anchor?.closest('.passage');
  state.ask = fromPassage && state.ask === i ? null : i;
  state.lastResult = null;
  paintQuiz();
  const mark = $(`.passage [data-item="${i}"]`);
  if (state.ask == null) { mark?.focus({preventScroll:true}); return; }
  const sheet = $('.peek');
  if (getComputedStyle(sheet).position === 'fixed') {
    // Keep the word's sentence in view above the sheet on narrow screens.
    const area = mark?.getBoundingClientRect(), top = sheet.getBoundingClientRect().top;
    if (area && (area.bottom > top - 28 || area.top < 0)) window.scrollBy(0, Math.ceil(area.bottom - top + 60));
  } else $('.reading-side').scrollTop = 0;
  (fromPassage ? mark : $('.peek [data-pick="0"]'))?.focus({preventScroll:true});
}
function pickOption(k) {
  const i = state.ask, it = state.items[i];
  if (!it || state.picks.has(i)) return;
  const choice = state.orders.get(i)?.[Number(k)];
  if (choice == null) return;
  state.picks.set(i, choice);
  state.lastResult = choice === it.answer ? 'ok' : 'bad';
  paintQuiz('.peek .q-foot .primary');
}
function closeQuestion() {
  const i = state.ask;
  state.ask = null; state.lastResult = null;
  paintQuiz();
  $(`.passage [data-item="${i}"]`)?.focus({preventScroll:true});
}

function renderDay() {
  const d = currentLesson(), recent = state.days[0];
  const ids = groupIds('today');
  $('#fresh-count').textContent = ids.length;
  $('#newwords').innerHTML = ids.length ? wordList(ids,'today') :
    `<div class="empty">${state.loaded ? state.plan?.skipped ? '今天已暫停新字。' : state.plan?.review_day ? '今天是複習日，沒有新字。' : '今天尚未排入新字。' : '讀取中…'}
    ${state.plan ? '<button class="link" data-dialog="plan">查看新字安排</button>' : ''}</div>`;
  const plan = state.plan;
  $('#intake').innerHTML = plan ? `<p>${esc(intakeText(plan))}</p>
    <p class="note">當日教材最多 5 個，另排自訂字最多 2 個、補學舊教材最多 1 個。跳過時會保留今天已操作過的字。</p>
    <div class="btns">${plan.skipped ? '<button class="primary" data-intake="resume">恢復今天的新字</button>' :
    `<button data-intake="skip">今天跳過新字</button><button class="primary" data-intake="more" ${plan.target >= 30 || plan.extra >= 30 ? 'disabled' : ''}>多學 3 個</button>`}</div>` :
    '<p class="note">連線並讀取今日計畫後即可調整。</p>';
  if (!d) {
    if (!$('#v-reading').hidden) companions.reading(null);
    $('#days').replaceChildren();
    $('#p-new').innerHTML = $('#passage-box').innerHTML = `<p class="empty">${state.loaded ? '目前沒有教材。' : esc(state.status)}</p>`;
    return;
  }
  const desc = day => `<p class="eyebrow">${reviewDay(day) ? '複習日 <span>·</span> ' : ''}${esc(topics[day.topic] || day.topic)} <span>·</span> ${esc(day.hook?.source || 'Daily Vocab')} <span>·</span> ${esc(day.date.slice(5).replace('-','/'))}</p>`;
  $('#p-new').innerHTML = `<a href="#reading" data-latest class="story">
    ${desc(recent)}<h3 lang="en">${esc(recent.hook?.title || '短文練習')}</h3>
    <p class="excerpt" lang="en">${marked(recent.passage_en)}</p>
    <span class="more">閱讀短文 ${icon('arrow',17)}</span></a>`;
  // Avoid building the full inflection matcher and article on every grade.
  if ($('#v-reading').hidden) return;
  const at = state.days.indexOf(d);
  $('#days').innerHTML = `${control('data-issue="1" '+(at === state.days.length-1 ? 'disabled' : ''),'back','前一期')}
    <label class="issue">${icon('calendar',18)}${esc(d.date.replaceAll('-',' / '))}${icon('down',16)}
      <select id="issues" aria-label="選取最近 30 期教材">${state.days.map(x=>`<option value="${esc(x.date)}" ${x === d ? 'selected' : ''}>${esc(x.date)} · ${esc(topics[x.topic] || x.topic)} · ${esc(x.hook?.title)}</option>`).join('')}</select>
    </label>${control('data-issue="-1" '+(!at ? 'disabled' : ''),'next','後一期')}`;
  const hk = d.hook || {}, u = safeUrl(hk.url);
  const words = d.new_words || [], weak = d.weak || [];
  const segments = annotate(d.passage_en, passageMatcher(d));
  state.items = lessonItems(d, wordOf, segments.filter(s => s.target));
  if (state.ask != null && !state.items[state.ask]) state.ask = null;
  if (state.mode === 'quiz' && !state.items.length) resetReading();
  const practice = quizzing();
  const total = state.items.length, {answered} = score(state.items, state.picks);
  const box = $('#passage-box');
  box.classList.toggle('looking',!!state.peek || state.mode === 'quiz' && state.ask != null);
  box.classList.toggle('plain',state.mode === 'plain');
  box.classList.toggle('practice',practice);
  box.style.setProperty('--reading-size', state.font + 'px');
  box.innerHTML = `<article class="panel reader">
    ${desc(d)}<h2 lang="en">${esc(hk.title || '短文練習')}</h2>
    ${!at && d.date !== state.today ? '<p class="note">尚未讀到今天的教材，目前顯示最近一期。</p>' : ''}
    <div class="rtools">
      <div class="modes" role="group" aria-label="閱讀模式">${[['marked','標記'],['plain','純文字'],['quiz','句意']].map(([mode, name]) =>
        `<button data-mode="${mode}" aria-pressed="${state.mode === mode}" ${mode === 'quiz' && !total ? 'disabled title="這一期還沒有句意題"' : ''}>${name}</button>`).join('')}</div>
      <div class="tools">${practice ? '' : spk(d.passage_en, '整篇短文') + `<button class="ghost" id="translate" aria-expanded="${state.translated}" aria-controls="translation">${icon('translate',17)}中譯</button>`}
        <button class="icon-btn" data-font="-2" aria-label="A− 縮小字級" ${state.font<=16?'disabled':''}>A−</button>
        <button class="icon-btn" data-font="2" aria-label="A+ 放大字級" ${state.font>=30?'disabled':''}>A+</button>
      </div>
    </div>
    ${practice ? `<div class="practice-note"><span>點標記的字，讀完整句，選出它在句中的意思。練習不計分。</span>
      <b role="status" aria-label="已作答"><span id="quiz-score">${answered} / ${total}</span></b></div>` : ''}
    <p class="passage" lang="en">${passageHtml(segments)}</p>
    <div id="translation" ${state.translated && !practice?'':'hidden'}><p>${esc(d.passage_zh)}</p>
      <button class="link" id="collapse-translation">收起中譯</button></div>
    <div class="reader-foot"><span>${state.mode === 'marked' ? '點選標記或虛線底線的字查看釋義。' : practice ? '作答後可從題目開啟字卡。' : '切換到「標記」即可看到可查詢的單字。'}</span>
    ${u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">原文來源 ${icon('external',15)}</a>` : ''}</div>
    </article>
    <aside class="reading-side">
      <div class="byline" hidden><div id="reading-art"></div></div>
      <div id="peek" aria-live="polite">${practice ? questionHtml() : peekHtml()}</div>
      ${practice ? `<section class="panel"><h2>句意練習</h2><p class="meta">點選題號或文中標記的字作答。</p>
        <div id="progress-list">${progressHtml()}</div></section>` : ''}
      <div class="panel fresh" ${practice ? 'hidden' : ''}>${reviewDay(d)
        ? `<h2>${icon('book')}本期複習字</h2><p class="meta">複習日沒有新字，短文用你掌握度較低的舊字寫成。</p>${wordList(weak,'weak')}`
        : `<h2>${icon('book')}本期單字</h2>${wordList(words,'lesson')}
      ${weak.length ? `<h3>延伸複習</h3>${wordList(weak,'weak')}` : ''}`}</div>
    </aside>`;
  updateReadingArt();
}

function selectIssue(date) {
  state.selDay = date;
  resetReading(state.mode === 'quiz' ? 'marked' : state.mode);
  renderDay();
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
  const pending = state.filter === 'pending';
  const queued = state.filter === 'queued';
  for (const o of $('#sort').options) o.disabled = queued && ['lapses','due'].includes(o.value);
  if (queued && $('#sort').selectedOptions[0].disabled) $('#sort').value = 'alpha';
  $('#sort').hidden = $('#mask').hidden = pending;
  $('#mask').innerHTML = icon(state.mask ? 'hide' : 'eye') + (state.mask ? '顯示釋義' : '隱藏釋義');
  $('#mask').setAttribute('aria-pressed',state.mask);
  $('#thead').innerHTML = pending ? '<tr><th>單字</th><th>備註</th><th colspan="2">狀態</th><th>操作</th></tr>' :
    '<tr><th>單字</th><th>中文</th><th>狀態</th><th>下次複習</th><th>忘記次數</th></tr>';
  const rows = sortRows(bankRows(state,state.filter,state.query), pending ? 'alpha' : $('#sort').value);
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
    return `<tr class="row" data-open="${esc(w.id)}" ><td class="w" data-l="單字"><button class="row-open" aria-expanded="${state.openId === w.id}">${icon('down',16)}${label(w)}</button></td><td data-l="中文">${state.mask && state.openId !== w.id ? '<span class="obscured">點選揭曉</span>' : esc(w.zh)}</td>${row}</tr>`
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
    $('#s-new').value = Math.min(5, s.daily_new_max ?? 5);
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
    return `<tr class="${few ? 'few' : ''}"><td>${pct(r.lo)}–${pct(r.hi)}</td><td class="n">${Number(r.n)}</td><td class="n">${pct(r.predicted)}</td>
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
  $('#aw-title').textContent = r ? '修改生字' : '加入生字';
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
    $('#add-dialog').close();
  } catch (e) {
    failed('儲存');
  } finally {
    state.busy = false;
  }
  renderBank();
}

const VIEWS = ['today', 'reading', 'words', 'settings'];

function route() {
  document.body.classList.remove('focused');
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  window.scrollTo(0,0);
  delete document.documentElement.dataset.edition;
  const v = VIEWS.find((x) => location.hash === '#' + x) || 'today';
  for (const x of VIEWS) {
    $('#v-' + x).hidden = v !== x;
    $('#nav-' + x).setAttribute('aria-current', v === x ? 'page' : 'false');
  }
  renderFigures(); renderReview();
  if (v === 'reading') renderDay();
  else { state.peek = null; lastAnchor = null; }
  if (v === 'settings') { renderSettings(); loadCalibration(); }
  if (v === 'words') {
    renderBank();
    $('#chips [aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
}

function render() {
  $('#today').textContent = fullDate(state.today);
  renderSync(); renderFigures(); renderReview(); renderClinic(); renderDay(); renderTabs();
  if ($('#dictionary').open) renderLookup();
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
    if (await send(ev, { qi: state.qi, hint: state.hint })) {
      state.qi++; state.revealed = false; state.hint = -1;
      companions.react(g,state);
    }
  } finally { state.busy = false; }
  render();
  const review = $('#review');
  if (review.getBoundingClientRect().top < (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0))
    review.scrollIntoView();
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
  companions.clear();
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
    $('#plan').close();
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
  if (!Number.isInteger(dailyNewMax) || dailyNewMax < 0 || dailyNewMax > 5) { toast('當日教材上限要在 0 到 5 之間'); return; }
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
  if (!data.days.some(d => d.date === state.selDay)) state.selDay = null;
  const nextDay = data.days.find(d => d.date === state.selDay) || data.days[0];
  if (currentLesson()?.passage_en !== nextDay?.passage_en) {
    resetReading();
  }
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
    rememberScene(state.days[0]?.topic);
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
  state.plan = null; resetReading();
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
  if (!on) {
    companions.clear();
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    document.body.classList.remove('focused');
  }
  $('#auth').hidden = on;
  $('#app').hidden = !on;
  for (const x of document.querySelectorAll('.appbit')) x.hidden = !on;
}

document.addEventListener('close', e => {
  if (e.target.contains($('#toast'))) document.body.append($('#toast'));
}, true);
document.querySelectorAll('[data-icon]').forEach(el => { el.outerHTML = icon(el.dataset.icon); });
// Turn pages on a deliberate horizontal swipe. Vertical scroll, zoom and selection stay native.
let swipe = null;
const pages = $('#dict-body');
pages.addEventListener('touchstart', e => {
  swipe = e.touches.length === 1 && !e.target.closest('button,a,summary') ? e.touches[0] : null;
}, {passive:true});
pages.addEventListener('touchcancel', () => { swipe = null; });
pages.addEventListener('touchend', e => {
  const start = swipe;
  swipe = null;
  if (!start || e.touches.length || !window.getSelection()?.isCollapsed) return;
  const end = e.changedTouches[0];
  const dx = end.clientX - start.clientX, dy = end.clientY - start.clientY;
  if (Math.abs(dx) > Math.max(66, 2 * Math.abs(dy))) stepCard(dx > 0 ? -1 : 1);
}, {passive:true});

$('#dictionary').addEventListener('close', () => {
  if ($('#dictionary').open) return;
  state.lookup = null;
  $('#dict-body').replaceChildren();
});
$('#add-dialog').addEventListener('close', () => {
  if (state.editingReq) fillAddForm(null);
});
$('#days').addEventListener('change', e => selectIssue(e.target.value));
$('#sort').addEventListener('change', () => { state.page = 0; renderBank(); });
document.addEventListener('click', e => {
  if (e.target.closest('.mast a[href^="#"]')?.hash === location.hash) {
    e.preventDefault();
    window.scrollTo(0,0);
    return;
  }
  if (e.target.matches('dialog')) {
    const rect = e.target.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) e.target.close();
  }
  const t = e.target.closest('button,tr.row,[data-latest]');
  const outside = !e.target.closest('.peek,dialog,.mini,[data-peek],[data-item],[data-ask],[data-action-pose]');
  if (!$('#v-reading').hidden && outside && state.peek) showPeek(null);
  if (!$('#v-reading').hidden && outside && state.mode === 'quiz' && state.ask != null && !e.target.closest('.modes,#restart')) closeQuestion();
  if (!t) return;
  const d = t.dataset;
  if ('latest' in d) { selectIssue(null); return; }
  if (t.id === 'meet-editors') companions.preview(state.days[0]?.topic);
  else if (d.ask) companions.preview(d.ask,true);
  else if ('close' in d) t.closest('dialog').close();
  else if (d.dialog) document.getElementById(d.dialog).showModal();
  else if (d.stat === 'review') { $('#review').focus({preventScroll:true}); $('#review').scrollIntoView({block:'nearest'}); }
  else if (d.stat) {
    state.page = 0; state.filter = d.stat; state.openId = null;
    state.query = $('#q').value = ''; location.hash = 'words';
  }
  else if (t.id === 'see') {
    const show = $('#password').type === 'password';
    $('#password').type = show ? 'text' : 'password';
    t.innerHTML = icon(show ? 'hide' : 'eye');
    t.setAttribute('aria-label', show ? '隱藏密碼' : '顯示密碼');
  }
  else if (t.id === 'add') { $('#add-dialog').showModal(); $('#aw-input').focus(); }
  else if (t.id === 'mask') {
    state.mask = !state.mask; state.openId = null; renderBank();
  }
  else if (t.id === 'clear-search') {
    $('#q').value = state.query = ''; state.filter = 'all'; state.page = 0; renderBank(); $('#q').focus();
  }
  else if (t.id === 'focus') focusMode(!document.body.classList.contains('focused'));
  else if (d.lookup) lookup(d.lookup, d.group);
  else if (d.step) stepCard(+d.step);
  else if (d.issue) {
    const next = state.days[state.days.indexOf(currentLesson()) + Number(d.issue)];
    if (next) { selectIssue(next.date); $('#days [data-issue="'+d.issue+'"]:not(:disabled)')?.focus(); }
  }
  else if (d.font) {
    state.font = Math.max(16,Math.min(30,state.font + Number(d.font)));
    try { localStorage.setItem('vocab:font',String(state.font)); } catch {}
    $('#passage-box').style.setProperty('--reading-size',state.font+'px');
    for (const btn of document.querySelectorAll('[data-font]')) btn.disabled = Number(btn.dataset.font)<0 ? state.font<=16 : state.font>=30;
  }
  else if (t.id === 'translate' || t.id === 'collapse-translation') {
    if (state.peek) showPeek(null);
    state.translated = !state.translated;
    $('#translate').setAttribute('aria-expanded',state.translated);
    $('#translation').hidden = !state.translated;
    if (state.translated) $('#translation').scrollIntoView({block:'start'});
    else { $('#translate').focus({preventScroll:true}); $('.rtools').scrollIntoView({block:'nearest'}); }
  }
  else if (d.mode || t.id === 'restart') {
    if (d.mode === state.mode) return;
    resetReading(d.mode || 'quiz');
    window.speechSynthesis?.cancel();
    renderDay();
    const mode = $('#passage-box .modes [aria-pressed=true]');
    mode.focus({preventScroll:true});
    if (t.id === 'restart') $('.rtools').scrollIntoView({block:'start'});
  }
  else if (d.item) askItem(d.item, t);
  else if (d.pick) pickOption(d.pick);
  else if (d.page) {
    state.page = Math.max(0, state.page + Number(d.page));
    state.openId = null; renderBank(); $('#bank-nav').scrollIntoView();
    $('#bank-nav button:not(:disabled)')?.focus({preventScroll:true});
  } else if (t.id === 'reveal') reveal();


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
  else if (d.reqEdit) { $('#add-dialog').showModal(); fillAddForm(state.requests.find((r) => r.id === d.reqEdit)); }
  else if (d.reqDel && confirm('確定刪除這筆生字申請？')) removeRequest(d.reqDel);
  else if (t.id === 'aw-cancel') fillAddForm(null);
  else if (d.relearn) manual('relearn', d.relearn, `${wordOf(d.relearn)?.word || ''} 明天會再出現`);
  else if (d.quiz) pickAnswer(t);
  else if (d.peek) showPeek(d.peek, t);
  else if ('peekClose' in d) state.mode === 'quiz' ? closeQuestion() : closePeek();
  else if (d.tab) selectTab(d.tab);
  else if (d.deck) { const deck = $('#deck'); if (deck) deckTo(deckFirst(deck) + Number(d.deck)); }
  else if (d.f) {
    state.page = 0; state.openId = null; state.filter = d.f;
    for (const b of document.querySelectorAll('#chips button')) b.setAttribute('aria-pressed', b === t);
    renderBank();
    $('#chips [aria-pressed=true]')?.focus();
  } else if (d.open || t.matches('.row-open')) toggleRow(t.closest('tr.row'));
});

function toggleRow(row) {
  const id = row.dataset.open;
  state.openId = state.openId === id ? null : id;
  renderBank();
  const current = $('#tb [data-open="' + CSS.escape(id) + '"]');
  current?.querySelector('button')?.focus({preventScroll:true});
  if (current && state.openId && (current.getBoundingClientRect().bottom > innerHeight - 180 || current.getBoundingClientRect().top < 0))
    current.scrollIntoView({block:'start'});
}

document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.repeat || e.target.matches('input,textarea,select') || (e.key === ' ' && e.target.closest('button,summary,a'))) return;
  if (e.metaKey || e.ctrlKey || e.altKey || $('#app').hidden) return;
  if (document.querySelector('dialog[open]')) {
    if ($('#dictionary').open && ['ArrowLeft','ArrowRight'].includes(e.key)) {
      e.preventDefault(); stepCard(e.key === 'ArrowLeft' ? -1 : 1);
    }
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    if (location.hash !== '#words') location.hash = 'words';
    requestAnimationFrame(() => { route(); $('#q').focus(); $('#q').select(); });
    return;
  }
  if (e.target.matches('[role=tab]') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
    e.preventDefault();
    const tabs = ['new', 'clinic'], i = tabs.indexOf(e.target.dataset.tab);
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    selectTab(tabs[j], true);
    return;
  }
  if (!$('#v-reading').hidden && state.mode === 'quiz' && state.ask != null) {
    if (e.key === 'Escape') { closeQuestion(); return; }
    if (['1', '2', '3'].includes(e.key) && !state.picks.has(state.ask)) { pickOption(+e.key - 1); return; }
  }
  if (e.key === 'Escape' && state.peek && !$('#v-reading').hidden) { closePeek(); return; }
  if ($('#v-today').hidden) return;
  if (e.key.toLowerCase() === 'f') { focusMode(!document.body.classList.contains('focused')); return; }
  if (e.key === 'Escape' && document.body.classList.contains('focused')) { focusMode(false); return; }
  if (e.key.toLowerCase() === 'z' && state.undo.length) { undo(); return; }
  const { queue, qi } = state;
  if (!queue || qi >= queue.length || $('#review').getBoundingClientRect().bottom < 0) return;
  const w = wordOf(queue[qi]);
  if (e.key === ' ' && !state.revealed) { e.preventDefault(); reveal(); }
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
  if (!api.ready()) { location.reload(); return; }
  const email = $('#email').value.trim(), password = $('#password').value;
  const msg = $('#auth-msg');
  if (!email || !password) { msg.textContent = '請輸入 email 與密碼。'; return; }
  msg.textContent = '登入中…';
  $('#signin').disabled = true;
  const { error } = await api.signIn(email, password).catch(() => ({error: Error('network')}));
  $('#signin').disabled = false;
  if (!error) msg.textContent = '';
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
    if ($('#password').type === 'text') $('#see').click();
    showApp(true);
    if (!state.loaded) state.status = '讀取中…';
    render();
    load();
  } else if (state.uid && (state.session || online())) {
    resetUser();
    try { localStorage.removeItem(LAST_USER); } catch {}
    $('#auth-msg').textContent = '';
  } else if (!(await openOffline()) && !state.session) showApp(false);
  if (!s) showCover();
}
// Leave Supabase's auth callback before issuing any RPCs.
const started = api.init(s => { void handleSession(s); });

if (!started) {
  openOffline().then((ok) => {
    if (ok) return;
    showApp(false);
    showCover();
    $('#auth-msg').textContent = '連線失敗，無法載入登入服務。';
    $('#signin').type = 'button';
    $('#signin').textContent = '重新連線';
    $('#signin').onclick = () => location.reload();
  });
}
