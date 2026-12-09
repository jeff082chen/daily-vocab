import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taipeiToday, addDays, diffDays, relDay } from '../../js/date.js';

test('the learning day changes at midnight Taipei, not UTC', () => {
  assert.equal(taipeiToday(new Date('2026-12-09T15:59:59Z')), '2026-12-09');
  assert.equal(taipeiToday(new Date('2026-12-09T16:00:00Z')), '2026-12-10');
});

test('day arithmetic crosses months, years and leap days', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(diffDays('2027-01-01', '2026-12-31'), 1);
  assert.equal(diffDays('2026-12-01', '2026-12-09'), -8);
});

test('relative day labels', () => {
  const today = '2026-12-09';
  assert.equal(relDay('2026-12-09', today), '今天');
  assert.equal(relDay('2026-12-10', today), '明天');
  assert.equal(relDay('2026-12-14', today), '5 天後');
  assert.equal(relDay('2026-12-07', today), '逾期 2 天');
  assert.equal(relDay(null, today), '—');
});
