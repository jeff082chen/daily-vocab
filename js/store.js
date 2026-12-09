// A small key-value store on IndexedDB for the offline copy of the member's data and the outbox (N2).
// Falls back to memory when IndexedDB is unavailable (private mode in some browsers), so the page still works
// online.
const DB = 'daily-vocab', OS = 'kv';
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('no indexedDB')); return; }
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(OS);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

const mem = new Map();

function tx(mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(OS, mode);
    const r = fn(t.objectStore(OS));
    t.oncomplete = () => resolve(r && r.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const store = {
  get: (k) => tx('readonly', (s) => s.get(k)).catch(() => mem.get(k)),
  set: (k, v) => tx('readwrite', (s) => s.put(v, k)).catch(() => { mem.set(k, v); }),
  del: (k) => tx('readwrite', (s) => s.delete(k)).catch(() => { mem.delete(k); }),
};
