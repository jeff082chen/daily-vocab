import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const sw = readFileSync(new URL('../../sw.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

test('the offline shell lists every module and the pinned library', () => {
  for (const f of readdirSync(new URL('../../js/', import.meta.url))) {
    if (f.endsWith('.js')) assert.ok(sw.includes(`'js/${f}'`), `sw.js SHELL is missing js/${f}`);
  }
  const lib = html.match(/https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@[^"]+/)[0];
  assert.ok(sw.includes(lib), 'sw.js caches a different supabase-js than index.html loads');
});

test('pages, shared controls, theme artwork and the versioned entry point are available offline', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  for (const page of [html, read('research.html'), read('research-history.html')]) {
    for (const [, path] of page.matchAll(/(?:src|href)="([^"]+\.(?:css|js)(?:\?[^"]*)?)"/g)) {
      if (!path.startsWith('https://')) assert.ok(sw.includes("'" + path + "'"), path);
    }
  }
  for (const [, path] of read('base.css').matchAll(/url\("([^"]+)"\)/g)) {
    assert.ok(sw.includes("'" + path + "'"), path);
    assert.ok(readFileSync(new URL('../../' + path, import.meta.url)).length > 0);
  }
});
