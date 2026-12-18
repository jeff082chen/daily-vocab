// Shared visual metadata only. The persisted scene is an allowlisted topic code,
// never a user ID, article, report date, search or individual reading history.
export const editors = {
  markets: { name:'理央', place:'曼哈頓辦公室', signature:'展示走勢' },
  'tech-stocks': { name:'凜', place:'雲端工作室', signature:'戴上耳機' },
  taiwan: { name:'晴', place:'台北山徑', signature:'捕捉瞬間' },
  'ethics-psych-gender': { name:'小春', place:'學院圖書館', signature:'遞出一杯茶' },
  music: { name:'詩音', place:'音樂廳', signature:'引導合唱' },
  film: { name:'杏', place:'放映工作室', signature:'完稿展示' },
  'taiwan-opinion': { name:'文乃', place:'大稻埕咖啡館', signature:'咖啡與觀點' }
};

export const modes = {
  off:'保留主題場景與配色，隱藏角色和對話。',
  quiet:'靜靜陪你複習和閱讀。點一下角色，看看她的招牌動作。',
  light:'依學習階段顯示一句提示，不會跳出對話。',
  full:'點選角色或「問」按鈕，閱讀預先編寫的主題導讀與學習問答。'
};
export const modeKey = 'vocab:companion';
export const modeOf = value => typeof value === 'string' && Object.hasOwn(modes,value) ? value : 'quiet';
export const topicOf = topic => typeof topic === 'string' && Object.hasOwn(editors,topic) ? topic : null;

export function readPreference() {
  try { return modeOf(localStorage.getItem(modeKey)); } catch { return 'quiet'; }
}

const sceneKey = 'vocab:scene';
const library = 'ethics-psych-gender';
function savedScene() {
  try { return topicOf(localStorage.getItem(sceneKey)); } catch { return null; }
}

export function rememberScene(value) {
  const topic = topicOf(value);
  if (!topic) return;
  try { localStorage.setItem(sceneKey,topic); } catch {}
}

// The login and research covers use a single public scalar, independently of
// authentication, the user's reading selection, or the date of an AI report.
export function followScene(request, paint, active = () => true) {
  let revision = 0, checked = 0;
  async function refresh() {
    if (!active()) return;
    checked = Date.now();
    const token = ++revision;
    const cached = savedScene();
    const apply = value => {
      if (revision === token && active()) paint(value || cached || library);
    };
    if (cached || !navigator.onLine) apply(cached);
    if (!navigator.onLine) return;
    const timer = cached ? null : setTimeout(() => apply(null), 600);
    let topic;
    try {
      const response = await request();
      if (!response?.error) topic = topicOf(response?.data);
    } catch { /* Loading art must not interrupt sign-in or research. */ }
    clearTimeout(timer);
    if (token !== revision || !active()) return;
    if (topic) rememberScene(topic);
    apply(topic);
  }
  window.addEventListener('storage', e => {
    if (e.key === sceneKey && topicOf(e.newValue) && active()) {
      revision++;
      paint(e.newValue);
    }
  });
  window.addEventListener('online', refresh);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - checked >= 60000) refresh();
  });
  return refresh;
}

export function setScene(container, value) {
  const topic = topicOf(value) || library;
  container.dataset.issueArt = topic;
  container.style.setProperty('--scene',`url('assets/editors/${topic}-scene.webp')`);
  return editors[topic];
}

// Initial CSS requests can precede service worker activation. Warm just the
// visible artwork when the worker takes control, including on a direct visit.
export function cacheVisibleScene() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker?.addEventListener('controllerchange', () => {
    for (const panel of document.querySelectorAll('[data-issue-art]')) {
      const topic = topicOf(panel.dataset.issueArt);
      if (!topic || !panel.getClientRects().length) continue;
      const actor = panel.querySelector('.editor');
      const files = actor?.getClientRects().length ? ['-scene',''] : ['-scene'];
      for (const suffix of files)
        fetch(`assets/editors/${topic}${suffix}.webp`, {cache:'force-cache'}).catch(() => {});
    }
  });
}
