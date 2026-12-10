import { llm as platformLlm } from '../llm/index.ts';
import type { LlmProvider } from '../llm/types.ts';
import * as db from '../db.ts';
import { endRun, persistNow, persistSoon, publish, setLiveFiles, startRun, type RunState } from '../bus.ts';
import type { AgentId, Files, Message, MessageKind, Mode, Race, Step } from '../../shared/types.ts';
import { BOB_SYSTEM, EMMA_SYSTEM, MIKE_SYSTEM, RACE_DIRECTIONS } from './prompts.ts';
import { runEngineer } from './engineer.ts';

// ---------- helpers ----------

function throttle(fn: () => void, ms: number) {
  let timer: NodeJS.Timeout | null = null;
  let last = 0;
  const wrapped = () => {
    const wait = ms - (Date.now() - last);
    if (wait <= 0) {
      last = Date.now();
      fn();
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        last = Date.now();
        fn();
      }, wait);
    }
  };
  wrapped.flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    last = Date.now();
    fn();
  };
  return wrapped;
}

function agentMessage(run: RunState, agent: AgentId, kind: MessageKind, content = '', meta: Message['meta'] = {}): Message {
  const message = db.insertMessage({
    projectId: run.projectId,
    role: 'agent',
    agent,
    kind,
    content,
    meta,
    status: 'streaming',
  });
  run.messages.set(message.id, message);
  publish(run.projectId, { type: 'message', message });
  return message;
}

function finishMessage(run: RunState, message: Message, status: Message['status'] = 'done') {
  message.status = status;
  persistNow(message);
  run.messages.delete(message.id);
  publish(run.projectId, { type: 'message', message });
}

export function systemMessage(projectId: string, content: string, meta: Message['meta'] = {}, kind: MessageKind = 'system'): Message {
  const message = db.insertMessage({ projectId, role: 'system', agent: null, kind, content, meta, status: 'done' });
  publish(projectId, { type: 'message', message });
  return message;
}

function setStatus(projectId: string, status: 'idle' | 'running' | 'racing') {
  publish(projectId, { type: 'project', project: db.updateProject(projectId, { status }) });
}

const fence = (tag: string, body: string) => `<${tag}>\n${body}\n</${tag}>`;

function filesBlock(files: Files): string {
  const entries = Object.entries(files);
  if (!entries.length) return '';
  return fence(
    'current_files',
    entries.map(([p, c]) => `<file path="${p}">\n${c}\n</file>`).join('\n'),
  );
}

function historyBlock(projectId: string, excludeMessageId: string): string {
  const msgs = db.listMessages(projectId).filter((m) => m.id !== excludeMessageId);
  const lines: string[] = [];
  for (const m of msgs) {
    if (m.role === 'user') lines.push(`User: ${m.content.slice(0, 400)}`);
    else if (m.kind === 'build' && m.meta.versionNumber) lines.push(`→ Version ${m.meta.versionNumber}: ${m.meta.versionTitle}`);
  }
  return lines.length ? fence('conversation_history', lines.slice(-12).join('\n')) : '';
}

// ---------- planner agents (Mike / Emma / Bob) ----------

async function runPlanner(
  provider: LlmProvider,
  run: RunState,
  agent: AgentId,
  kind: MessageKind,
  system: string,
  input: string,
  handoff: AgentId,
): Promise<string> {
  const message = agentMessage(run, agent, kind, '', { handoff, model: provider.models.fast });
  const session = provider.createSession({ tier: 'fast', system, maxTokens: 4000, effort: 'low', signal: run.controller.signal });
  try {
    await session.send(input, {
      onText: (delta) => {
        message.content += delta;
        publish(run.projectId, { type: 'delta', messageId: message.id, text: delta });
        persistSoon(message);
      },
    });
    message.content = message.content.trim();
    finishMessage(run, message);
    return message.content;
  } catch (err) {
    finishMessage(run, message, run.controller.signal.aborted ? 'stopped' : 'error');
    throw err;
  }
}

// ---------- main task (engineer or team mode) ----------

export interface TaskInput {
  projectId: string;
  userMessage: Message;
  mode: Mode;
  runtimeErrors?: string[];
  /** Visitor-supplied provider (bring your own key); defaults to the platform's. */
  provider?: LlmProvider;
}

