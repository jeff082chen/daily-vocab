// Events recorded on this device that the server has not confirmed yet (N2). Events are append-only and
// carry a client-generated id, so sending one twice is harmless; the server replays each card's events in
// time order, so events from several devices interleave correctly.

// A failure the server will give again if the event is resent (bad data, a deleted word), as opposed to a
// network or sign-in problem that should be retried later.
export function isPermanent(err) {
  const code = err && typeof err.code === 'string' ? err.code : '';
  if (!/^[0-9A-Z]{5}$/.test(code)) return false;                 // no SQLSTATE: network, PostgREST, auth
  return !/^(08|40|53|57)/.test(code);                            // connection, rollback, resources, shutdown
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
  save() { return this.store.set(this.key, this.items); }
  get size() { return this.items.length; }
  has(id) { return this.items.some((e) => e.id === id); }

  async add(ev) { this.items.push(ev); await this.save(); }

  // Takes an event back before it is sent. Returns false if it is not queued or is being sent right now.
  async remove(id) {
    if (this.inflight === id || !this.has(id)) return false;
    this.items = this.items.filter((e) => e.id !== id);
    await this.save();
    return true;
  }

  // Sends queued events one at a time, oldest first. Stops at the first retryable failure.
  // send(ev) resolves with the server's answer or throws. Returns { sent, rejected, left }.
  flush(send, { onSent = () => {}, onRejected = () => {} } = {}) {
    if (this.running) return this.running;
    this.running = (async () => {
      let sent = 0, rejected = 0;
      try {
        while (this.items.length) {
          const ev = this.items[0];
          this.inflight = ev.id;
          try {
            const res = await send(ev);
            this.items = this.items.filter((e) => e.id !== ev.id);
            await this.save();
            sent++;
            onSent(ev, res);
          } catch (err) {
            if (!isPermanent(err)) break;
            this.items = this.items.filter((e) => e.id !== ev.id);
            await this.save();
            rejected++;
            onRejected(ev, err);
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
