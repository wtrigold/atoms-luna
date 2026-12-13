import { llm as platformLlm, raceModels, withSmartModel } from '../llm/index.ts';
import type { LlmProvider } from '../llm/types.ts';
import * as db from '../db.ts';
import { endRun, persistNow, persistSoon, publish, setLiveFiles, startRun, type RunState } from '../bus.ts';
import { z } from 'zod';
import { addUsage, type AgentId, type Files, type Message, type MessageKind, type Mode, type Plan, type Race, type RaceBy, type SelectedElement, type Step, type TokenUsage } from '../../shared/types.ts';
import { BOB_SYSTEM, EMMA_SYSTEM, MIKE_PLAN_SYSTEM, MIKE_PLAN_TOOLS, MIKE_SYSTEM, RACE_DIRECTIONS } from './prompts.ts';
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

/** Attribute one model call's tokens to a message (if any) and the project total. */
function recordUsage(run: RunState, provider: LlmProvider, message: Message | null, usage: TokenUsage | undefined) {
  if (!usage) return;
  if (message) {
    message.meta.usage = addUsage(message.meta.usage, usage);
    message.meta.ownKey = !!provider.ownKey;
  }
  const project = db.addProjectUsage(run.projectId, usage);
  if (project) publish(run.projectId, { type: 'project', project });
}

const fence = (tag: string, body: string) => `<${tag}>\n${body}\n</${tag}>`;

/** Characters of file content placed directly in the prompt; the rest is read on demand. */
const FILE_CONTEXT_BUDGET = Number(process.env.FILE_CONTEXT_BUDGET || 60_000);

/**
 * Small apps go into the prompt whole (one turn, no extra reads). Larger ones get
 * the entry file and the smallest files up to the budget, plus an index of the rest
 * for the engineer to pull in with search_files / read_file.
 */
