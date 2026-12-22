import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bankRows, intakeText } from '../../js/bank.js';

const W = (id, word, o = {}) => [id, { id, slug: word, word, zh: '中' + word, added: '2026-12-01', owner: null, ...o }];
const C = (id, o = {}) => [id, { word_id: id, lapses: 0, suspended: false, archived: false, known: false, manual_known: false, ...o }];
const data = {
  words: new Map([W('a', 'alpha'), W('b', 'beta'), W('c', 'gamma'), W('d', 'delta'), W('e', 'epsilon', { added: '2026-11-01' }),
    W('f', 'zeta'), W('g', 'zeta', { owner: 'me' })]),
  cards: new Map([C('a'), C('b', { lapses: 3 }), C('c', { known: true }), C('d', { suspended: true, lapses: 4 }),
    C('g', { archived: true })]),
  requests: [
    { id: 'r1', input: 'serendipity', status: 'pending', created_at: '2026-12-02' },
    { id: 'r2', input: 'asdf', status: 'needs_confirmation', created_at: '2026-12-03' },
    { id: 'r3', input: 'alpha', status: 'done', created_at: '2026-12-01' },
  ],
};
const ids = (rows) => rows.map((r) => r.card?.word_id ?? r.word?.id ?? r.request.id);

test('card filters', () => {
  assert.deepEqual(ids(bankRows(data, 'all', '')), ['a', 'b', 'd', 'e', 'c']);
  assert.deepEqual(ids(bankRows(data, 'learning', '')), ['a', 'b']);
  assert.deepEqual(ids(bankRows(data, 'weak', '')), ['b', 'd']);
  assert.deepEqual(ids(bankRows(data, 'known', '')), ['c']);
  assert.deepEqual(ids(bankRows(data, 'leech', '')), ['d']);
  assert.deepEqual(ids(bankRows(data, 'archived', '')), ['g']);
});

test('queued words have no card yet, oldest first, and hide a shared twin of a personal word', () => {
  assert.deepEqual(ids(bankRows(data, 'queued', '')), ['e']);
});

test('pending shows open requests, newest first', () => {
  assert.deepEqual(ids(bankRows(data, 'pending', '')), ['r2', 'r1']);
});

test('search matches English and Chinese, case-insensitively', () => {
  assert.deepEqual(ids(bankRows(data, 'all', 'ALP')), ['a']);
  assert.deepEqual(ids(bankRows(data, 'all', '中beta')), ['b']);
  assert.deepEqual(ids(bankRows(data, 'pending', 'seren')), ['r1']);
});

test('intake text explains the decision', () => {
  assert.match(intakeText({ cap: 5, auto: 5, limit: 30, due_left: 3, forecast: 4, extra: 0, skipped: false, started: 5 }),
    /今天開始學 5 個新字。複習量在門檻 30 以內/);
  assert.match(intakeText({ cap: 5, auto: 2, limit: 30, due_left: 50, forecast: 10, extra: 3, skipped: false, started: 5 }),
    /從 5 個減為 2 個，另外手動多學 3 個/);
  assert.equal(intakeText({ skipped: true }), '今天已暫停新字。');
});

test('search inflected headwords across learned and queued words, including phrases', () => {
  const sample = { words: new Map([W('a','misgiving'), W('b','rekindle'), W('c','factor into'),
    W('d','tack on'), W('e','rally')]), cards: new Map([C('a'), C('d',{archived:true})]) };
  for (const [q,id] of [['MISGIVINGS','a'],['rekindled','b'],['factored into','c'],['rallies','e']]) {
    assert.deepEqual(ids(bankRows(sample, 'all', q)), [id]);
  }
  assert.deepEqual(ids(bankRows(sample,'queued','factored-into')), ['c']);
  assert.deepEqual(ids(bankRows(sample,'all','tacked on')), []);
  assert.deepEqual(ids(bankRows(sample,'archived','tacked on')), ['d']);
  assert.deepEqual(ids(bankRows(sample,'learning','rekindled')), []);
  assert.deepEqual(ids(bankRows(sample,'all','ing')), ['a']);
  assert.equal(bankRows(sample,'all','rekindled')[0].type, 'word');
});

test('plan reports actual starts and a reduced lesson allowance separately', () => {
  const plan = {cap:5, auto:5, started:8, lesson:5, custom:2, backlog:1, limit:30};
  assert.match(intakeText(plan), /8 個新字。當日教材 5 個、自訂 2 個、補學 1 個/);
  assert.match(intakeText({...plan,auto:2,due_left:45,forecast:15}), /暫停自訂與補學/);
  assert.match(intakeText({...plan,cap:0,auto:0}), /關閉自動/);
  assert.match(intakeText({...plan,review_day:true,lesson:0,auto:0,due_left:45}), /今天是複習日.*自訂與補學也暫停/);
  assert.doesNotMatch(intakeText({...plan,review_day:true,lesson:0}), /暫停/);
});
