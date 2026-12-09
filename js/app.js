// The single-page app: review queue, today's lesson, leech clinic, word bank.
// All scheduling happens in the database; this file only records events and renders what comes back.
import { $, esc, marked, safeUrl, uuid } from './util.js';
import { taipeiToday, diffDays, relDay } from './date.js';
import { buildQueue, figures as countFigures, isKnown } from './queue.js';
import * as api from './api.js';

const state = {
  today: taipeiToday(),
  loaded: false,
  status: '連線中…',
  session: null,
  words: new Map(),      // word id -> word (shared catalogue + own words)
  cards: new Map(),      // word id -> the member's card
  days: [],
  queue: null,
  qi: 0,
  revealed: false,
  hint: -1,
  undo: [],              // { eventId, wordId, qi, hint }
  selDay: null,
  filter: 'all',
  query: '',
  openId: null,
  busy: false,
  quizPick: new Map(),
  lastLoad: 0,
};

const rel = (d) => relDay(d, state.today);
const wordOf = (id) => state.words.get(id);
const label = (w) => esc(w.word || w.slug);

function toast(m) {
  const t = $('#toast');
  t.textContent = m; t.style.display = 'block';
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.style.display = 'none'; }, 2600);
}

// ---------------------------------------------------------------- rendering

function renderFigures() {
  const left = state.queue ? Math.max(0, state.queue.length - state.qi) : 0;
  const f = countFigures([...state.cards.values()], state.today, left);
  $('#figs').innerHTML = `<div class="fig due"><b>${f.left}</b><span>今天待複習</span></div>
  <div class="fig"><b>${f.learning}</b><span>學習中</span></div>
  <div class="fig"><b>${f.known}</b><span>已掌握</span></div>
  <div class="fig"><b>${f.leeches}</b><span>頑固字待特訓</span></div>`;
}

const examples = (list, n) => (Array.isArray(list) ? list : []).slice(0, n)
  .map((e) => `<div class="ex"><p>${marked(e.en)}</p><p class="t">${esc(e.zh)}</p></div>`).join('');

const hintPool = (w, c) => [...(Array.isArray(w.examples) ? w.examples : []),
  ...(c && c.clinic && Array.isArray(c.clinic.examples) ? c.clinic.examples : [])].filter((e) => e && e.en);

