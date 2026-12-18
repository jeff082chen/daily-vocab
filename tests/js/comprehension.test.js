import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lessonItems, shuffled, stemParts, score } from '../../js/comprehension.js';

const words = new Map([['w1', {id:'w1', slug:'guise'}], ['w2', {id:'w2', slug:'poignant'}],
  ['w3', {id:'w3', slug:'perilous'}], ['own', {id:'own', slug:'guise'}]]);
const wordOf = id => words.get(id);
const item = (slug, extra = {}) => ({slug, sentence:'a **' + slug + '** b', stem:'這是＿＿的。', answer:'對',
  distractors:['錯一','錯二'], why:'說明', ...extra});

test('items link to lesson words, follow the passage order and drop malformed or foreign entries', () => {
  const day = {new_words:['w1','w2'], weak:['w3'], comprehension:[
    item('guise'), item('poignant'), item('perilous'), item('guise'), item('unknown'),
    item('poignant', {answer:''}), null, 'x']};
  const targets = [{id:'w3'}, {id:null}, {id:'w2'}, {id:'w3'}];
  const items = lessonItems(day, wordOf, targets);
  assert.deepEqual(items.map(i => i.wordId), ['w3', 'w2', 'w1']);
  assert.deepEqual(items[0].wrong, ['錯一', '錯二']);

  const bad = {new_words:['w1'], comprehension:[
    item('guise', {stem:'沒有空格'}), item('guise', {distractors:['錯']}), item('guise', {distractors:['對','錯']}),
    item('guise', {distractors:['錯','錯']})]};
  assert.deepEqual(lessonItems(bad, wordOf), []);
  for (const day of [{}, {comprehension:null}, {comprehension:{}}, null]) assert.deepEqual(lessonItems(day, wordOf), []);
});

test('the answer position comes from the random source, never from the stored order', () => {
  const it = {answer:'A', wrong:['B','C']};
  const seen = new Set();
  for (const r of [0, 0.34, 0.5, 0.67, 0.99]) {
    const out = shuffled(it, () => r);
    assert.deepEqual([...out].sort(), ['A','B','C']);
    seen.add(out.indexOf('A'));
  }
  assert.ok(seen.size > 1);
});

test('blanks fill with the answer, including two-part answers', () => {
  assert.deepEqual(stemParts('獨處本質上並不＿＿。'), [{text:'獨處本質上並不'}, {blank:true, fill:null}, {text:'。'}]);
  assert.deepEqual(stemParts('獨處本質上並不＿＿。', '有害'), [{text:'獨處本質上並不'}, {blank:true, fill:'有害'}, {text:'。'}]);
  assert.deepEqual(stemParts('＿＿讚揚獨立＿＿，而忽視痛苦。', '假借…之名').filter(p => p.blank).map(p => p.fill), ['假借', '之名']);
  assert.deepEqual(stemParts('a ____ b ＿＿ c', '一').filter(p => p.blank).map(p => p.fill), [null, null]);
});

test('score counts picks against answers', () => {
  const items = [{answer:'A'}, {answer:'B'}];
  assert.deepEqual(score(items, new Map()), {answered:0, correct:0, total:2, done:false});
  assert.deepEqual(score(items, new Map([[0,'A'],[1,'C']])), {answered:2, correct:1, total:2, done:true});
  assert.equal(score([], new Map()).done, false);
});
