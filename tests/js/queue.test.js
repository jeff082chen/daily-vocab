import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDueToday, buildQueue, figures, isKnown } from '../../js/queue.js';

const today = '2026-12-09';
const card = (o) => ({ word_id: o.id, introduced_on: '2026-12-01', due: today, last_review: '2026-12-05',
  suspended: false, archived: false, known: false, manual_known: false, lapses: 0, retrievability: 0.9, ...o });

test('only cards introduced before today, due, active and not graded today are due', () => {
  assert.ok(isDueToday(card({ id: 'a' }), today));
  assert.ok(!isDueToday(card({ id: 'b', introduced_on: today, due: today }), today), 'new today waits for tomorrow');
  assert.ok(!isDueToday(card({ id: 'c', due: '2026-12-10' }), today));
  assert.ok(!isDueToday(card({ id: 'd', suspended: true }), today));
  assert.ok(!isDueToday(card({ id: 'e', archived: true }), today));
  assert.ok(!isDueToday(card({ id: 'f', last_review: today }), today), 'already graded today');
});

test('queue puts the most overdue first, then the least retrievable', () => {
  const q = buildQueue([
    card({ id: 'x', due: today, retrievability: 0.8 }),
    card({ id: 'y', due: '2026-12-01', retrievability: 0.95 }),
    card({ id: 'z', due: today, retrievability: 0.6 }),
    card({ id: 'n', due: '2026-12-20' }),
  ], today);
  assert.deepEqual(q, ['y', 'z', 'x']);
});

test('queue order is stable for ties', () => {
  const cs = [card({ id: 'b' }), card({ id: 'a' })];
  assert.deepEqual(buildQueue(cs, today), ['a', 'b']);
  assert.deepEqual(buildQueue(cs.reverse(), today), ['a', 'b']);
});

test('figures ignore archived cards and count leeches and known words', () => {
  const f = figures([
    card({ id: 'a' }),
    card({ id: 'b', known: true }),
    card({ id: 'c', manual_known: true }),
    card({ id: 'd', suspended: true }),
    card({ id: 'e', archived: true, known: true }),
    card({ id: 'f', due: '2026-12-01' }),
  ], today, 3);
  assert.deepEqual(f, { left: 3, learning: 3, known: 2, leeches: 1, overdue: 1 });
  assert.ok(isKnown(card({ id: 'g', manual_known: true })));
});

import { reconcileQueue } from '../../js/queue.js';
test('archive, remote review and undo reconcile the queue without leaking the answer', () => {
  const cards = new Map(['a','b','c'].map(id => [id, card({id})]));
  const s = {cards, today, queue:['a','b','c'], qi:1, hint:0, revealed:true};
  cards.get('a').last_review = today;
  cards.get('b').archived = true;
  reconcileQueue(s);
  assert.deepEqual(s.queue, ['a','c']);
  assert.equal(s.qi, 1);
  assert.equal(s.revealed, false);
  assert.equal(s.hint, -1);
  cards.get('c').last_review = today;
  cards.get('b').archived = false;
  reconcileQueue(s);
  assert.deepEqual(s.queue, ['a','b']);
  cards.get('a').last_review = null;
  reconcileQueue(s);
  assert.equal(s.qi, 0);
  assert.equal(new Set(s.queue).size, 2);
});
