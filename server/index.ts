import { Hono, type Context } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { getCookie, setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import * as db from './db.ts';
import { activeRunCount, getRun, mergeLiveMessages, publish, subscribe } from './bus.ts';
import {
  approvePlan,
  declinePlan,
  describeError,
  selectRaceCandidate,
  startPlanning,
  startRace,
  startTask,
  systemMessage,
} from './agents/orchestrator.ts';
import { serveAppFile } from './preview.ts';
import { closeSharedBrowser } from './agents/browser.ts';
import { flushReplicaWithin, pendingReplicaWrites, replicaEnabled } from './replica.ts';
import { checkBaseURL, llm, providerFromUserConfig, raceModels } from './llm/index.ts';
import type { LlmProvider } from './llm/types.ts';
import type { MeInfo, Snapshot, StreamEvent } from '../shared/types.ts';

const PORT = Number(process.env.PORT || 8787);
const DAILY_CREDITS = Number(process.env.DAILY_CREDITS || 30);
const MAX_CONCURRENT_RUNS = Number(process.env.MAX_CONCURRENT_RUNS || 6);
const WEB_DIST = join(process.cwd(), 'dist');

// With a Turso replica configured, a fresh disk (Render restart/redeploy) is
// restored before anything else touches the database.
await db.initDurableStore();
db.recoverInterrupted();

type Env = { Variables: { visitorId: string } };
const app = new Hono<Env>();

// ---------- anonymous identity (no sign-up) ----------

app.use('/api/*', async (c, next) => {
  let vid = getCookie(c, 'aid');
  if (!vid || !/^[\w-]{16,40}$/.test(vid)) {
    vid = randomBytes(16).toString('base64url');
    setCookie(c, 'aid', vid, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: c.req.url.startsWith('https'),
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
    });
  }
  c.set('visitorId', vid);
  await next();
});

const fail = (c: Context, status: 400 | 403 | 404 | 409 | 429, error: string) => c.json({ error }, status);

function ownedProject(c: Context<Env>) {
  const id = c.req.param('id')!;
  const owner = db.getProjectOwner(id);
  if (!owner || owner !== c.get('visitorId')) return null;
  return db.getProject(id);
}

function checkCapacity(c: Context<Env>, cost: number, ownKey = false): Response | null {
  const used = db.getUsage(c.get('visitorId'));
  // Visitors who bring their own key are not limited by the platform's daily credits.
  if (!ownKey && used + cost > DAILY_CREDITS) return fail(c, 429, `今日额度已用完（${used}/${DAILY_CREDITS}），明天再来吧。`);
  if (activeRunCount() >= MAX_CONCURRENT_RUNS) return fail(c, 429, '当前使用人数较多，请稍后再试。');
  return null;
}

// ---------- bring your own key ----------

const LlmConfigSchema = z
  .object({
    provider: z.enum(['anthropic', 'openai']),
    apiKey: z.string().trim().min(8).max(400),
    baseURL: z.string().trim().max(300).optional(),
    smartModel: z.string().trim().max(100).optional(),
    fastModel: z.string().trim().max(100).optional(),
  })
  .optional();

/** Build a per-request provider from the visitor's key; the key is never stored or logged. */
function userProvider(cfg: z.infer<typeof LlmConfigSchema>): { provider?: LlmProvider; error?: string } {
  if (!cfg) return {};
  if (cfg.baseURL) {
    const err = checkBaseURL(cfg.baseURL);
    if (err) return { error: err };
  }
  if (cfg.provider === 'openai' && cfg.baseURL && !cfg.smartModel) return { error: '使用自定义 Base URL 时请填写模型名称' };
  return { provider: providerFromUserConfig(cfg) };
}

app.post('/api/llm/test', async (c) => {
  const body = z.object({ llm: LlmConfigSchema }).safeParse(await c.req.json().catch(() => null));
  if (!body.success || !body.data.llm) return fail(c, 400, '配置不完整');
  const { provider, error } = userProvider(body.data.llm);
  if (error || !provider) return fail(c, 400, error ?? '配置不完整');
  const started = Date.now();
  try {
    const session = provider.createSession({
      tier: 'smart',
      system: 'Reply with the single word: OK',
      maxTokens: 64,
      effort: 'low',
      signal: AbortSignal.timeout(30_000),
    });
    await session.send('ping');
    return c.json({ ok: true, model: provider.models.smart, ms: Date.now() - started });
  } catch (err) {
    return c.json({ ok: false, error: describeError(err) }, 400);
  }
});

// ---------- API ----------

app.get('/api/me', (c) => {
  const info: MeInfo = {
    visitorId: c.get('visitorId').slice(0, 6),
    credits: { used: db.getUsage(c.get('visitorId')), limit: DAILY_CREDITS },
    provider: { name: llm.name, smartModel: llm.models.smart, fastModel: llm.models.fast },
  };
  return c.json(info);
});

