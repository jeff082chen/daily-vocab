import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { topics } from '../../js/edition.js';
import { profiles, poses, topicOf, modeOf, reviewPose, readingPose, quizPortrait } from '../../js/companions.js';

test('each editorial topic has a distinct companion, signature and a pair of optional local assets', () => {
  assert.deepEqual(Object.keys(profiles), Object.keys(topics));
  assert.equal(poses.length, 6);
  assert.equal(new Set(Object.values(profiles).map(p => p.signature)).size, 7);
  const css = readFileSync(new URL('../../companions.css', import.meta.url), 'utf8');
  const sw = readFileSync(new URL('../../sw.js', import.meta.url), 'utf8');
  for (const [key, person] of Object.entries(profiles)) {
    assert.equal(topicOf(key), key);
    assert.ok(person.mishap && person.miss && person.line && person.answer);
    assert.ok(css.includes(`[data-issue-art=${key}]`));
    for (const suffix of ['','-scene']) {
      const path = `assets/editors/${key}${suffix}.webp`;
      assert.equal(readFileSync(new URL('../../' + path, import.meta.url)).toString('ascii', 8, 12), 'WEBP');
      assert.ok(!sw.includes(path));
    }
  }
});

test('unknown topics cannot choose paths and invalid preferences fall back to quiet', () => {
  for (const value of [null, undefined, 'toString', '__proto__', '../a', ['music'], {toString:null}]) {
    assert.equal(topicOf(value), null);
    assert.equal(modeOf(value), 'quiet');
  }
  for (const m of ['off','quiet','light','full']) assert.equal(modeOf(m), m);
});

test('review reactions temporarily take precedence over the next card and completion', () => {
  const state = {queue:['one','two'], qi:0, hint:-1};
  assert.equal(reviewPose(state,true), 0);
  assert.equal(reviewPose(state,false), 1);
  assert.equal(reviewPose({...state, revealed:true},true), 1);
  assert.equal(reviewPose({...state, hint:0},true), 2);
  for (const [grade, pose] of [[1,5],[2,2],[3,3]]) {
    assert.equal(reviewPose({...state, qi:1},false,grade), pose);
    assert.equal(reviewPose({...state, qi:2},false,grade), pose);
  }
  assert.equal(reviewPose({...state, qi:1},false), 1);
  assert.equal(reviewPose({...state, qi:2},false), 3);
  assert.equal(reviewPose({...state,queue:[]},false), 1);
});

test('quiz answers use the active editor with a happy or disappointed expression', () => {
  for (const topic of Object.keys(topics)) {
    assert.match(quizPortrait(topic,false), /data-pose="5"/);
    assert.match(quizPortrait(topic,true), /data-pose="3"/);
  }
  for (const bad of [null,'__proto__','../../unknown',['music']]) assert.equal(quizPortrait(bad,false),'');
});

test('comprehension answers react, the last answer celebrates and the dictionary keeps its own pose', () => {
  assert.equal(readingPose(), 1);
  assert.equal(readingPose({looking:true}), 4);
  assert.equal(readingPose({quiz:true}), 2);
  assert.equal(readingPose({quiz:true, looking:true}), 4);
  assert.equal(readingPose({quiz:true, result:'ok'}), 3);
  assert.equal(readingPose({quiz:true, result:'bad'}), 5);
  assert.equal(readingPose({quiz:true, result:'bad', done:true}), 3);
  assert.equal(readingPose({result:'bad'}), 1);
});
