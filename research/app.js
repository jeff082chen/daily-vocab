// Entry point of research.html and research-history.html. Independent of the vocabulary app: it shares the
// Supabase project, the sign-in session (same origin, same storage key) and the service worker, but never
// loads js/app.js, the outbox, IndexedDB copies or learning RPCs. The public cover only requests a topic code.
// Sign-out stays on the vocabulary settings page, which checks for unsynced events.
import { setupCover } from './cover.js';
import { SB_URL, SB_KEY } from '../js/config.js';
import { taipeiDate, requestedDate, dateGiven, pageRows } from './model.js';
import { node, renderMarkdown, renderIssue, dateCard, archiveCard } from './render.js';

const $ = (id) => document.getElementById(id);
const status = $('status'), reader = $('reader'), login = $('login'), retry = $('retry');
const isHistory = document.body.dataset.page === 'history';
const RECHECK_MS = 60000;

let sb = null, uid = null, ready = false, lastCheck = 0;
// Every load bumps `revision`; every new search bumps `itemRevision`. A response whose numbers are stale
// (signed out, another account, a newer search) is dropped instead of being drawn.
let revision = 0, itemRevision = 0, datesOffset = 0, itemsOffset = 0, lastGroup = null;
let activeFilter = { q: '', category: '' };

const rpc = async (name, args = {}) => {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw error;
  return data;
};

function setStatus(text) { status.textContent = text || ''; status.hidden = !text; }
const offlineText = '目前離線。研究摘要不會儲存在裝置上，連線後請重試。';

let setReading = () => {};

function clearReader() {
  setReading(false);
  revision++; itemRevision++; ready = false;
  reader.hidden = true; retry.hidden = true;
  if (!isHistory) document.title = 'AI 研究摘要 · 每日英文單字本';
  for (const id of ['report', 'report-header', 'dates', 'archive']) $(id)?.replaceChildren();
  datesOffset = itemsOffset = 0; lastGroup = null;
  if (isHistory) { $('more-dates').hidden = true; $('more-items').hidden = true; $('archive-status').textContent = ''; }
}

function showError() {
  clearReader();
  setStatus(navigator.onLine ? '無法讀取研究摘要。請確認連線與存取權限後重試。' : offlineText);
  retry.hidden = false;
}

function denied() {
  clearReader();
  setStatus('這個帳號沒有研究摘要的讀取權限。如需切換帳號，請回到單字本的設定頁登出。');
}

async function loadReport(token) {
  const wanted = requestedDate(location.search);
  const data = await rpc('research_report', { p_date: wanted });
  if (token !== revision) return;
  const head = $('report-header'), target = $('report');
  head.replaceChildren(); target.replaceChildren();
  if (!data) {
    head.append(node('h2', wanted ? '找不到 ' + wanted + ' 的摘要' : '尚無研究摘要'),
      node('p', wanted ? '這一天沒有已存檔的摘要，可到歷史紀錄查看其他日期。' : '每 5 天的排程完成並存檔後，摘要會顯示在這裡。', 'meta'));
    return;
  }
  const today = taipeiDate();
  head.append(node('h2', data.report_date + (data.report_date === today ? ' · 今日摘要' : ' · 研究摘要')),
    node('p', '涵蓋 ' + data.window_start + ' 至 ' + data.window_end, 'meta'));
  if (!wanted && dateGiven(location.search)) head.append(node('p', '網址中的日期格式不正確，以下為最近一期摘要。', 'note'));
  else if (!wanted && data.report_date !== today) head.append(node('p', '今天沒有新的摘要，以下為最近一期已存檔的摘要。', 'note'));
  target.classList.toggle('issue', !!data.content);
  if (data.content) renderIssue(target, data.content);
  else renderMarkdown(target, data.markdown);
  // The index is rebuilt from safe text, and removed together with the article on sign-out.
  let headings = [...target.querySelectorAll('h2')];
  if (headings.length < 2) headings = [...target.querySelectorAll('h3')];
  if (headings.length > 1) {
    const index = node('details');
    index.open = matchMedia('(min-width:881px)').matches;
    index.append(node('summary', '本期目錄'));
    headings.forEach((h,i) => {
      h.id = 'section-' + (i + 1);
      const link = node('a', h.textContent);
      link.href = '#' + h.id;
      index.append(link);
    });
    head.append(index);
  }
  document.title = data.report_date + ' AI 研究摘要 · 每日英文單字本';
}

async function moreDates(token) {
  const button = $('more-dates');
  button.disabled = true;
  try {
    const page = pageRows(await rpc('research_report_dates', { p_offset: datesOffset }));
    if (token !== revision) return;
    if (!datesOffset && !page.rows.length) $('dates').append(node('p', '尚無已存檔的摘要。', 'meta'));
    for (const r of page.rows) $('dates').append(dateCard(r));
    datesOffset += page.rows.length;
    button.hidden = !page.more;
  } finally { if (token === revision) button.disabled = false; }
}

