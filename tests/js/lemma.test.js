import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordForms, buildMatcher, annotate } from '../../js/lemma.js';

test('common inflections', () => {
  const has = (w, f) => assert.ok(wordForms(w).has(f), `${w} -> ${f}`);
  has('conflate', 'conflated'); has('conflate', 'conflating'); has('conflate', 'conflates');
  has('embroil', 'embroiled'); has('breach', 'breaches');
  has('rally', 'rallied'); has('rally', 'rallies');
  has('regret', 'regretted'); has('stop', 'stopping');
  has('panic', 'panicked'); has('belie', 'belying');
});

test('matches learned words and phrases with word boundaries', () => {
  const m = buildMatcher([{ id: 1, word: 'breach' }, { id: 2, word: 'rock the boat' }, { id: 3, word: 'take-stock' }]);
  const text = 'Breaches were rare; nobody rocked the boat. Investors took stock. Abreach is not a word.';
  const hits = m.find(text).map((h) => [text.slice(h.start, h.end), h.id]);
  assert.deepEqual(hits, [['Breaches', 1], ['rocked the boat', 2]]);   // "took" is irregular: not matched
  assert.equal(m.idOf('take stock'), 3);
});

test('annotate keeps targets and finds other learned words', () => {
  const m = buildMatcher([{ id: 'a', word: 'conflate' }, { id: 'b', word: 'willful' }]);
  const segs = annotate('They **conflated** two ideas with willful blindness.', m);
  assert.deepEqual(segs, [
    { text: 'They ', target: false, id: null },
    { text: 'conflated', target: true, id: 'a' },
    { text: ' two ideas with ', target: false, id: null },
    { text: 'willful', target: false, id: 'b' },
    { text: ' blindness.', target: false, id: null },
  ]);
  assert.equal(segs.map((s) => s.text).join(''), 'They conflated two ideas with willful blindness.');
});

test('no learned words: plain text and unmatched targets', () => {
  const segs = annotate('A **new** word.', buildMatcher([]));
  assert.deepEqual(segs.map((s) => [s.text, s.target, s.id]), [['A ', false, null], ['new', true, null], [' word.', false, null]]);
});
