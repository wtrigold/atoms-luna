import type { DatabaseSync } from 'node:sqlite';
import type { Client, InValue } from '@libsql/client';

/**
 * Durable copy of the local SQLite database in Turso (libSQL), for hosts whose
 * disk is wiped on restart (e.g. Render's free instances).
 *
 * The local database stays the primary: every query runs locally and
 * synchronously, exactly as without a replica. Each write statement is then
 * queued and shipped to Turso in order, in small batches (write-behind). On
 * startup an empty local database is restored from Turso before serving.
 *
 * Trade-off: a hard crash can lose the last ~second of writes (a normal
 * shutdown flushes the queue). Only one server instance may use a replica.
 */

const URL_ = process.env.TURSO_DATABASE_URL || '';
export const replicaEnabled = URL_ !== '';

const FLUSH_MS = 1000;
const BATCH = 200;
const MAX_QUEUE = 50_000;

interface Item {
  sql: string;
  args: InValue[];
  /** Later writes with the same key replace this one while it is still queued. */
  key?: string;
}

let client: Client | null = null;
const queue: Item[] = [];
const queuedByKey = new Map<string, Item>();
let flushing: Promise<void> | null = null;
let failures = 0;
let timer: NodeJS.Timeout | null = null;

async function getClient(): Promise<Client> {
  if (client) return client;
  const authToken = process.env.TURSO_AUTH_TOKEN || undefined;
  // file: URLs (local testing) need the native client; remote URLs use the
  // dependency-free HTTP client.
  const mod = URL_.startsWith('file:') ? await import('@libsql/client') : await import('@libsql/client/web');
  client = mod.createClient({ url: URL_, authToken });
  return client;
}

/** Queue a write that already ran locally. `key` enables coalescing of full-row rewrites. */
export function replicate(sql: string, args: unknown[], key?: string): void {
  if (!replicaEnabled) return;
  const values = args as InValue[];
  if (key) {
    const pending = queuedByKey.get(key);
    if (pending) {
      pending.args = values;
      return;
    }
  }
  if (queue.length >= MAX_QUEUE) {
    console.error('[replica] queue full, dropping oldest writes; is Turso reachable?');
    const dropped = queue.shift()!;
    if (dropped.key) queuedByKey.delete(dropped.key);
  }
  const item: Item = { sql, args: values, key };
  queue.push(item);
  if (key) queuedByKey.set(key, item);
}

const isTransient = (err: unknown) =>
  /fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|network|timeout|50\d|429/i.test(String((err as Error)?.message ?? err));

async function flushOnce(): Promise<void> {
  if (!queue.length) return;
  const items = queue.slice(0, BATCH);
  // Once taken, an item must not absorb later coalesced writes.
  for (const it of items) if (it.key && queuedByKey.get(it.key) === it) queuedByKey.delete(it.key);
  const c = await getClient();
  try {
    await c.batch(
      items.map((i) => ({ sql: i.sql, args: i.args })),
      'write',
    );
    queue.splice(0, items.length);
    failures = 0;
  } catch (err) {
    if (isTransient(err)) {
      failures++;
      console.warn(`[replica] Turso unreachable (${failures}), will retry:`, (err as Error).message);
      return;
    }
    // A statement was rejected (should not happen with identical schemas): apply one
    // by one so a single bad write cannot block the rest.
    for (const it of items) {
      try {
        await c.execute({ sql: it.sql, args: it.args });
      } catch (e) {
        if (isTransient(e)) return; // keep the remainder queued
        console.error('[replica] dropped a write Turso rejected:', (e as Error).message, it.sql.slice(0, 120));
      }
      queue.shift();
    }
  }
}

async function drain(): Promise<void> {
  while (queue.length) {
    const before = queue.length;
    await flushOnce();
    if (queue.length >= before) return; // transient failure: retry on the next tick
  }
}

export function flushReplica(): Promise<void> {
  if (!replicaEnabled) return Promise.resolve();
  // Cleared in .finally (always asynchronous), never inside drain itself: with an
  // empty queue drain finishes synchronously and would clear the flag before it is
  // set, leaving a stale promise that blocks every later flush.
  flushing ??= drain().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** Flush with a deadline (used on shutdown). */
export async function flushReplicaWithin(ms: number): Promise<void> {
  if (!replicaEnabled || !queue.length) return;
  await Promise.race([flushReplica(), new Promise((r) => setTimeout(r, ms).unref())]);
  if (queue.length) console.error(`[replica] ${queue.length} writes not yet in Turso at shutdown`);
}

export const pendingReplicaWrites = () => queue.length;

/**
 * Make the remote schema match the local one, then restore an empty local
 * database from it. Must run before the server accepts requests.
 */
export async function initReplica(local: DatabaseSync, schema: string, tables: string[]): Promise<void> {
  if (!replicaEnabled) return;
  const c = await getClient();
  const t0 = Date.now();

  // 1. Schema: same CREATE TABLE statements, then add any columns the remote lacks.
  const ddl = schema
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s && !/^PRAGMA/i.test(s));
  await c.batch(ddl, 'write');
  for (const table of tables) {
    const remoteCols = new Set((await c.execute(`PRAGMA table_info(${table})`)).rows.map((r) => String(r.name)));
    const localCols = local.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }[];
    for (const col of localCols) {
      if (remoteCols.has(col.name)) continue;
      const def = `${col.type}${col.notnull && col.dflt_value !== null ? ' NOT NULL' : ''}${col.dflt_value !== null ? ` DEFAULT ${col.dflt_value}` : ''}`;
      await c.execute(`ALTER TABLE ${table} ADD COLUMN ${col.name} ${def}`);
      console.log(`[replica] added column ${table}.${col.name} in Turso`);
    }
  }

  // 2. Restore: only into an empty local database (fresh disk after restart/redeploy).
  const localRows = tables.reduce((n, t) => n + Number((local.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n), 0);
  if (localRows > 0) {
    console.log(`[replica] local database has data; not restoring (Turso is kept in sync from here)`);
  } else {
    let restored = 0;
    for (const table of tables) {
      let last = 0;
      for (;;) {
        const rs = await c.execute({ sql: `SELECT rowid AS __rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 500`, args: [last] });
        if (!rs.rows.length) break;
        const cols = rs.columns.filter((col) => col !== '__rowid');
        const insert = local.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
        for (const row of rs.rows) {
          insert.run(...cols.map((col) => row[col] as never));
          last = Number(row.__rowid);
        }
        restored += rs.rows.length;
      }
    }
    console.log(`[replica] restored ${restored} rows from Turso in ${Date.now() - t0} ms`);
  }

  timer = setInterval(() => void flushReplica(), FLUSH_MS);
  timer.unref();
}