export function startTask(input: TaskInput): void {
  const run = startRun(input.projectId);
  setStatus(input.projectId, 'running');
  void runTask(run, input).finally(() => {
    endRun(input.projectId);
    publish(input.projectId, { type: 'live_end' });
    setStatus(input.projectId, 'idle');
  });
}

async function runTask(run: RunState, { projectId, userMessage, mode, runtimeErrors, provider = platformLlm }: TaskInput): Promise<void> {
  const project = db.getProject(projectId)!;
  const files = db.getCurrentFiles(project);
  const isNew = Object.keys(files).length === 0;
  const request = userMessage.content;
  const docs: string[] = [];
  let alexMsg: Message | null = null;

  try {
    if (mode === 'team') {
      const ctx = [
        fence('user_request', request),
        historyBlock(projectId, userMessage.id),
        isNew ? '' : `The app already exists with files: ${Object.keys(files).join(', ')}. This is a change request.`,
      ]
        .filter(Boolean)
        .join('\n\n');
      const brief = await runPlanner(provider, run, 'mike', 'brief', MIKE_SYSTEM, ctx, isNew ? 'emma' : 'alex');
      docs.push(fence('team_brief', brief));
      if (isNew) {
        const prd = await runPlanner(provider, run, 'emma', 'prd', EMMA_SYSTEM, `${fence('user_request', request)}\n\n${docs.join('\n\n')}`, 'bob');
        docs.push(fence('prd', prd));
        const design = await runPlanner(provider, run, 'bob', 'design', BOB_SYSTEM, `${fence('user_request', request)}\n\n${docs.join('\n\n')}`, 'alex');
        docs.push(fence('technical_design', design));
      }
    }

    const steps: Step[] = [];
    const msg = (alexMsg = agentMessage(run, 'alex', 'build', '', { steps, model: provider.models.smart }));
    const touch = throttle(() => {
      publish(projectId, { type: 'message', message: msg });
      persistSoon(msg);
    }, 150);
    setLiveFiles(run, files);

    const prompt = [
      fence('user_request', request),
      historyBlock(projectId, userMessage.id),
      ...docs,
      runtimeErrors?.length ? fence('runtime_errors', runtimeErrors.join('\n')) : '',
      filesBlock(files),
      isNew
        ? 'Build the complete app now.'
        : runtimeErrors?.length
          ? 'The preview reported the runtime errors above. Find the root cause in the current files and fix it.'
          : 'Apply the requested change to the current app.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const result = await runEngineer({
      provider,
      files,
      prompt,
      signal: run.controller.signal,
      steps,
      hooks: {
        touch,
        onFile: (path, content, done) => {
          if (run.live) {
            run.live.files[path] = content;
            run.live.writingPath = done ? null : path;
          }
          publish(projectId, { type: 'file', path, content, done });
        },
        onFileDelete: (path) => {
          if (run.live) delete run.live.files[path];
          publish(projectId, { type: 'file_delete', path });
        },
      },
    });
    touch.flush();

    if (result.changed && result.files['index.html']) {
      const version = db.createVersion({
        projectId,
        title: result.stopped ? `（已停止）${result.title}` : result.title,
        summary: result.summary,
        source: 'agent',
        files: result.files,
        messageId: msg.id,
      });
      msg.meta.versionId = version.id;
      msg.meta.versionNumber = version.number;
      msg.meta.versionTitle = version.title;
      const { files: vFiles, ...info } = version;
      publish(projectId, { type: 'version', version: info, files: vFiles });
      if (isNew && result.appName) {
        publish(projectId, { type: 'project', project: db.updateProject(projectId, { title: result.appName.slice(0, 40) }) });
      }
    }
    msg.content = result.stopped
      ? '任务已停止，已完成的部分已保存。补充说明后可以继续。'
      : result.summary || (result.changed ? '已完成修改。' : '这次没有需要修改的内容。');
    finishMessage(run, msg, result.stopped ? 'stopped' : 'done');
  } catch (err) {
    if (alexMsg) finishMessage(run, alexMsg, run.controller.signal.aborted ? 'stopped' : 'error');
    if (run.controller.signal.aborted) {
      systemMessage(projectId, '任务已停止。');
      return;
    }
    console.error('[task] failed', err);
    systemMessage(projectId, `任务失败：${describeError(err)}`, {}, 'error');
  }
}

