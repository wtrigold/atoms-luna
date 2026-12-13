import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

// A local file stands in for Turso (the libSQL client accepts file: URLs).
const dir = mkdtempSync(join(tmpdir(), 'atoms-replica-'));
const REMOTE = join(dir, 'remote.db');
process.env.TURSO_DATABASE_URL = `file:${REMOTE}`;
process.env.DATA_DIR = join(dir, 'local-1');

const db = await import('../server/db.ts');
const replica = await import('../server/replica.ts');
await db.initDurableStore();
const remote = () => new DatabaseSync(REMOTE);

test('writes reach the replica, and a flush on an empty queue does not wedge later flushes', async () => {
  await replica.flushReplica(); // empty queue (regression: this used to block all later flushes)
  const p = db.createProject({ visitorId: 'v1', title: 'Todo', prompt: 'p', mode: 'engineer' });
  assert.ok(replica.pendingReplicaWrites() > 0);
  await replica.flushReplica();
  assert.equal(replica.pendingReplicaWrites(), 0);
  const row = remote().prepare('SELECT title FROM projects WHERE id = ?').get(p.id) as { title: string };
  assert.equal(row.title, 'Todo');
});

test('repeated full-row rewrites are coalesced while queued', async () => {
  const p = db.createProject({ visitorId: 'v1', title: 'Chat', prompt: 'p', mode: 'engineer' });
  const m = db.insertMessage({ projectId: p.id, role: 'agent', agent: 'alex', kind: 'text', content: '', meta: {}, status: 'streaming' });
  const before = replica.pendingReplicaWrites();
  for (let i = 1; i <= 50; i++) db.saveMessage({ ...m, content: 'x'.repeat(i) });
  assert.equal(replica.pendingReplicaWrites(), before + 1, '50 streaming updates → one queued write');
  await replica.flushReplica();
  const row = remote().prepare('SELECT content FROM messages WHERE id = ?').get(m.id) as { content: string };
  assert.equal(row.content.length, 50, 'the latest content wins');
});

test('a fresh process with an empty disk restores everything from the replica', async () => {
  db.putStorage('pv:restore-check', { todos: '["买咖啡"]' });
  await replica.flushReplica();
  // New process, new (empty) data dir, same replica: like a Render restart.
  const script = `
    const db = await import(${JSON.stringify(new URL('../server/db.ts', import.meta.url).href)});
    await db.initDurableStore();
    console.log(JSON.stringify({ projects: db.listProjects('v1').map((p) => p.title).sort(), storage: db.getStorage('pv:restore-check') }));
    process.exit(0);`;
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], {
    env: { ...process.env, DATA_DIR: join(dir, 'local-2') },
    encoding: 'utf8',
  });
  const result = JSON.parse(out.trim().split('\n').pop()!);
  assert.deepEqual(result.projects, ['Chat', 'Todo']);
  assert.deepEqual(result.storage, { todos: '["买咖啡"]' });
});

test('deleting a project removes its rows from the replica too', async () => {
  const p = db.createProject({ visitorId: 'v2', title: 'Gone', prompt: 'p', mode: 'engineer' });
  db.insertMessage({ projectId: p.id, role: 'user', agent: null, kind: 'text', content: 'hi', meta: {}, status: 'done' });
  await replica.flushReplica();
  db.deleteProject(p.id);
  await replica.flushReplica();
  const r = remote();
  assert.equal((r.prepare('SELECT COUNT(*) AS n FROM projects WHERE id = ?').get(p.id) as { n: number }).n, 0);
  assert.equal((r.prepare('SELECT COUNT(*) AS n FROM messages WHERE project_id = ?').get(p.id) as { n: number }).n, 0);
});
