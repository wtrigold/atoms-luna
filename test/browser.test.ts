import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'atoms-test-'));
const { selfTestAvailable, testApp } = await import('../server/agents/browser.ts');
const skip = selfTestAvailable() ? false : 'Chrome not found (set CHROME_PATH)';

test('testApp: drives interactions and reads the page', { skip, timeout: 60_000 }, async () => {
  const r = await testApp(
    {
      'index.html': '<title>Counter</title><button id="inc">+1</button><output id="n">0</output><script src="app.js"></script>',
      'app.js': "let n=0;inc.onclick=()=>{n++;document.querySelector('#n').textContent=n;localStorage.setItem('n',n)}",
    },
    [
      { action: 'click', selector: '#inc' },
      { action: 'click', selector: '#inc' },
    ],
  );
  assert.equal(r.ok, true, r.problems.join('\n'));
  assert.deepEqual(r.actions.map((a) => a.endsWith('ok')), [true, true]);
  assert.match(r.outline, /\+12/);
  assert.match(r.outline, /localStorage keys: n/);
});

test('testApp: reports runtime errors, missing files and blocks private hosts', { skip, timeout: 60_000 }, async () => {
  const r = await testApp({
    'index.html':
      '<script src="missing.js"></script><img src="http://127.0.0.1:8787/api/me"><script>document.querySelector("#x").click()</script>',
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes('missing.js')));
  assert.ok(r.problems.some((p) => p.includes('未捕获的异常')));
  // The private request is aborted (SSRF guard) and reported, never sent.
  assert.ok(r.warnings.some((w) => w.includes('已拦截') && w.includes('127.0.0.1')));
});