export function describeError(err: unknown): string {
  const e = err as { status?: number; message?: string };
  if (e?.status === 401) return '模型服务鉴权失败，请检查 API Key 配置。';
  if (e?.status === 429) return '模型服务繁忙（限流），请稍后重试。';
  if (e?.status && e.status >= 500) return '模型服务暂时不可用，请稍后重试。';
  return (e?.message || String(err)).slice(0, 300);
}

// ---------- race mode ----------

export function startRace(projectId: string, request: string, count: number, provider: LlmProvider = platformLlm): Race {
  const directions = RACE_DIRECTIONS.slice(0, Math.max(2, Math.min(count, RACE_DIRECTIONS.length)));
  const race = db.createRace(projectId, directions);
  db.updateProject(projectId, { raceId: race.id });
  const run = startRun(projectId);
  setStatus(projectId, 'racing');

  const mike = agentMessage(
    run,
    'mike',
    'race',
    `已开启 **Race Mode**：${race.candidates.length} 位工程师将基于同一份需求、不同的设计方向并行开发。全部完成后，可以在右侧并排预览，选出你最满意的一个继续迭代。\n\n${race.candidates
      .map((c) => `- **${c.label}**：${c.direction}`)
      .join('\n')}`,
    { raceId: race.id },
  );
  finishMessage(run, mike);

  const publishRace = throttle(() => publish(projectId, { type: 'race', race: db.getRace(race.id)! }), 250);
  const prompt = `${fence('user_request', request)}\n\nBuild the complete app now.`;

  const jobs = race.candidates.map(async (c) => {
    const steps: Step[] = [];
    const save = throttle(() => {
      db.updateCandidate(c.id, { steps });
      publishRace();
    }, 300);
    try {
      const result = await runEngineer({
        provider,
        files: {},
        prompt,
        direction: c.direction,
        signal: run.controller.signal,
        steps,
        hooks: { touch: save },
      });
      save.flush();
      const ok = !result.stopped && !!result.files['index.html'];
      db.updateCandidate(c.id, {
        status: result.stopped ? 'stopped' : ok ? 'done' : 'error',
        title: result.appName || result.title,
        summary: result.summary,
        files: result.files,
        error: ok || result.stopped ? null : '没有生成可运行的应用',
      });
    } catch (err) {
      save.flush();
      db.updateCandidate(c.id, { status: 'error', error: describeError(err) });
    }
    publishRace.flush();
  });

  void Promise.allSettled(jobs).then(() => {
    db.updateRace(race.id, { status: 'done' });
    const final = db.getRace(race.id)!;
    publish(projectId, { type: 'race', race: final });
    endRun(projectId);
    const anyDone = final.candidates.some((c) => c.status === 'done');
    if (!anyDone) {
      systemMessage(projectId, 'Race 中所有候选都未能完成，请调整需求后重试。', {}, 'error');
      setStatus(projectId, 'idle');
    } else {
      setStatus(projectId, 'racing');
    }
  });

  return db.getRace(race.id)!;
}

export function selectRaceCandidate(projectId: string, raceId: string, candidateId: string): void {
  const race = db.getRace(raceId);
  const candidate = race?.candidates.find((c) => c.id === candidateId);
  if (!race || race.projectId !== projectId || !candidate) throw new Error('候选不存在');
  if (race.status === 'selected') throw new Error('已经选择过候选了');
  if (candidate.status !== 'done') throw new Error('该候选尚未完成');
  const data = db.getCandidateFiles(candidateId)!;
  db.updateRace(raceId, { status: 'selected', selectedCandidateId: candidateId });
  const version = db.createVersion({
    projectId,
    title: `${candidate.label}：${candidate.title || '首个版本'}`,
    summary: candidate.summary,
    source: 'race',
    files: data.files,
    messageId: null,
  });
  const { files, ...info } = version;
  publish(projectId, { type: 'version', version: info, files });
  if (candidate.title) db.updateProject(projectId, { title: candidate.title.slice(0, 40) });
  publish(projectId, { type: 'race', race: db.getRace(raceId)! });
  systemMessage(projectId, `你选择了 **${candidate.label}**（${candidate.direction.split(' — ')[0]}）作为 Version ${version.number}，接下来可以继续对话迭代。`, {
    versionId: version.id,
    versionNumber: version.number,
    versionTitle: version.title,
  });
  setStatus(projectId, 'idle');
}
