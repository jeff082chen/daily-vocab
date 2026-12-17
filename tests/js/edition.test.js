import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fullDate, newToday, upcoming, sortRows } from '../../js/edition.js';
import { addDays } from '../../js/date.js';

const today = '2026-12-31';

test('the next seven calendar days exclude today, suspended and archived cards across New Year', () => {
  const rows = [0,1,1,7,8].map(i => ({due:addDays(today,i)}));
  rows.push({due:'2027-01-01', suspended:true}, {due:'2027-01-01', archived:true});
  const week = upcoming(rows, today);
  assert.deepEqual(week.map(d => d.count), [2,0,0,0,0,0,1]);
  assert.equal(week[6].day,'2027-01-07');
  assert.equal(fullDate(week[0].day),'2027 年 1 月 1 日　星期五');
});

test('the personal list respects actual intake, self-added words, issue order and a missing issue', () => {
  const cards = ['custom','b','a','old','hidden'].map(word_id => ({
    word_id, archived:word_id==='hidden', introduced_on:word_id==='old' ? '2026-12-30' : today,
  }));
  assert.deepEqual(newToday(cards.values(),today,{new_words:['a','b','skipped']}),['a','b','custom']);
  assert.deepEqual(newToday(cards,today,null),['custom','b','a']);
  assert.deepEqual(newToday([],today,{new_words:['a']}),[]);
});

test('sort after filtering and before pagination, leaving the input in its original order', () => {
  const rows = [
    {card:{word_id:'a',due:'2026-01-01',archived:true,lapses:1}},
    {card:{word_id:'b',due:'2026-12-31',introduced_on:'2026-12-30',lapses:2}},
    {card:{word_id:'c',due:'2026-12-30',introduced_on:'2026-12-29',lapses:4}},
    {card:{word_id:'d',due:'2026-01-01',suspended:true,lapses:3}},
  ];
  const ids = order => sortRows(rows,order).map(r => r.card.word_id).join('');
  assert.equal(ids('due'),'cbad');
  assert.equal(ids('new'),'bcad');
  assert.equal(ids('lapses'),'cdba');
  assert.equal(ids('alpha'),'abcd');
  const queued = ['zoo','apple'].map(word=>({type:'word',word:{word}}));
  assert.equal(sortRows(queued,'alpha')[0].word.word,'apple');
});
