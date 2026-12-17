import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esc, marked, safeUrl, uuid } from '../../js/util.js';

test('esc neutralises HTML', () => {
  assert.equal(esc('<img src=x onerror="a">&\''), '&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;');
  assert.equal(esc(null), '');
});

test('marked escapes first, then marks the target words', () => {
  assert.equal(marked('a **word** and **<b>**'), 'a <em>word</em> and <em>&lt;b&gt;</em>');
  assert.equal(marked('**x**', 'mark'), '<mark>x</mark>');
});

test('safeUrl only lets https through', () => {
  assert.equal(safeUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('http://example.com'), '');
  assert.equal(safeUrl('https://a b'), '');
  assert.equal(safeUrl(undefined), '');
});

test('uuid looks like a v4 uuid', () => {
  assert.match(uuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('rejects malformed URLs and embedded login details', () => {
  for (const u of ['https://user:pass@example.org', 'https://[', 'https:///path', 'https://a\\b']) assert.equal(safeUrl(u), '');
});