function renderReview() {
  const r = $('#review');
  if (!state.loaded) { r.innerHTML = `<div class="done"><b>${esc(state.status)}</b></div>`; return; }
  const { queue, qi } = state;
  if (!queue || qi >= queue.length) {
    const n = queue ? queue.length : 0;
    r.innerHTML = `<div class="done"><b>${n ? '今天的複習完成了' : '今天沒有待複習的單字'}</b>
      <p class="meta">${n ? `共複習 ${n} 個字。` : '新單字會在隔天第一次出現在這裡。'}先讀下方今日新字與短文。</p>
      ${state.undo.length ? '<button class="link" id="undo">復原上一個動作</button>' : ''}</div>`;
    return;
  }
  const w = wordOf(queue[qi]), c = state.cards.get(queue[qi]);
  if (!w || !c) { state.qi++; renderReview(); return; }
  const pct = Math.round(qi / queue.length * 100);
  const pv = c.preview || {};
  const hinted = state.hint >= 0;
  const pool = hintPool(w, c);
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
      <button data-g="2" class="${hinted ? 'good' : ''}">模糊${hinted ? '（看例句後想起來）' : ''}<small>${rel(pv['2'])}再考</small></button>
      ${hinted ? '' : `<button class="good" data-g="3">記得<small>${rel(pv['3'])}再考</small></button>`}
    </div>`
    : `<p class="meta">${hinted ? '看了例句後想起來的話，這次最高算「模糊」。' : '先回想意思與用法，再翻開答案；不確定可以先看一句例句。'}</p>
    <div class="btns">${!hinted && pool.length ? '<button id="hint">給我一個例句</button>' : ''}<button class="main" id="reveal">顯示釋義</button></div>`;
  r.innerHTML = `<div class="prog"><span>複習 ${qi + 1} / ${queue.length}</span><span>${c.lapses ? `忘記過 ${c.lapses} 次・` : ''}加入於 ${esc(c.introduced_on)}</span></div>
  <div class="bar"><i style="width:${pct}%"></i></div>
  <div><p class="hw">${label(w)}</p><span class="ipa">${esc(w.ipa)} ${esc(w.pos)}</span></div>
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

function wordCard(w) {
  if (!w) return '';
  const c = state.cards.get(w.id);
  const col = Array.isArray(w.collocations) && w.collocations.length
    ? `<p class="col">常見搭配：${w.collocations.map(esc).join('；')}</p>` : '';
  const src = safeUrl(w.source && w.source.url);
  const actions = !c ? '' : isKnown(c) && c.manual_known
    ? `<button class="link" data-relearn="${esc(w.id)}">移回學習中</button>`
    : isKnown(c) ? '' : `<button data-known="${esc(w.id)}">這個字我本來就會</button>`;
  return `<article class="card${c && isKnown(c) ? ' known' : ''}">
  <div><p class="hw">${label(w)}</p><span class="ipa">${esc(w.ipa)} ${esc(w.pos)}</span></div>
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
  const ct = Array.isArray(k.contrast) ? k.contrast : [];
  const qz = Array.isArray(k.quiz) ? k.quiz : [];
  return `<div class="clin">
  ${k.diagnosis ? `<p class="nu"><b>可能卡住的原因</b>　${esc(k.diagnosis)}</p>` : ''}
  ${ct.length ? `<table class="stack"><thead><tr><th>容易混淆的字</th><th>中文</th><th>差別</th></tr></thead><tbody>${ct.map((x) => `<tr><td class="w">${esc(x.word)}</td><td>${esc(x.zh)}</td><td>${esc(x.diff)}</td></tr>`).join('')}</tbody></table>` : ''}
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
  const recent = cards.filter((c) => !c.suspended && c.clinic && c.clinic.date && diffDays(state.today, c.clinic.date) <= 6);
  const band = $('#clinic-band');
  band.hidden = !waiting.length && !recent.length;
  if (band.hidden) return;
  $('#clinic').innerHTML = `<h2>頑固字特訓</h2>
  ${waiting.length ? `<p class="note" style="margin:0 0 14px">等待特訓：${waiting.map((c) => label(wordOf(c.word_id) || {})).join('、')}。這些字已暫停複習，排程會為它們製作專門教材，之後重新開始複習。</p>` : ''}
  ${recent.length ? `<div class="grid one">${recent.map((c) => {
    const w = wordOf(c.word_id);
    return w ? `<article class="card"><div><p class="hw">${label(w)}</p><span class="ipa">${esc(w.ipa)} ${esc(w.pos)}</span></div><div class="zh">${esc(w.zh)}</div>${clinicHtml(w, c)}<p class="meta">特訓日期 ${esc(c.clinic.date)}，下次複習：${rel(c.due)}</p></article>` : '';
  }).join('')}</div>` : ''}`;
}

function renderDay() {
  const d = state.days.find((x) => x.date === state.selDay) || state.days[0];
  $('#days').innerHTML = state.days.map((x) => `<button data-day="${esc(x.date)}" aria-pressed="${x === d}">${x.date === state.today ? '今天' : esc(x.date.slice(5).replace('-', '/'))}</button>`).join('');
  if (!d) {
    $('#day-title').textContent = '今日新字';
    $('#newwords').innerHTML = `<p class="empty">${state.loaded ? '還沒有任何課程。排程每天早上 6:51 會在這裡加入 5 個新字。' : esc(state.status)}</p>`;
    $('#passage-box').innerHTML = '';
    return;
  }
  $('#day-title').textContent = d.date === state.today ? '今日新字' : `${d.date} 的新字`;
  $('#newwords').innerHTML = (d.new_words || []).map((id) => wordCard(wordOf(id))).join('');
  const hk = d.hook || {}, u = safeUrl(hk.url);
  const weak = (d.weak || []).map((id) => wordOf(id)).filter(Boolean);
  $('#passage-box').innerHTML = d.passage_en ? `<h2>短文：把今天的字放回新聞裡</h2>
  ${hk.title ? `<p class="hook">新聞背景：${u ? `<a href="${esc(u)}">${esc(hk.title)}</a>` : esc(hk.title)}${hk.source ? `（${esc(hk.source)}）` : ''}</p>` : ''}
  <p class="passage">${marked(d.passage_en, 'mark')}</p>
  ${d.passage_zh ? `<details><summary>顯示中文翻譯</summary><p>${esc(d.passage_zh)}</p></details>` : ''}
  ${weak.length ? `<p class="note">短文中也重複使用了較常忘記的舊字：${weak.map(label).join('、')}</p>` : ''}` : '';
}

function pill(c) {
  if (c.archived) return '<span class="pill">已封存</span>';
  if (c.suspended) return '<span class="pill f">頑固字</span>';
  if (isKnown(c)) return '<span class="pill k">已掌握</span>';
  if ((c.lapses || 0) >= 2) return '<span class="pill f">常忘記</span>';
  return '<span class="pill">學習中</span>';
}

function renderBank() {
  const q = state.query.trim().toLowerCase();
  const rows = [...state.cards.values()].map((c) => ({ c, w: wordOf(c.word_id) })).filter((x) => x.w)
    .filter(({ c }) => state.filter === 'all' || (state.filter === 'known' ? isKnown(c)
      : state.filter === 'weak' ? (c.lapses || 0) >= 2 : !isKnown(c)))
    .filter(({ w }) => !q || (w.word || '').toLowerCase().includes(q) || (w.zh || '').includes(q))
    .sort((a, b) => (a.w.word || a.w.slug).localeCompare(b.w.word || b.w.slug));
  $('#tb-empty').hidden = rows.length > 0;
  $('#tb').innerHTML = rows.map(({ c, w }) => `<tr class="row" data-open="${esc(w.id)}" tabindex="0"><td class="w">${label(w)}</td><td>${esc(w.zh)}</td><td>${pill(c)}</td><td class="d">${c.suspended || c.archived ? '—' : rel(c.due)}</td><td class="n">${+c.lapses || 0}</td></tr>`
    + (state.openId === w.id ? `<tr class="det"><td colspan="5">${wordCard(w)}</td></tr>` : '')).join('');
}

function route() {
  const v = location.hash === '#words' ? 'words' : 'today';
  $('#v-today').hidden = v !== 'today';
  $('#v-words').hidden = v !== 'words';
  $('#nav-today').setAttribute('aria-current', v === 'today' ? 'page' : 'false');
  $('#nav-words').setAttribute('aria-current', v === 'words' ? 'page' : 'false');
}

function render() {
  $('#today').textContent = state.today.replace(/-/g, ' / ') + '　台北時間';
  renderFigures(); renderReview(); renderClinic(); renderDay(); renderBank();
}

// ---------------------------------------------------------------- actions

async function send(ev, undoEntry, msg) {
  if (state.busy) return null;
  state.busy = true;
  try {
    const before = state.cards.get(ev.word_id);
    const card = await api.recordEvent(ev);
    state.cards.set(card.word_id, card);
    state.undo.push(undoEntry);
    if (card.suspended && !(before && before.suspended)) {
      toast(`${wordOf(card.word_id)?.word || ''} 已多次忘記，移到頑固字，排程會製作專門教材`);
    } else if (msg) toast(msg);
    return card;
  } catch (e) {
    toast('儲存失敗，請稍後再試。');
    return null;
  } finally {
    state.busy = false;
  }
}

async function grade(g) {
  const id = state.queue && state.queue[state.qi];
  if (!id) return;
  const hinted = state.hint >= 0;
  if (hinted && g === 3) g = 2;
  const ev = { id: uuid(), word_id: id, kind: 'grade', grade: g, hinted, at: new Date().toISOString() };
  if (await send(ev, { eventId: ev.id, wordId: id, qi: state.qi, hint: state.hint })) {
    state.qi++; state.revealed = false; state.hint = -1;
  }
  render();
}

async function manual(kind, wordId, msg) {
  const ev = { id: uuid(), word_id: wordId, kind, at: new Date().toISOString() };
  await send(ev, { eventId: ev.id, wordId, qi: null }, msg);
  render();
}

async function undo() {
  if (state.busy || !state.undo.length) return;
  const u = state.undo.pop();
  state.busy = true;
  try {
    const card = await api.undoEvent(u.eventId);
    if (card) state.cards.set(card.word_id, card);
    if (u.qi != null) { state.qi = u.qi; state.revealed = true; state.hint = u.hint ?? -1; }
    toast('已復原');
  } catch (e) {
    state.undo.push(u); toast('復原失敗');
  } finally {
    state.busy = false;
  }
  render();
}

// ---------------------------------------------------------------- data

async function load() {
  if (!state.session) return;
  try {
    const data = await api.loadAll();
    state.words = new Map(data.words.map((w) => [w.id, w]));
    state.cards = new Map(data.cards.map((c) => [c.word_id, c]));
    state.days = data.days;
    state.loaded = true;
    state.lastLoad = Date.now();
    if (!state.queue || (state.qi === 0 && !state.undo.length)) {
      state.queue = buildQueue([...state.cards.values()], state.today);
      state.qi = 0; state.revealed = false; state.hint = -1;
    }
  } catch (e) {
    state.status = '讀取單字庫失敗：' + (e && e.message ? e.message : '');
    state.loaded = false;
  }
  render();
}

// The learning day changes at midnight Taipei: start a fresh queue and pull the new day's words.
function checkDay() {
  const now = taipeiToday();
  if (now === state.today) return false;
  state.today = now;
  state.queue = null; state.qi = 0; state.undo = []; state.selDay = null;
  load();
  return true;
}

// ---------------------------------------------------------------- wiring

function showApp(on) {
  $('#auth').hidden = on;
  $('#app').hidden = !on;
  $('#signout').hidden = !on;
  for (const x of document.querySelectorAll('.appbit')) x.hidden = !on;
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('button,tr.row');
  if (!t) return;
  const d = t.dataset;
  if (t.id === 'reveal') { state.revealed = true; renderReview(); }
  else if (t.id === 'hint') { state.hint = 0; renderReview(); }
  else if (t.id === 'hint-next') { state.hint++; renderReview(); }
  else if (d.g) grade(+d.g);
  else if (t.id === 'undo') undo();
  else if (d.known) manual('known', d.known, `已將 ${wordOf(d.known)?.word || ''} 標為掌握`);
  else if (d.relearn) manual('relearn', d.relearn, `${wordOf(d.relearn)?.word || ''} 明天會再出現`);
  else if (d.quiz) { if (!state.quizPick.has(d.quiz)) { state.quizPick.set(d.quiz, d.opt); renderClinic(); renderDay(); renderBank(); } }
  else if (d.day) { state.selDay = d.day; renderDay(); }
  else if (d.f) {
    state.filter = d.f;
    for (const b of document.querySelectorAll('#chips button')) b.setAttribute('aria-pressed', b === t);
    renderBank();
  } else if (d.open) { state.openId = state.openId === d.open ? null : d.open; renderBank(); }
});

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input')) return;
  if (e.key === 'Enter' && e.target.matches('tr.row')) {
    state.openId = state.openId === e.target.dataset.open ? null : e.target.dataset.open; renderBank(); return;
  }
  const { queue, qi } = state;
  if (location.hash === '#words' || !queue || qi >= queue.length) return;
  if (e.key === ' ' && !state.revealed) { e.preventDefault(); state.revealed = true; renderReview(); }
  else if (!state.revealed && (e.key === 'h' || e.key === 'H')) {
    const w = wordOf(queue[qi]);
    if (w && hintPool(w, state.cards.get(queue[qi])).length) { state.hint = state.hint < 0 ? 0 : state.hint + 1; renderReview(); }
  } else if (state.revealed && ['1', '2', '3'].includes(e.key)) grade(+e.key);
});

