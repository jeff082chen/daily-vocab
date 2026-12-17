// A small key-value store on IndexedDB for the offline copy of the member's data and the outbox (N2).
// Only snapshots may fall back to memory. Learning events require a committed transaction.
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
  update,
  get: (k) => tx('readonly', (s) => s.get(k)).catch(() => mem.get(k)),
  set: (k, v) => tx('readwrite', (s) => s.put(v, k)).catch(() => { mem.set(k, v); }),
  del: (k) => tx('readwrite', (s) => s.delete(k)).catch(() => { mem.delete(k); }),
};

// No memory fallback for event writes. A failed transaction must leave the card available to retry.
// Reading and changing the same key in one transaction serializes edits made by different tabs.
async function update(key, transform) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(OS, 'readwrite');
    const s = t.objectStore(OS), read = s.get(key);
    let value;
    read.onsuccess = () => {
      try {
        value = transform(read.result);
        if (value !== undefined) s.put(value, key);
      } catch (e) { t.abort(); reject(e); }
    };
    t.oncomplete = () => resolve(value);
    t.onabort = () => reject(t.error);
  });
}
