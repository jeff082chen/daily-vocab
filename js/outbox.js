// Events recorded on this device that the server has not confirmed yet (N2). Events are append-only and
// carry a client-generated id, so sending one twice is harmless; the server replays each card's events in
// time order, so events from several devices interleave correctly.

// A failure the server will give again if the event is resent (bad data, a deleted word), as opposed to a
// network or sign-in problem that should be retried later.
export function isPermanent(err) {
  const code = err && typeof err.code === 'string' ? err.code : '';
  if (!/^[0-9A-Z]{5}$/.test(code)) return false;                 // no SQLSTATE: network, PostgREST, auth
  return /^(22|23|P0001)/.test(code); // data, constraints or explicit application errors
}

export class Outbox {
  // store: { get(key), set(key, value) } (async). key: one outbox per signed-in member.
  constructor(store, key) {
    this.store = store;
    this.key = key;
    this.items = [];
    this.inflight = null;
    this.running = null;
  }

  async load() { this.items = (await this.store.get(this.key)) || []; return this; }
  async change(fn) {
    if (this.store.update) {
      this.items = await this.store.update(this.key, (rows = []) => fn(rows));
    } else {
      const next = fn(this.items);
      await this.store.set(this.key, next);
      this.items = next;
    }
  }
  drop(id) { return this.change(rows => rows.filter(e => e.id !== id)); }
  get size() { return this.items.length; }
  has(id) { return this.items.some((e) => e.id === id); }

  async add(ev) { await this.change(rows => [...rows, ev]); }

  // Serialize an undo with any other tab currently sending the same id.
  exclusive(id, fn) {
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request(this.key + ':' + id, fn) : fn();
  }

  // Takes an event back before it is sent. Returns false if it is not queued or is being sent right now.
  async remove(id) {
    if (this.inflight === id || !this.has(id)) return false;
    return this.exclusive(id, async () => {
      let removed = false;
      await this.change(rows => {
        removed = rows.some(e => e.id === id);
        return rows.filter(e => e.id !== id);
      });
      return removed;
    });
  }

  // Sends queued events one at a time, oldest first. Stops at the first retryable failure.
  // send(ev) resolves with the server's answer or throws. Returns { sent, rejected, left }.
  flush(send, { onSent = () => {}, onRejected = () => {} } = {}) {
    if (this.running) return this.running;
    if (!this.size) return Promise.resolve({ sent: 0, rejected: 0, left: 0 });
    this.running = (async () => {
      let sent = 0, rejected = 0;
      try {
        while (this.items.length) {
          const ev = this.items[0];
          this.inflight = ev.id;
          try {
            const proceed = await this.exclusive(ev.id, async () => {
              // An older tab may still remember an item already removed by undo or another sync.
              const current = await this.store.get(this.key);
              if (Array.isArray(current) && !current.some(item => item.id === ev.id)) {
                this.items = this.items.filter(item => item.id !== ev.id);
                return true;
              }
              let res;
              try { res = await send(ev); }
              catch (err) {
                if (!isPermanent(err)) return false;
                await this.drop(ev.id);
                rejected++;
                onRejected(ev, err);
                return true;
              }
              // If local storage fails after the server accepted an id, retrying that id is safe.
              await this.drop(ev.id);
              sent++;
              onSent(ev, res);
              return true;
            });
            if (!proceed) break;
          } finally {
            this.inflight = null;
          }
        }
      } finally {
        this.running = null;
      }
      return { sent, rejected, left: this.items.length };
    })();
    return this.running;
  }
}

// The member's view of a card once a not-yet-confirmed event is applied, so the page behaves the same
// offline. day is the Taipei day of the event. The server's answer replaces this when it arrives.
export function applyEvent(card, ev, day) {
  if (!card) return card;
  const c = { ...card, pending: true };
  if (ev.kind === 'grade') {
    const g = ev.hinted && ev.grade === 3 ? 2 : ev.grade;
    // The preview holds the due date each grade gives when graded on the day it was computed.
    if (card.preview && card.preview[String(g)] && card.last_review !== day) c.due = card.preview[String(g)];
    c.last_review = day; c.last_grade = g; c.reps = (c.reps || 0) + 1;
    if (g === 1) c.lapses = (c.lapses || 0) + 1;
    c.manual_known = false;
  } else if (ev.kind === 'known') {
    c.manual_known = true; c.last_review = day;
  } else if (ev.kind === 'relearn') {
    c.manual_known = false; c.known = false;
  } else if (ev.kind === 'archive') {
    c.archived = true;
  } else if (ev.kind === 'unarchive') {
    c.archived = false;
  }
  return c;
}
