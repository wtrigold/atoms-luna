import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Use the offline provider and a throwaway database.
process.env.LLM_PROVIDER = 'mock';
process.env.MOCK_DELAY_MS = '0';
process.env.SELF_TEST = '0'; // browser self-test has its own test file
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'atoms-test-'));

const { validateApp, resolvePath } = await import('../server/agents/validate.ts');
const { normalizePath, runEngineer } = await import('../server/agents/engineer.ts');
const db = await import('../server/db.ts');
const { llm: provider } = await import('../server/llm/index.ts');

test('validateApp: requires index.html', () => {
  assert.match(validateApp({ 'app.js': '1' })[0], /index\.html/);
});

test('validateApp: flags missing local references but ignores CDNs', () => {
  const problems = validateApp({
    'index.html': '<link rel="stylesheet" href="./styles.css"><script src="https://cdn.tailwindcss.com"></script><script src="app.js"></script>',
    'app.js': 'console.log(1)',
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /styles\.css/);
});

test('validateApp: reports JavaScript syntax errors with line numbers', () => {
  const problems = validateApp({ 'index.html': '<script src="app.js"></script>', 'app.js': 'const a = 1;\nfunction (' });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /app\.js 第 2 行/);
});

test('validateApp: accepts ES modules and inline scripts', () => {
  const problems = validateApp({
    'index.html': '<script type="module" src="./main.js"></script><script>window.x = 1;</script>',
    'main.js': "import { f } from './util.js';\nf();",
    'util.js': 'export const f = () => 1;',
  });
  assert.deepEqual(problems, []);
});

test('validateApp: detects broken module imports and inline syntax errors', () => {
  const problems = validateApp({
    'index.html': '<script type="module" src="./main.js"></script>\n<script>let = ;</script>',
    'main.js': "import { f } from './missing.js';",
  });
  assert.equal(problems.length, 2);
});

test('resolvePath / normalizePath keep files inside the project', () => {
  assert.equal(resolvePath('pages/a.html', '../app.js'), 'app.js');
  assert.equal(normalizePath('./src/app.js'), 'src/app.js');
  assert.equal(normalizePath('/index.html'), 'index.html');
  assert.equal(normalizePath('../etc/passwd'), null);
  assert.equal(normalizePath('.env'), null);
});

test('runEngineer builds a valid app through the tool protocol', async () => {
  const steps: import('../shared/types.ts').Step[] = [];
  const written: string[] = [];
  const perCall: number[] = [];
  const result = await runEngineer({
    provider,
    files: {},
    prompt: '<user_request>\n待办清单\n</user_request>',
    signal: new AbortController().signal,
    steps,
    hooks: {
      touch: () => {},
      onFile: (p, _c, done) => done && written.push(p),
      onUsage: (u) => perCall.push(u.input + u.output),
    },
  });
  assert.ok(result.changed);
  // Token usage: reported per call and summed over the run.
  assert.ok(perCall.length >= 2 && perCall.every((n) => n > 0));
  assert.equal(result.usage!.calls, perCall.length);
  assert.equal(result.usage!.input + result.usage!.output, perCall.reduce((a, b) => a + b, 0));
  assert.deepEqual(Object.keys(result.files).sort(), ['app.js', 'index.html', 'styles.css']);
  assert.deepEqual(validateApp(result.files), []);
  assert.ok(steps.some((s) => s.kind === 'validate' && s.status === 'done'));
  assert.equal(written.length, 3);
});

test('runEngineer applies an edit to existing files', async () => {
  const files = { 'index.html': '<link rel="stylesheet" href="styles.css">', 'styles.css': ':root { --accent: #7c3aed; }' };
  const result = await runEngineer({
    provider,
    files,
    prompt: `<user_request>\n换个颜色\n</user_request>\n<file path="styles.css">`,
    signal: new AbortController().signal,
    steps: [],
    hooks: { touch: () => {} },
  });
  assert.equal(result.files['styles.css'], ':root { --accent: #0ea5e9; }');
  assert.equal(files['styles.css'], ':root { --accent: #7c3aed; }', 'input files are not mutated');
});

test('runEngineer stops cleanly when aborted', async () => {
  const controller = new AbortController();
  process.env.MOCK_DELAY_MS = '5';
  setTimeout(() => controller.abort(), 20);
  const result = await runEngineer({ provider, files: {}, prompt: 'x', signal: controller.signal, steps: [], hooks: { touch: () => {} } });
  assert.equal(result.stopped, true);
});

test('versions: restore-style copy keeps numbering monotonic', () => {
  const p = db.createProject({ visitorId: 'v1', title: 't', prompt: 'p', mode: 'engineer' });
  const v1 = db.createVersion({ projectId: p.id, title: 'a', summary: '', source: 'agent', files: { 'index.html': '1' }, messageId: null });
  const v2 = db.createVersion({ projectId: p.id, title: 'b', summary: '', source: 'agent', files: { 'index.html': '2' }, messageId: null });
  const v3 = db.createVersion({ projectId: p.id, title: 'restore', summary: '', source: 'restore', files: v1.files, messageId: null });
  assert.deepEqual([v1.number, v2.number, v3.number], [1, 2, 3]);
  assert.equal(db.getProject(p.id)!.currentVersionId, v3.id);
  assert.equal(db.getCurrentFiles(db.getProject(p.id)!)['index.html'], '1');
});

test('credits accumulate per visitor per day', () => {
  db.addUsage('visitor-x', 2);
  db.addUsage('visitor-x', 1);
  assert.equal(db.getUsage('visitor-x'), 3);
  assert.equal(db.getUsage('visitor-y'), 0);
});

test('checkBaseURL blocks non-https and private addresses (SSRF)', async () => {
  const { checkBaseURL } = await import('../server/llm/index.ts');
  assert.equal(checkBaseURL('https://api.deepseek.com/v1'), null);
  assert.equal(checkBaseURL('https://dashscope.aliyuncs.com/compatible-mode/v1'), null);
  for (const bad of [
    'http://api.example.com/v1',
    'https://localhost:8080',
    'https://127.0.0.1/v1',
    'https://10.0.0.5/v1',
    'https://192.168.1.2/v1',
    'https://169.254.169.254/latest',
    'https://[::1]/v1',
    'not a url',
  ]) {
    assert.notEqual(checkBaseURL(bad), null, bad);
  }
});

test('filesBlock: small apps are included whole, large ones are indexed', async () => {
  const { filesBlock } = await import('../server/agents/orchestrator.ts');
  const small = filesBlock({ 'index.html': '<p>hi</p>', 'app.js': 'x' });
  assert.match(small, /<file path="app\.js">/);
  assert.doesNotMatch(small, /other_files/);

  const big = filesBlock({ 'index.html': '<p>hi</p>', 'a.js': 'a'.repeat(50), 'huge.js': 'b\n'.repeat(200) }, 100);
  assert.match(big, /<file path="index\.html">/);
  assert.match(big, /<file path="a\.js">/);
  assert.doesNotMatch(big, /<file path="huge\.js">/);
  assert.match(big, /- huge\.js \(201 lines\)/);
});

test('project usage accumulates across calls', () => {
  const p = db.createProject({ visitorId: 'usage-test', title: 't', prompt: 'p', mode: 'engineer' });
  assert.deepEqual(p.usage, { input: 0, output: 0 });
  db.addProjectUsage(p.id, { input: 100, output: 20, cacheRead: 50 });
  const after = db.addProjectUsage(p.id, { input: 10, output: 5 })!;
  assert.deepEqual(after.usage, { input: 110, output: 25, cacheRead: 50, cacheWrite: 0, calls: 2 });
});