async function moreItems(token, filterToken) {
  const button = $('more-items');
  button.disabled = true;
  try {
    const page = pageRows(await rpc('research_archive', { p_offset: itemsOffset, p_query: activeFilter.q, p_category: activeFilter.category }));
    if (token !== revision || filterToken !== itemRevision) return;
    $('archive-status').textContent = !itemsOffset && !page.rows.length
      ? (activeFilter.q || activeFilter.category ? '沒有符合條件的研究項目。' : '尚無研究項目。') : '';
    for (const r of page.rows) {
      if (r.covered !== lastGroup) { $('archive').append(node('h3', r.covered + ' 摘要', 'group-title')); lastGroup = r.covered; }
      $('archive').append(archiveCard(r));
    }
    itemsOffset += page.rows.length;
    button.hidden = !page.more;
  } finally { if (token === revision && filterToken === itemRevision) button.disabled = false; }
}

async function load() {
  clearReader();
  const token = revision;
  login.hidden = true;
  setStatus('讀取研究摘要中…');
  try {
    const allowed = await rpc('research_access');
    if (token !== revision) return;
    lastCheck = Date.now();
    if (!allowed) { denied(); return; }
    if (isHistory) {
      activeFilter = { q: $('query').value.trim(), category: $('category').value };
      await Promise.all([moreDates(token), moreItems(token, itemRevision)]);
    } else await loadReport(token);
    if (token !== revision) return;
    reader.hidden = false; ready = true; setStatus('');
    setReading(true);
    if (!isHistory && /^#section-\d+$/.test(location.hash)) $(location.hash.slice(1))?.scrollIntoView();
  } catch {
    if (token === revision) showError();
  }
}

// Shown when no one is signed in. Offline, supabase-js may report no session even though one is stored
// (expired access token); signing in is impossible then, so say so instead of asking for a password.
function signedOut() {
  uid = null; clearReader();
  if (navigator.onLine) { login.hidden = false; setStatus(''); }
  else { login.hidden = true; setStatus(offlineText); retry.hidden = false; }
}

function handleSession(session) {
  const next = session?.user?.id || null;
  if (!next) { signedOut(); return; }
  if (next === uid && ready) return;    // token refresh of the same account
  uid = next;
  load();
}

// Access can be revoked while a page stays open: recheck when the tab comes back, without throwing away
// what has been loaded (pages of history, search, scroll position) if access is still granted.
async function recheck() {
  if (!uid || !ready || Date.now() - lastCheck < RECHECK_MS || !navigator.onLine) return;
  const token = revision;
  try {
    const allowed = await rpc('research_access');
    if (token !== revision) return;
    lastCheck = Date.now();
    if (!allowed) denied();
  } catch { /* keep what is shown; the next action reports errors */ }
}

function wire() {
  login.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('login-msg');
    if (!navigator.onLine) { msg.textContent = '目前離線，無法登入。'; return; }
    msg.textContent = '登入中…';
    const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
    if (error) { msg.textContent = '登入失敗：請檢查 email 與密碼。'; return; }
    $('password').value = ''; msg.textContent = '';
  });
  retry.addEventListener('click', async () => {
    if (uid) { load(); return; }
    const { data } = await sb.auth.getSession().catch(() => ({ data: {} }));
    handleSession(data?.session);
  });
  if (isHistory) {
    $('filters').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!ready) return;
      const token = revision, ft = ++itemRevision;
      activeFilter = { q: $('query').value.trim(), category: $('category').value };
      itemsOffset = 0; lastGroup = null;
      $('archive').replaceChildren(); $('more-items').hidden = true;
      $('archive-status').textContent = '搜尋中…';
      try { await moreItems(token, ft); }
      catch { if (token === revision && ft === itemRevision) $('archive-status').textContent = navigator.onLine ? '搜尋失敗，請稍後再試。' : offlineText; }
    });
    $('category').addEventListener('change', () => $('filters').requestSubmit());
    $('more-items').addEventListener('click', async () => {
      const token = revision, ft = itemRevision;
      try { await moreItems(token, ft); }
      catch { if (token === revision && ft === itemRevision) $('archive-status').textContent = navigator.onLine ? '讀取失敗，請稍後再試。' : offlineText; }
    });
    $('more-dates').addEventListener('click', async () => {
      const token = revision;
      try { await moreDates(token); }
      catch { if (token === revision) $('archive-status').textContent = navigator.onLine ? '讀取失敗，請稍後再試。' : offlineText; }
    });
  }
  window.addEventListener('online', () => { if (uid && !ready) load(); else if (!uid) retry.click(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') recheck(); });
}

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

if (!window.supabase) {
  setStatus(navigator.onLine ? '無法載入登入元件，請重新整理。' : offlineText);
  retry.hidden = false;
  retry.addEventListener('click', () => location.reload());
} else {
  sb = window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  wire();
  // Calls into supabase-js from inside its own callback can deadlock, so handle the event on the next tick.
  sb.auth.onAuthStateChange((_event, session) => setTimeout(() => handleSession(session), 0));
}

// The cover is public and never gates authentication or report rendering.
setReading = setupCover(() => sb?.rpc('latest_lesson_topic'));