export function filesBlock(files: Files, budget = FILE_CONTEXT_BUDGET): string {
  const entries = Object.entries(files);
  if (!entries.length) return '';
  const ordered = entries.sort(([a, x], [b, y]) => (a === 'index.html' ? -1 : b === 'index.html' ? 1 : x.length - y.length));
  const included: [string, string][] = [];
  const omitted: [string, string][] = [];
  let used = 0;
  for (const [p, c] of ordered) {
    if (used + c.length <= budget || (p === 'index.html' && c.length <= budget)) {
      included.push([p, c]);
      used += c.length;
    } else omitted.push([p, c]);
  }
  const body = included.map(([p, c]) => `<file path="${p}">\n${c}\n</file>`).join('\n');
  if (!omitted.length) return fence('current_files', body);
  const index = omitted.map(([p, c]) => `- ${p} (${c.split('\n').length} lines)`).join('\n');
  return `${fence('current_files', body)}\n\n${fence(
    'other_files',
    `These files exist but are not shown, to save context. Use search_files / read_file (with line ranges) to look at the parts you need before editing them.\n${index}`,
  )}`;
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

function elementBlock(el: SelectedElement): string {
  return fence(
    'selected_element',
    [
      'The user clicked this element in the live preview. Apply the request to this element specifically (adjust surrounding code only as needed).',
      `CSS path: ${el.selector}`,
      el.text ? `Visible text: ${el.text}` : '',
      `HTML: ${el.html}`,
    ]
      .filter(Boolean)
      .join('\n'),
  );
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
    const res = await session.send(input, {
      onText: (delta) => {
        message.content += delta;
        publish(run.projectId, { type: 'delta', messageId: message.id, text: delta });
        persistSoon(message);
      },
    });
    recordUsage(run, provider, message, res.usage);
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
  /** Element the user picked in the preview; the change should target it. */
  element?: SelectedElement;
  /** Plan approved in plan mode; replaces Mike's brief. */
  plan?: Plan;
  /** Requirements gathered during planning (used instead of the approval message text). */
  requestOverride?: string;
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

async function runTask(run: RunState, { projectId, userMessage, mode, runtimeErrors, element, plan, requestOverride, provider = platformLlm }: TaskInput): Promise<void> {
  const project = db.getProject(projectId)!;
  const files = db.getCurrentFiles(project);
  const isNew = Object.keys(files).length === 0;
  const request = requestOverride ?? userMessage.content;
  const docs: string[] = plan ? [fence('approved_plan', planText(plan))] : [];
  let alexMsg: Message | null = null;

  try {
    if (mode === 'team' && plan) {
      // The approved plan already is Mike's brief; Emma and Bob still detail a new app.
      if (isNew) {
        const prd = await runPlanner(provider, run, 'emma', 'prd', EMMA_SYSTEM, `${fence('user_request', request)}\n\n${docs.join('\n\n')}`, 'bob');
        docs.push(fence('prd', prd));
        const design = await runPlanner(provider, run, 'bob', 'design', BOB_SYSTEM, `${fence('user_request', request)}\n\n${docs.join('\n\n')}`, 'alex');
        docs.push(fence('technical_design', design));
      }
    } else if (mode === 'team') {
      const ctx = [
        fence('user_request', request),
        historyBlock(projectId, userMessage.id),
        isNew ? '' : `The app already exists with files: ${Object.keys(files).join(', ')}. This is a change request.`,
        element ? elementBlock(element) : '',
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
      element ? elementBlock(element) : '',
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
        onUsage: (u) => {
          recordUsage(run, provider, msg, u);
          touch();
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

// ---------- plan mode ----------

const PlanInput = z.object({
  title: z.string().min(1),
  summary: z.string(),
  steps: z.array(z.object({ title: z.string(), detail: z.string() })).min(1).max(12),
});
const QuestionsInput = z.object({ questions: z.array(z.string().min(1)).min(1).max(5) });

function planText(plan: Pick<Plan, 'title' | 'summary' | 'steps'>): string {
  return `${plan.title}\n${plan.summary}\n${plan.steps.map((s, i) => `${i + 1}. ${s.title}: ${s.detail}`).join('\n')}`;
}

/** Messages since the last build / approval form the current planning thread. */
function planningThread(projectId: string): { transcript: string; requirements: string } {
  const msgs = db.listMessages(projectId);
  let start = 0;
  msgs.forEach((m, i) => {
    if ((m.role === 'agent' && (m.kind === 'build' || m.kind === 'race')) || m.meta.planId) start = i + 1;
  });
  const lines: string[] = [];
  const requirements: string[] = [];
  for (const m of msgs.slice(start)) {
    if (m.role === 'user') {
      lines.push(`User: ${m.content}`);
      requirements.push(m.content);
    } else if (m.kind === 'questions' && m.meta.questions) {
      lines.push(`Mike asked: ${m.meta.questions.join(' / ')}`);
    } else if (m.kind === 'plan' && m.meta.plan) {
      lines.push(`Mike proposed plan [${m.meta.plan.status}]:\n${planText(m.meta.plan)}`);
    }
  }
  return { transcript: lines.join('\n'), requirements: requirements.join('\n') };
}

export function startPlanning(projectId: string, provider: LlmProvider = platformLlm): void {
  const run = startRun(projectId);
  setStatus(projectId, 'running');
  void runPlanning(run, provider).finally(() => {
    endRun(projectId);
    setStatus(projectId, 'idle');
  });
}

async function runPlanning(run: RunState, provider: LlmProvider): Promise<void> {
  const { projectId } = run;
  const project = db.getProject(projectId)!;
  const files = Object.keys(db.getCurrentFiles(project));
  const message = agentMessage(run, 'mike', 'text', '', { model: provider.models.fast });
  const session = provider.createSession({
    tier: 'fast',
    system: MIKE_PLAN_SYSTEM,
    tools: MIKE_PLAN_TOOLS,
    maxTokens: 6000,
    effort: 'low',
    signal: run.controller.signal,
  });
  const { transcript } = planningThread(projectId);
  const prompt = [
    files.length ? `The app already exists (files: ${files.join(', ')}); the plan is for a change to it.` : 'This is a new app.',
    fence('planning_thread', transcript),
  ].join('\n\n');

  try {
    const res = await session.send(prompt, {
      onText: (delta) => {
        message.content += delta;
        publish(projectId, { type: 'delta', messageId: message.id, text: delta });
        persistSoon(message);
      },
    });
    recordUsage(run, provider, message, res.usage);
    message.content = message.content.trim();
    const call = res.toolCalls.find((c) => c.name === 'propose_plan' || c.name === 'ask_questions');
    const plan = call?.name === 'propose_plan' ? PlanInput.safeParse(call.input) : null;
    const questions = call?.name === 'ask_questions' ? QuestionsInput.safeParse(call.input) : null;
    if (plan?.success) {
      for (const m of db.listMessages(projectId)) {
        if (m.kind === 'plan' && m.meta.plan?.status === 'pending') {
          m.meta.plan.status = 'superseded';
          db.saveMessage(m);
          publish(projectId, { type: 'message', message: m });
        }
      }
      message.kind = 'plan';
      message.meta.plan = { ...plan.data, status: 'pending' };
      if (!message.content) message.content = '方案已经整理好，请确认：';
    } else if (questions?.success) {
      message.kind = 'questions';
      message.meta.questions = questions.data.questions;
      if (!message.content) message.content = '开始规划前，我想先确认几件事：';
    } else if (!message.content) {
      throw new Error('Mike 没有给出方案，请换一种描述再试。');
    }
    finishMessage(run, message);
  } catch (err) {
    finishMessage(run, message, run.controller.signal.aborted ? 'stopped' : 'error');
    if (!run.controller.signal.aborted) systemMessage(projectId, `规划失败：${describeError(err)}`, {}, 'error');
  }
}

export function approvePlan(projectId: string, planMessageId: string, mode: Mode, provider?: LlmProvider): void {
  const planMsg = db.getMessage(planMessageId);
  const plan = planMsg?.meta.plan;
  if (!planMsg || planMsg.projectId !== projectId || !plan) throw new Error('方案不存在');
  if (plan.status !== 'pending') throw new Error('这个方案已经处理过了');
  const { requirements } = planningThread(projectId);
  plan.status = 'approved';
  db.saveMessage(planMsg);
  publish(projectId, { type: 'message', message: planMsg });
  const userMessage = db.insertMessage({
    projectId,
    role: 'user',
    agent: null,
    kind: 'text',
    content: `批准方案：${plan.title}`,
    meta: { planId: planMessageId },
    status: 'done',
  });
  publish(projectId, { type: 'message', message: userMessage });
  db.updateProject(projectId, { mode });
  startTask({ projectId, userMessage, mode, provider, plan, requestOverride: requirements || plan.summary });
}

export function declinePlan(projectId: string, planMessageId: string): void {
  const planMsg = db.getMessage(planMessageId);
  const plan = planMsg?.meta.plan;
  if (!planMsg || planMsg.projectId !== projectId || !plan) throw new Error('方案不存在');
  if (plan.status !== 'pending') throw new Error('这个方案已经处理过了');
  plan.status = 'declined';
  db.saveMessage(planMsg);
  publish(projectId, { type: 'message', message: planMsg });
  systemMessage(projectId, `已拒绝方案「${plan.title}」。可以继续描述你的想法，Mike 会重新规划。`);
}

// ---------- race mode ----------

export function startRace(
  projectId: string,
  request: string,
  count: number,
  provider: LlmProvider = platformLlm,
  by: RaceBy = 'direction',
): Race {
  const n = Math.max(2, Math.min(count, 3));
  const race = db.createRace(
    projectId,
    by === 'model'
      ? raceModels(provider)
          .slice(0, n)
          .map((model, i) => ({ label: `候选 ${'ABC'[i]}`, direction: `同一份需求，由 ${model} 独立实现`, model }))
      : RACE_DIRECTIONS.slice(0, n),
  );
  db.updateProject(projectId, { raceId: race.id });
  const run = startRun(projectId);
  setStatus(projectId, 'racing');

  const mike = agentMessage(
    run,
    'mike',
    'race',
    `已开启 **Race Mode**：${race.candidates.length} 位工程师将基于同一份需求、${by === 'model' ? '使用不同的模型' : '不同的设计方向'}并行开发。全部完成后，可以在右侧并排预览，选出你最满意的一个继续迭代。\n\n${race.candidates
      .map((c) => (c.model ? `- **${c.label}**：\`${c.model}\`` : `- **${c.label}**：${c.direction}`))
      .join('\n')}`,
    { raceId: race.id },
  );
  finishMessage(run, mike);

  const publishRace = throttle(() => publish(projectId, { type: 'race', race: db.getRace(race.id)! }), 250);
  const prompt = `${fence('user_request', request)}\n\nBuild the complete app now.`;

  const jobs = race.candidates.map(async (c) => {
    const steps: Step[] = [];
    let usage: TokenUsage | null = null;
    const save = throttle(() => {
      db.updateCandidate(c.id, { steps, usage });
      publishRace();
    }, 300);
    try {
      const result = await runEngineer({
        provider: c.model ? withSmartModel(provider, c.model) : provider,
        files: {},
        prompt,
        direction: c.model ? undefined : c.direction,
        signal: run.controller.signal,
        steps,
        hooks: {
          touch: save,
          onUsage: (u) => {
            usage = addUsage(usage, u);
            recordUsage(run, provider, null, u);
            save();
          },
        },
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
