import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { initReplica, replicate } from './replica.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type {
  Files,
  Message,
  Project,
  ProjectSummary,
  Race,
  RaceCandidate,
  Version,
  VersionInfo,
  TokenUsage,
} from '../shared/types.ts';
import { addUsage as sumUsage } from '../shared/types.ts';

const DATA_DIR = process.env.DATA_DIR || join(process.cwd(), 'data');
mkdirSync(DATA_DIR, { recursive: true });

/** The local SQLite database: always the primary, read and written synchronously. */
export const sqlite = new DatabaseSync(process.env.DB_FILE || join(DATA_DIR, 'atoms.db'));

/** Schema (also applied to the Turso replica, minus the PRAGMAs). */
export const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  visitor_id TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idle',
  current_version_id TEXT,
  publish_slug TEXT UNIQUE,
  published_version_id TEXT,
  race_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_visitor ON projects(visitor_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  agent TEXT,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id, seq);

CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  source TEXT NOT NULL,
  files TEXT NOT NULL,
  message_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id, number);

CREATE TABLE IF NOT EXISTS races (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  selected_candidate_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS race_candidates (
  id TEXT PRIMARY KEY,
  race_id TEXT NOT NULL REFERENCES races(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  label TEXT NOT NULL,
  direction TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  error TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  files TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS app_storage (
  scope TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage (
  visitor_id TEXT NOT NULL,
  day TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (visitor_id, day)
);
`;
sqlite.exec(SCHEMA);

/** Tables in dependency order (parents first), for restoring from the replica. */
export const TABLES = ['projects', 'messages', 'versions', 'races', 'race_candidates', 'app_storage', 'usage'];

// Lightweight migrations for databases created by earlier versions.
const projectCols = (sqlite.prepare('PRAGMA table_info(projects)').all() as { name: string }[]).map((c) => c.name);
if (!projectCols.includes('usage')) sqlite.exec(`ALTER TABLE projects ADD COLUMN usage TEXT NOT NULL DEFAULT '{"input":0,"output":0}'`);
const candidateCols = (sqlite.prepare('PRAGMA table_info(race_candidates)').all() as { name: string }[]).map((c) => c.name);
if (!candidateCols.includes('model')) sqlite.exec('ALTER TABLE race_candidates ADD COLUMN model TEXT');
if (!candidateCols.includes('usage')) sqlite.exec('ALTER TABLE race_candidates ADD COLUMN usage TEXT');

/**
 * Query helper used by everything below: runs on the local database and, for
 * writes, also queues the identical statement for the Turso replica (if any).
 * All SQL here is deterministic (ids and timestamps come in as parameters),
 * so replaying it remotely yields the same rows.
 */
const db = {
  prepare(sql: string) {
    const st = sqlite.prepare(sql);
    return {
      get: (...args: SQLInputValue[]) => st.get(...args),
      all: (...args: SQLInputValue[]) => st.all(...args),
      run: (...args: SQLInputValue[]) => {
        const r = st.run(...args);
        replicate(sql, args);
        return r;
      },
      /** Like run, for full-row rewrites: queued copies with the same key are replaced. */
      runKeyed: (key: string, ...args: SQLInputValue[]) => {
        const r = st.run(...args);
        replicate(sql, args, key);
        return r;
      },
    };
  },
};

/** Before serving: sync the replica schema and restore an empty local database from it. */
export const initDurableStore = () => initReplica(sqlite, SCHEMA, TABLES);

export function newId(prefix: string, bytes = 8): string {
  return `${prefix}_${randomBytes(bytes).toString('base64url')}`;
}

const now = () => Date.now();

type Row = Record<string, unknown>;

// ---------- projects ----------

function toProject(r: Row): Project {
  return {
    id: r.id as string,
    title: r.title as string,
    prompt: r.prompt as string,
    mode: r.mode as Project['mode'],
    status: r.status as Project['status'],
    currentVersionId: (r.current_version_id as string) ?? null,
    publishSlug: (r.publish_slug as string) ?? null,
    publishedVersionId: (r.published_version_id as string) ?? null,
    raceId: (r.race_id as string) ?? null,
    usage: r.usage ? JSON.parse(r.usage as string) : { input: 0, output: 0 },
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number,
  };
}

export function createProject(input: { visitorId: string; title: string; prompt: string; mode: Project['mode'] }): Project {
  const id = newId('p');
  const t = now();
  db.prepare(
    `INSERT INTO projects (id, visitor_id, title, prompt, mode, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'idle', ?, ?)`,
  ).run(id, input.visitorId, input.title, input.prompt, input.mode, t, t);
  return getProject(id)!;
}

export function getProject(id: string): Project | null {
  const r = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
  return r ? toProject(r) : null;
}

export function getProjectOwner(id: string): string | null {
  const r = db.prepare('SELECT visitor_id FROM projects WHERE id = ?').get(id) as Row | undefined;
  return r ? (r.visitor_id as string) : null;
}

export function getProjectBySlug(slug: string): Project | null {
  const r = db.prepare('SELECT * FROM projects WHERE publish_slug = ?').get(slug) as Row | undefined;
  return r ? toProject(r) : null;
}

export function listProjects(visitorId: string): ProjectSummary[] {
  const rows = db
    .prepare(
      `SELECT p.*, v.number AS current_version_number FROM projects p
       LEFT JOIN versions v ON v.id = p.current_version_id
       WHERE p.visitor_id = ? ORDER BY p.updated_at DESC LIMIT 100`,
    )
    .all(visitorId) as Row[];
  return rows.map((r) => ({ ...toProject(r), currentVersionNumber: (r.current_version_number as number) ?? null }));
}

const PROJECT_COLUMNS: Record<string, string> = {
  title: 'title',
  mode: 'mode',
  status: 'status',
  currentVersionId: 'current_version_id',
  publishSlug: 'publish_slug',
  publishedVersionId: 'published_version_id',
  raceId: 'race_id',
};

export function updateProject(id: string, patch: Partial<Project>): Project {
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const col = PROJECT_COLUMNS[key];
    if (!col) continue;
    sets.push(`${col} = ?`);
    values.push(value as string | number | null);
  }
  sets.push('updated_at = ?');
  values.push(now());
  db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  return getProject(id)!;
}

/** Add one model call's tokens to the project's running total. */
export function addProjectUsage(id: string, usage: TokenUsage): Project | null {
  const project = getProject(id);
  if (!project) return null;
  db.prepare('UPDATE projects SET usage = ? WHERE id = ?').runKeyed(`usage:${id}`, JSON.stringify(sumUsage(project.usage, usage)), id);
  return getProject(id);
}

export function deleteProject(id: string): void {
  // Children explicitly (not only via ON DELETE CASCADE), so the replica — where
  // foreign key enforcement may be off — ends up identical.
  db.prepare('DELETE FROM race_candidates WHERE race_id IN (SELECT id FROM races WHERE project_id = ?)').run(id);
  db.prepare('DELETE FROM races WHERE project_id = ?').run(id);
  db.prepare('DELETE FROM versions WHERE project_id = ?').run(id);
  db.prepare('DELETE FROM messages WHERE project_id = ?').run(id);
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  db.prepare('DELETE FROM app_storage WHERE scope = ?').run(`pv:${id}`);
}

// ---------- messages ----------

function toMessage(r: Row): Message {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    role: r.role as Message['role'],
    agent: (r.agent as Message['agent']) ?? null,
    kind: r.kind as Message['kind'],
    content: r.content as string,
    meta: JSON.parse(r.meta as string),
    status: r.status as Message['status'],
    createdAt: r.created_at as number,
  };
}

export function insertMessage(m: Omit<Message, 'id' | 'createdAt'> & { id?: string }): Message {
  const id = m.id ?? newId('m');
  const t = now();
  const seq = (db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM messages WHERE project_id = ?').get(m.projectId) as Row).s as number;
  db.prepare(
    `INSERT INTO messages (id, project_id, role, agent, kind, content, meta, status, created_at, seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, m.projectId, m.role, m.agent, m.kind, m.content, JSON.stringify(m.meta), m.status, t, seq);
  return { ...m, id, createdAt: t };
}

export function saveMessage(m: Message): void {
  db.prepare('UPDATE messages SET kind = ?, content = ?, meta = ?, status = ? WHERE id = ?').runKeyed(
    `msg:${m.id}`,
    m.kind,
    m.content,
    JSON.stringify(m.meta),
    m.status,
    m.id,
  );
}

export function getMessage(id: string): Message | null {
  const r = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
  return r ? toMessage(r) : null;
}

export function listMessages(projectId: string): Message[] {
  return (db.prepare('SELECT * FROM messages WHERE project_id = ? ORDER BY seq').all(projectId) as Row[]).map(toMessage);
}

// ---------- versions ----------

function toVersionInfo(r: Row): VersionInfo {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    number: r.number as number,
    title: r.title as string,
    summary: r.summary as string,
    source: r.source as VersionInfo['source'],
    messageId: (r.message_id as string) ?? null,
    createdAt: r.created_at as number,
    fileCount: Object.keys(JSON.parse(r.files as string)).length,
  };
}

export function createVersion(input: {
  projectId: string;
  title: string;
  summary: string;
  source: VersionInfo['source'];
  files: Files;
  messageId: string | null;
}): Version {
  const id = newId('v');
  const t = now();
  const number = (db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM versions WHERE project_id = ?').get(input.projectId) as Row)
    .n as number;
  db.prepare(
    `INSERT INTO versions (id, project_id, number, title, summary, source, files, message_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.projectId, number, input.title, input.summary, input.source, JSON.stringify(input.files), input.messageId, t);
  updateProject(input.projectId, { currentVersionId: id });
  return { ...getVersionInfo(id)!, files: input.files };
}

export function getVersionInfo(id: string): VersionInfo | null {
  const r = db.prepare('SELECT * FROM versions WHERE id = ?').get(id) as Row | undefined;
  return r ? toVersionInfo(r) : null;
}

export function getVersion(id: string): Version | null {
  const r = db.prepare('SELECT * FROM versions WHERE id = ?').get(id) as Row | undefined;
  return r ? { ...toVersionInfo(r), files: JSON.parse(r.files as string) } : null;
}

export function listVersions(projectId: string): VersionInfo[] {
  return (db.prepare('SELECT * FROM versions WHERE project_id = ? ORDER BY number').all(projectId) as Row[]).map(toVersionInfo);
}

export function getCurrentFiles(project: Project): Files {
  if (!project.currentVersionId) return {};
  return getVersion(project.currentVersionId)?.files ?? {};
}

// ---------- races ----------

function toCandidate(r: Row): RaceCandidate {
  return {
    id: r.id as string,
    raceId: r.race_id as string,
    idx: r.idx as number,
    label: r.label as string,
    direction: r.direction as string,
    status: r.status as RaceCandidate['status'],
    title: r.title as string,
    summary: r.summary as string,
    error: (r.error as string) ?? null,
    steps: JSON.parse(r.steps as string),
    model: (r.model as string) ?? null,
    usage: r.usage ? JSON.parse(r.usage as string) : null,
  };
}

export function createRace(projectId: string, candidates: { label: string; direction: string; model?: string }[]): Race {
  const id = newId('r');
  db.prepare(`INSERT INTO races (id, project_id, status, created_at) VALUES (?, ?, 'running', ?)`).run(id, projectId, now());
  candidates.forEach((c, idx) => {
    db.prepare(
      `INSERT INTO race_candidates (id, race_id, idx, label, direction, model, status) VALUES (?, ?, ?, ?, ?, ?, 'running')`,
    ).run(newId('c'), id, idx, c.label, c.direction, c.model ?? null);
  });
  return getRace(id)!;
}

export function getRace(id: string): Race | null {
  const r = db.prepare('SELECT * FROM races WHERE id = ?').get(id) as Row | undefined;
  if (!r) return null;
  const candidates = (db.prepare('SELECT * FROM race_candidates WHERE race_id = ? ORDER BY idx').all(id) as Row[]).map(toCandidate);
  return {
    id,
    projectId: r.project_id as string,
    status: r.status as Race['status'],
    selectedCandidateId: (r.selected_candidate_id as string) ?? null,
    candidates,
    createdAt: r.created_at as number,
  };
}

export function updateRace(id: string, patch: { status?: Race['status']; selectedCandidateId?: string }): void {
  if (patch.status) db.prepare('UPDATE races SET status = ? WHERE id = ?').run(patch.status, id);
  if (patch.selectedCandidateId)
    db.prepare('UPDATE races SET selected_candidate_id = ? WHERE id = ?').run(patch.selectedCandidateId, id);
}

export function updateCandidate(
  id: string,
  patch: Partial<Pick<RaceCandidate, 'status' | 'title' | 'summary' | 'error' | 'steps' | 'usage'>> & { files?: Files },
): void {
  const map: Record<string, string> = { status: 'status', title: 'title', summary: 'summary', error: 'error', steps: 'steps', files: 'files', usage: 'usage' };
  for (const [k, v] of Object.entries(patch)) {
    const col = map[k];
    if (!col) continue;
    const value = k === 'steps' || k === 'files' || k === 'usage' ? JSON.stringify(v) : (v as string | null);
    db.prepare(`UPDATE race_candidates SET ${col} = ? WHERE id = ?`).run(value, id);
  }
}

export function getCandidateFiles(id: string): { files: Files; projectId: string } | null {
  const r = db
    .prepare('SELECT c.files, r.project_id FROM race_candidates c JOIN races r ON r.id = c.race_id WHERE c.id = ?')
    .get(id) as Row | undefined;
  return r ? { files: JSON.parse(r.files as string), projectId: r.project_id as string } : null;
}

// ---------- app storage (localStorage sync for generated apps) ----------

export function getStorage(scope: string): Record<string, string> {
  const r = db.prepare('SELECT data FROM app_storage WHERE scope = ?').get(scope) as Row | undefined;
  return r ? JSON.parse(r.data as string) : {};
}

export function putStorage(scope: string, data: Record<string, string>): void {
  db.prepare(
    `INSERT INTO app_storage (scope, data, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(scope) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
  ).runKeyed(`storage:${scope}`, scope, JSON.stringify(data), now());
}

// ---------- usage / credits ----------

const today = () => new Date().toISOString().slice(0, 10);

export function getUsage(visitorId: string): number {
  const r = db.prepare('SELECT used FROM usage WHERE visitor_id = ? AND day = ?').get(visitorId, today()) as Row | undefined;
  return r ? (r.used as number) : 0;
}

export function addUsage(visitorId: string, amount: number): void {
  db.prepare(
    `INSERT INTO usage (visitor_id, day, used) VALUES (?, ?, ?)
     ON CONFLICT(visitor_id, day) DO UPDATE SET used = used + excluded.used`,
  ).run(visitorId, today(), amount);
}

// ---------- crash recovery ----------

export function recoverInterrupted(): void {
  db.prepare(`UPDATE messages SET status = 'stopped' WHERE status = 'streaming'`).run();
  db.prepare(`UPDATE race_candidates SET status = 'error', error = '服务重启，任务被中断' WHERE status = 'running'`).run();
  db.prepare(`UPDATE races SET status = 'done' WHERE status = 'running'`).run();
  db.prepare(`UPDATE projects SET status = 'idle' WHERE status = 'running'`).run();
}
