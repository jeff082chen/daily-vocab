import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allRows } from '../../js/api.js';

function query(rows, cap, change = () => {}) {
  return () => ({ order(key) {
    assert.equal(key, 'id');
    return { range(from, to) {
      const result = { count: rows.length, data: rows.slice(from, Math.min(to + 1, from + cap)) };
      change(result, from);
      return result;
    } };
  } });
}

test('reads through server caps, empty sets and exact boundaries', async () => {
  for (const n of [0, 500, 1000, 1801]) {
    const rows = Array.from({length:n}, (_, id) => ({id}));
    assert.deepEqual(await allRows(query(rows, 317), 'id'), rows);
  }
});
test('refuses incomplete, shifting or failed responses', async () => {
  for (const change of [r => r.count++, r => {r.data = []}, r => {r.data = [{id:1}]}, r => {r.error = Error()}])
    await assert.rejects(allRows(query([{id:1},{id:2}], 1, (r, i) => i && change(r)), 'id'));
});