app.get('/api/projects', (c) => c.json(db.listProjects(c.get('visitorId'))));

const CreateBody = z.object({
  prompt: z.string().trim().min(2).max(4000),
  mode: z.enum(['engineer', 'team']).default('engineer'),
  race: z.number().int().min(0).max(3).default(0),
  raceBy: z.enum(['direction', 'model']).default('direction'),
  intent: z.enum(['build', 'plan']).default('build'),
  llm: LlmConfigSchema,
});

app.post('/api/projects', async (c) => {
  const body = CreateBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return fail(c, 400, '请输入至少 2 个字的需求描述。');
  const { prompt, mode, intent, raceBy } = body.data;
  const own = userProvider(body.data.llm);
  if (own.error) return fail(c, 400, own.error);
  // Racing models is capped by how many distinct models the configuration offers.
  const models = raceBy === 'model' ? raceModels(own.provider ?? llm).length : Infinity;
  const race = Math.min(body.data.race, models);
  const racing = race >= 2 && intent === 'build';
  if (body.data.race >= 2 && intent === 'build' && !racing) {
    return fail(c, 400, '当前模型配置只有一个模型，无法按模型 Race。请在模型设置中分别填写两个不同的模型。');
  }
  const cost = racing ? race : 1;
  const blocked = checkCapacity(c, cost, !!own.provider);
  if (blocked) return blocked;

  const title = prompt.replace(/\s+/g, ' ').slice(0, 24);
  const project = db.createProject({ visitorId: c.get('visitorId'), title, prompt, mode });
  const userMessage = db.insertMessage({
    projectId: project.id,
    role: 'user',
    agent: null,
    kind: 'text',
    content: prompt,
    meta: intent === 'plan' ? { intent } : {},
    status: 'done',
  });
  if (!own.provider) db.addUsage(c.get('visitorId'), cost);
  if (intent === 'plan') startPlanning(project.id, own.provider);
  else if (racing) startRace(project.id, prompt, race, own.provider, raceBy);
  else startTask({ projectId: project.id, userMessage, mode, provider: own.provider });
  return c.json({ id: project.id });
});