$('#q').addEventListener('input', (e) => { state.query = e.target.value; renderBank(); });
window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.session) return;
  if (!checkDay() && Date.now() - state.lastLoad > 60000 && !state.busy) load();
});
setInterval(() => { if (state.session) checkDay(); }, 60000);

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#email').value.trim(), password = $('#password').value;
  const msg = $('#auth-msg');
  if (!email || !password) { msg.textContent = '請輸入 email 與密碼。'; return; }
  msg.textContent = '登入中…';
  const { error } = await api.signIn(email, password);
  if (error) msg.textContent = error.message === 'Email not confirmed' ? '這個 email 還沒確認，請先點確認信的連結。' : '登入失敗：email 或密碼錯誤。';
});
$('#signout').addEventListener('click', () => api.signOut());

route(); render();
if (!api.init((s) => {
  const had = !!state.session;
  state.session = s;
  if (s && !had) { showApp(true); state.status = '讀取中…'; state.loaded = false; render(); setTimeout(load, 0); }
  if (!s) {
    showApp(false);
    Object.assign(state, { words: new Map(), cards: new Map(), days: [], queue: null, undo: [], loaded: false });
    $('#auth-msg').textContent = '';
  }
})) {
  state.status = '無法載入 Supabase 程式庫，請檢查網路後重新整理。';
  showApp(true); render();
}

