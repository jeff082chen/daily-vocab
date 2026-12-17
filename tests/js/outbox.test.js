import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Outbox, isPermanent, applyEvent } from '../../js/outbox.js';

const memStore = () => { const m = new Map(); return { m, get: async (k) => m.get(k), set: async (k, v) => { m.set(k, structuredClone(v)); } }; };
const ev = (id) => ({ id, word_id: 'w', kind: 'grade', grade: 3, at: '2026-12-09T01:00:00Z' });

test('classifies failures', () => {
  assert.equal(isPermanent({ code: 'P0001', message: 'event time is in the future' }), true);
  assert.equal(isPermanent({ code: '23503' }), true);
  assert.equal(isPermanent({ code: '', message: 'TypeError: Failed to fetch' }), false);
  assert.equal(isPermanent({ code: 'PGRST301' }), false);
  assert.equal(isPermanent({ code: '08006' }), false);
  assert.equal(isPermanent(new TypeError('Failed to fetch')), false);
});

test('persists, sends in order and survives a reload', async () => {
  const s = memStore();
  const a = await new Outbox(s, 'k').load();
  await a.add(ev('1')); await a.add(ev('2'));
  const b = await new Outbox(s, 'k').load();
  assert.equal(b.size, 2);
  const seen = [];
  const r = await b.flush(async (e) => { seen.push(e.id); return { ok: e.id }; });
  assert.deepEqual(seen, ['1', '2']);
  assert.deepEqual(r, { sent: 2, rejected: 0, left: 0 });
  assert.deepEqual(s.m.get('k'), []);
});

test('stops at a network failure and keeps the rest; drops a permanent failure', async () => {
  const s = memStore();
  const o = await new Outbox(s, 'k').load();
  for (const id of ['1', '2', '3']) await o.add(ev(id));
  let r = await o.flush(async (e) => { if (e.id === '2') throw { code: '', message: 'Failed to fetch' }; });
  assert.deepEqual(r, { sent: 1, rejected: 0, left: 2 });
  const rejected = [];
  r = await o.flush(async (e) => { if (e.id === '2') throw { code: 'P0001', message: 'bad' }; },
    { onRejected: (e) => rejected.push(e.id) });
  assert.deepEqual(r, { sent: 1, rejected: 1, left: 0 });
  assert.deepEqual(rejected, ['2']);
});

test('an event can be taken back unless it is being sent', async () => {
  const o = await new Outbox(memStore(), 'k').load();
  await o.add(ev('1')); await o.add(ev('2'));
  let release;
  const p = o.flush((e) => (e.id === '1' ? new Promise((res) => { release = res; }) : Promise.resolve()));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(await o.remove('1'), false);   // in flight
  assert.equal(await o.remove('2'), true);
  release();
  assert.deepEqual(await p, { sent: 1, rejected: 0, left: 0 });
  assert.equal(await o.remove('9'), false);
});

test('concurrent flushes share one run', async () => {
  const o = await new Outbox(memStore(), 'k').load();
  await o.add(ev('1'));
  let n = 0;
  const send = async () => { n++; };
  await Promise.all([o.flush(send), o.flush(send)]);
  assert.equal(n, 1);
});

test('applyEvent mirrors the server closely enough to work offline', () => {
  const card = { word_id: 'w', due: '2026-12-09', last_review: '2026-12-05', reps: 2, lapses: 0,
    preview: { 1: '2026-12-10', 2: '2026-12-12', 3: '2026-12-20' } };
  const g = applyEvent(card, { kind: 'grade', grade: 3, hinted: true }, '2026-12-09');
  assert.equal(g.due, '2026-12-12');          // hinted counts as hard
  assert.equal(g.last_review, '2026-12-09');
  assert.equal(g.pending, true);
  const f = applyEvent(card, { kind: 'grade', grade: 1 }, '2026-12-09');
  assert.equal(f.lapses, 1); assert.equal(f.due, '2026-12-10');
  assert.equal(applyEvent(card, { kind: 'archive' }, '2026-12-09').archived, true);
  assert.equal(card.archived, undefined);      // the original is not changed
});

test('stale tabs merge additions and acknowledgements, failed writes do not advance', async () => {
  const s = memStore();
  s.update = async (key, fn) => {
    const rows = fn(s.m.get(key));
    await s.set(key, rows);
    return rows;
  };
  const a = await new Outbox(s, 'k').load(), b = await new Outbox(s, 'k').load();
  await a.add(ev('a'));
  await b.add(ev('b'));
  await a.remove('a');
  assert.deepEqual(s.m.get('k').map(e => e.id), ['b']);
  assert.equal(await b.remove('a'), false);
  s.update = async () => { throw Error('quota'); };
  await assert.rejects(b.add(ev('c')));
  await assert.rejects(b.flush(async () => true));
  assert.equal(b.size, 1);
  assert.equal(isPermanent({code:'42501'}), false);
});

test('a stale tab must not resubmit an event after another tab undoes it', async () => {
  const s = memStore();
  const a = await new Outbox(s, 'k').load();
  await a.add(ev('1'));
  const b = await new Outbox(s, 'k').load();
  await a.remove('1');
  const sent = [];
  await b.flush(async e => sent.push(e.id));
  assert.deepEqual(sent, []);
  assert.equal(b.size, 0);
});