app.patch('/api/projects/:id', async (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  const body = z.object({ title: z.string().trim().min(1).max(60) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return fail(c, 400, '标题无效');
  const updated = db.updateProject(project.id, { title: body.data.title });
  publish(project.id, { type: 'project', project: updated });
  return c.json(updated);
});

app.delete('/api/projects/:id', (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  getRun(project.id)?.controller.abort();
  db.deleteProject(project.id);
  return c.json({ ok: true });
});

function snapshot(projectId: string): Snapshot {
  const project = db.getProject(projectId)!;
  const run = getRun(projectId);
  return {
    project,
    messages: mergeLiveMessages(projectId, db.listMessages(projectId)),
    versions: db.listVersions(projectId),
    currentFiles: db.getCurrentFiles(project),
    race: project.raceId ? db.getRace(project.raceId) : null,
    live: run?.live ?? null,
  };
}

app.get('/api/projects/:id/stream', (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  return streamSSE(c, async (stream) => {
    const queue: StreamEvent[] = [];
    let wake: (() => void) | null = null;
    // Subscribe before taking the snapshot: both happen in the same tick, so no event is lost.
    const unsubscribe = subscribe(project.id, (e) => {
      queue.push(e);
      wake?.();
    });
    queue.unshift({ type: 'snapshot', snapshot: snapshot(project.id) });
    let closed = false;
    stream.onAbort(() => {
      closed = true;
      unsubscribe();
      wake?.();
    });
    const heartbeat = setInterval(() => {
      queue.push({ type: 'ping' } as unknown as StreamEvent);
      wake?.();
    }, 20_000);
    try {
      while (!closed) {
        while (queue.length) {
          const e = queue.shift()!;
          await stream.writeSSE({ data: JSON.stringify(e) });
        }
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
    } finally {
      clearInterval(heartbeat);
      unsubscribe();
    }
  });
});

const MessageBody = z.object({
  content: z.string().trim().min(1).max(4000),
  mode: z.enum(['engineer', 'team']).default('engineer'),
  errors: z.array(z.string().max(2000)).max(10).optional(),
  element: z
    .object({
      selector: z.string().max(500),
      label: z.string().max(120),
      text: z.string().max(300),
      html: z.string().max(1500),
    })
    .optional(),
  intent: z.enum(['build', 'plan']).default('build'),
  llm: LlmConfigSchema,
});

app.post('/api/projects/:id/messages', async (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  const body = MessageBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return fail(c, 400, '消息不能为空');
  if (project.status === 'running' || getRun(project.id)) return fail(c, 409, '团队正在工作中，请等待完成或先停止。');
  if (project.status === 'racing') return fail(c, 409, '请先在 Race 结果中选择一个候选。');
  const own = userProvider(body.data.llm);
  if (own.error) return fail(c, 400, own.error);
  const blocked = checkCapacity(c, 1, !!own.provider);
  if (blocked) return blocked;

  const { content, mode, errors, element } = body.data;
  const resolve = !!errors?.length;
  const planning = body.data.intent === 'plan' && !resolve;
  const userMessage = db.insertMessage({
    projectId: project.id,
    role: 'user',
    agent: null,
    kind: resolve ? 'resolve' : 'text',
    content,
    meta: resolve ? { errors } : { ...(element ? { element } : {}), ...(planning ? { intent: 'plan' as const } : {}) },
    status: 'done',
  });
  publish(project.id, { type: 'message', message: userMessage });
  if (!own.provider) db.addUsage(c.get('visitorId'), 1);
  if (planning) {
    startPlanning(project.id, own.provider);
    return c.json({ ok: true, message: userMessage });
  }
  db.updateProject(project.id, { mode });
  startTask({
    projectId: project.id,
    userMessage,
    mode: resolve ? 'engineer' : mode,
    runtimeErrors: errors,
    element,
    provider: own.provider,
  });
  return c.json({ ok: true, message: userMessage });
});

app.post('/api/projects/:id/plans/:mid/approve', async (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  const body = z
    .object({ mode: z.enum(['engineer', 'team']).default('engineer'), llm: LlmConfigSchema })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return fail(c, 400, '参数错误');
  if (project.status !== 'idle' || getRun(project.id)) return fail(c, 409, '团队正在工作中，请稍后再试。');
  const own = userProvider(body.data.llm);
  if (own.error) return fail(c, 400, own.error);
  const blocked = checkCapacity(c, 1, !!own.provider);
  if (blocked) return blocked;
  try {
    approvePlan(project.id, c.req.param('mid'), body.data.mode, own.provider);
  } catch (err) {
    return fail(c, 400, (err as Error).message);
  }
  if (!own.provider) db.addUsage(c.get('visitorId'), 1);
  return c.json({ ok: true });
});

app.post('/api/projects/:id/plans/:mid/decline', (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  try {
    declinePlan(project.id, c.req.param('mid'));
  } catch (err) {
    return fail(c, 400, (err as Error).message);
  }
  return c.json({ ok: true });
});

app.post('/api/projects/:id/stop', (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  getRun(project.id)?.controller.abort();
  return c.json({ ok: true });
});

app.get('/api/projects/:id/versions/:vid', (c) => {
  const project = ownedProject(c);
  const version = project && db.getVersion(c.req.param('vid'));
  if (!version || version.projectId !== project!.id) return fail(c, 404, '版本不存在');
  return c.json(version);
});

app.post('/api/projects/:id/versions/:vid/restore', (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  if (getRun(project.id)) return fail(c, 409, '团队正在工作中，请稍后再恢复版本。');
  const target = db.getVersion(c.req.param('vid'));
  if (!target || target.projectId !== project.id) return fail(c, 404, '版本不存在');
  if (project.currentVersionId === target.id) return fail(c, 400, '这已经是当前版本');
  // Restoring never deletes history: it creates a new version with the old files.
  const version = db.createVersion({
    projectId: project.id,
    title: `恢复自 Version ${target.number}`,
    summary: target.summary,
    source: 'restore',
    files: target.files,
    messageId: null,
  });
  const { files, ...info } = version;
  publish(project.id, { type: 'version', version: info, files });
  publish(project.id, { type: 'project', project: db.getProject(project.id)! });
  systemMessage(project.id, `已恢复到 Version ${target.number}「${target.title}」，保存为 Version ${version.number}。`, {
    versionId: version.id,
    versionNumber: version.number,
    versionTitle: version.title,
  });
  return c.json(info);
});

app.post('/api/projects/:id/publish', (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  if (!project.currentVersionId) return fail(c, 400, '还没有可发布的版本');
  const slug = project.publishSlug ?? randomBytes(5).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, 'x');
  const updated = db.updateProject(project.id, { publishSlug: slug, publishedVersionId: project.currentVersionId });
  publish(project.id, { type: 'project', project: updated });
  return c.json(updated);
});

app.delete('/api/projects/:id/publish', (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  const updated = db.updateProject(project.id, { publishSlug: null, publishedVersionId: null });
  publish(project.id, { type: 'project', project: updated });
  return c.json(updated);
});

app.post('/api/projects/:id/race/select', async (c) => {
  const project = ownedProject(c);
  if (!project) return fail(c, 404, '项目不存在');
  const body = z.object({ candidateId: z.string() }).safeParse(await c.req.json().catch(() => null));
  if (!body.success || !project.raceId) return fail(c, 400, '参数错误');
  if (getRun(project.id)) return fail(c, 409, '候选仍在生成中，请等待全部完成。');
  try {
    selectRaceCandidate(project.id, project.raceId, body.data.candidateId);
  } catch (err) {
    return fail(c, 400, (err as Error).message);
  }
  return c.json({ ok: true });
});

// localStorage sync endpoint used by generated apps (called from an opaque origin).
app.options('/api/storage/:scope', (c) => cors(c.body(null, 204)));
app.post('/api/storage/:scope', async (c) => {
  const scope = c.req.param('scope');
  if (!/^(pv|pub|race):[\w-]{3,40}$/.test(scope)) return cors(c.json({ error: 'bad scope' }, 400));
  const text = await c.req.text();
  if (text.length > 1_000_000) return cors(c.json({ error: 'too large' }, 413));
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return cors(c.json({ error: 'bad json' }, 400));
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return cors(c.json({ error: 'bad data' }, 400));
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) clean[String(k).slice(0, 200)] = String(v);
  if (!scopeExists(scope)) return cors(c.json({ error: 'unknown scope' }, 404));
  db.putStorage(scope, clean);
  return cors(c.json({ ok: true }));
});

function cors(res: Response): Response {
  res.headers.set('Access-Control-Allow-Origin', '*');
  res.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.headers.set('Access-Control-Allow-Headers', 'Content-Type');
  return res;
}

function scopeExists(scope: string): boolean {
  const [kind, id] = scope.split(':');
  if (kind === 'pv') return !!db.getProject(id);
  if (kind === 'pub') return !!db.getProjectBySlug(id);
  return !!db.getCandidateFiles(id);
}

// ---------- generated app hosting ----------

const trailingSlash = (c: Context, prefix: string) => c.redirect(`${prefix}/`, 301);

app.get('/preview/v/:vid', (c) => trailingSlash(c, `/preview/v/${c.req.param('vid')}`));
app.get('/preview/v/:vid/*', (c) => {
  const version = db.getVersion(c.req.param('vid'));
  if (!version) return c.text('Version not found', 404);
  const path = c.req.path.slice(`/preview/v/${c.req.param('vid')}/`.length);
  return serveAppFile({ files: version.files, path, storageScope: `pv:${version.projectId}`, probe: true });
});

app.get('/preview/c/:cid', (c) => trailingSlash(c, `/preview/c/${c.req.param('cid')}`));
app.get('/preview/c/:cid/*', (c) => {
  const data = db.getCandidateFiles(c.req.param('cid'));
  if (!data) return c.text('Candidate not found', 404);
  const path = c.req.path.slice(`/preview/c/${c.req.param('cid')}/`.length);
  return serveAppFile({ files: data.files, path, storageScope: `race:${c.req.param('cid')}`, probe: true });
});

app.get('/p/:slug', (c) => trailingSlash(c, `/p/${c.req.param('slug')}`));
app.get('/p/:slug/*', (c) => {
  const project = db.getProjectBySlug(c.req.param('slug'));
  const version = project?.publishedVersionId ? db.getVersion(project.publishedVersionId) : null;
  if (!project || !version) return c.html(NOT_PUBLISHED, 404);
  const path = c.req.path.slice(`/p/${c.req.param('slug')}/`.length);
  return serveAppFile({ files: version.files, path, storageScope: `pub:${project.publishSlug}`, probe: false });
});

const NOT_PUBLISHED = `<!doctype html><meta charset="utf-8"><title>未发布</title><body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0;color:#52525b"><div style="text-align:center"><h2>这个应用尚未发布或已下线</h2><a href="/">用 Atoms Demo 创建你自己的应用 →</a></div>`;

app.get('/healthz', (c) =>
  c.json({ ok: true, provider: llm.name, replica: replicaEnabled ? { pendingWrites: pendingReplicaWrites() } : null }),
);

// ---------- web client (production build) ----------

if (existsSync(WEB_DIST)) {
  const indexHtml = readFileSync(join(WEB_DIST, 'index.html'), 'utf8');
  app.use('/assets/*', serveStatic({ root: './dist' }));
  app.use('/favicon.svg', serveStatic({ root: './dist' }));
  app.get('*', (c) => c.html(indexHtml));
}

const server = serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`Atoms Demo server on http://localhost:${info.port} (LLM provider: ${llm.name}, smart=${llm.models.smart}, fast=${llm.models.fast})`);
});

// Render (and Ctrl-C locally) send a signal on redeploy/stop: close the self-test
// browser, then exit promptly even if long-lived SSE connections are still open.
let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    server.close();
    void Promise.all([closeSharedBrowser(), flushReplicaWithin(5000)]).finally(() => process.exit(0));
  });
}
