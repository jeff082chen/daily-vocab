// Service worker: keeps the app shell available offline (N2). Data is not cached here; the page keeps its
// own copy of the member's data in IndexedDB. Supabase requests pass straight through.
const VERSION = 'vocab-2026-12-22-review-research';
const SHELL = [
  './', 'index.html', 'base.css', 'desk.css', 'desk.css?v=review', 'theme.js', 'js/edition.js', 'companions.css', 'js/companions.js', 'js/scenery.js',
  'assets/dawn.webp', 'assets/night.webp', 'manifest.webmanifest', 'icon.svg', 'favicon-32.png', 'apple-touch-icon.png',
  'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
  'js/api.js', 'js/app.js', 'js/app.js?v=review', 'js/bank.js', 'js/bank.js?v=review', 'js/comprehension.js', 'js/config.js', 'js/date.js', 'js/lemma.js', 'js/outbox.js',
  'js/queue.js', 'js/speech.js', 'js/store.js', 'js/util.js',
  // AI research pages (research/*): the pages and code only; research content always comes from the network.
  'research.html', 'research-history.html', 'research/app.js', 'research/model.js', 'research/render.js',
  'research/style.css', 'research/cover.js',
];
// Pinned versions never change, so they are served from the cache first.
const LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js';
const CACHE_FIRST = /^https:\/\/(cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)\//;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all([
    // cache: 'reload' skips the browser's HTTP cache (GitHub Pages sends max-age=600), so the shell stored here is
    // one consistent version rather than a mix of old and new files.
    c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))),
    c.add(new Request(LIB, { mode: 'cors' })).catch(() => {}),
  ])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('vocab-') && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// The page's own files: the network first so a new version shows up at once, the cache when the network
// fails or takes longer than three seconds. 'no-cache' revalidates with the server instead of taking the
// browser's HTTP cache, which could otherwise hand out an old index.html next to a new app.js after a deploy.
async function networkFirst(req) {
  const cache = await caches.open(VERSION);
  const net = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  net.catch(() => {});   // a late failure after the cache has answered is not an error
  const cached = () => cache.match(req, { ignoreSearch: true })
    .then((r) => r || (req.mode === 'navigate' ? cache.match('index.html') : undefined));
  const slow = new Promise((resolve) => setTimeout(resolve, 3000)).then(cached);
  try {
    const first = await Promise.race([net, slow]);
    if (first) return first;
    return await net;
  } catch {
    const r = await cached();
    if (r) return r;
    throw new Error('offline and not cached');
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') await cache.put(req, res.clone()).catch(() => {});
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin && url.href.startsWith(self.registration.scope)) {
    // Optional, per-topic artwork is cached on demand. Missing art must not invalidate installation.
    const editorAsset = url.href.startsWith(self.registration.scope + 'assets/editors/');
    e.respondWith(editorAsset ? cacheFirst(req) : networkFirst(req));
  }
  else if (CACHE_FIRST.test(req.url)) e.respondWith(cacheFirst(req));
});
