import { z } from 'zod';
import type { LlmProvider, ToolCall, ToolResult } from '../llm/types.ts';
import { addUsage, type Files, type Step, type TokenUsage } from '../../shared/types.ts';
import { ALEX_TOOLS, alexSystem } from './prompts.ts';
import { validateApp } from './validate.ts';
import { formatReport, selfTestAvailable, testApp, type TestAction } from './browser.ts';

const MAX_TURNS = 24;
const MAX_FILES = 40;
const MAX_FILE_BYTES = 400_000;

export interface EngineerHooks {
  /** Steps array changed (mutated in place); caller publishes, throttled. */
  touch: () => void;
  /** A file is being written (partial) or was finalized. */
  onFile?: (path: string, content: string, done: boolean) => void;
  onFileDelete?: (path: string) => void;
  /** Called after every model call with that call's token usage. */
  onUsage?: (usage: TokenUsage) => void;
}

export interface EngineerResult {
  files: Files;
  changed: boolean;
  title: string;
  summary: string;
  appName: string | null;
  stopped: boolean;
  /** Tokens used across all turns (null if the provider reported none). */
  usage: TokenUsage | null;
}

const WriteInput = z.object({ path: z.string().min(1), content: z.string() });
const EditInput = z.object({ path: z.string().min(1), old_string: z.string().min(1), new_string: z.string() });
const PathInput = z.object({ path: z.string().min(1) });
const ReadInput = z.object({
  path: z.string().min(1),
  start_line: z.number().int().positive().optional(),
  end_line: z.number().int().positive().optional(),
});
const SearchInput = z.object({ pattern: z.string().min(1).max(200), regex: z.boolean().optional() });
const TestInput = z.object({
  actions: z
    .array(
      z.object({
        action: z.enum(['click', 'fill', 'press', 'select', 'wait']),
        selector: z.string().max(300).optional(),
        value: z.string().max(500).optional(),
      }),
    )
    .max(15)
    .optional(),
});
const FinishInput = z.object({ title: z.string().min(1), summary: z.string(), app_name: z.string().optional() });

let stepCounter = 0;
const stepId = () => `s${Date.now().toString(36)}${(stepCounter++).toString(36)}`;

export function normalizePath(p: string): string | null {
  const parts = p.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').split('/');
  if (parts.some((s) => s === '..' || s === '' || s.startsWith('.'))) return null;
  const out = parts.join('/');
  return /^[\w\-./ 一-龥]+$/.test(out) && out.length <= 120 ? out : null;
}

const lineCount = (s: string) => (s ? s.split('\n').length : 0);

/**
 * The engineer agent loop: Alex edits a working copy of the files through tools
 * until he calls `finish` and validation passes.
 */
export async function runEngineer(opts: {
  provider: LlmProvider;
  files: Files;
  prompt: string;
  direction?: string;
  signal: AbortSignal;
  steps: Step[];
  hooks: EngineerHooks;
}): Promise<EngineerResult> {
  const { steps, hooks, signal } = opts;
  const original = JSON.stringify(opts.files);
  const working: Files = { ...opts.files };
  const canTest = selfTestAvailable();
  const session = opts.provider.createSession({
    tier: 'smart',
    system: alexSystem(opts.direction),
    tools: ALEX_TOOLS.filter((t) => canTest || t.name !== 'test_app').map((t) =>
      t.name === 'finish'
        ? {
            ...t,
            parameters: {
              ...t.parameters,
              properties: {
                ...t.parameters.properties,
                app_name: { type: 'string', description: 'Short product name of the app (2-8 words), user language.' },
              },
            },
          }
        : t,
    ),
    maxTokens: 32000,
    effort: (process.env.ENGINEER_EFFORT as 'low' | 'medium' | 'high') || 'medium',
    signal,
  });

  let title = '';
  let summary = '';
  let appName: string | null = null;
  let validationRetries = 0;
  let nudged = false;
  let input: string | ToolResult[] = opts.prompt;
  let usage: TokenUsage | null = null;
  const changed = () => JSON.stringify(working) !== original;

  const result = (stopped: boolean): EngineerResult => ({
    files: working,
    changed: changed(),
    title: title || (stopped ? '未完成的修改' : '更新应用'),
    summary,
    appName,
    stopped,
    usage,
  });

  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      let note: Step | null = null;
      const streaming = new Map<string, Step>();

      const res = await session.send(input, {
        onText: (delta) => {
          if (!note) {
            if (!delta.trim()) return;
            note = { id: stepId(), kind: 'note', label: '', status: 'done' };
            steps.push(note);
          }
          note.label += delta;
          hooks.touch();
        },
        onToolStart: (id, name) => {
          note = null;
          if (name !== 'write_file' && name !== 'edit_file') return;
          const step: Step = { id: stepId(), kind: name, label: name === 'write_file' ? '写入文件' : '编辑文件', status: 'running' };
          streaming.set(id, step);
          steps.push(step);
          hooks.touch();
        },
        onToolInput: (id, name, partial) => {
          const step = streaming.get(id);
          if (!step || typeof partial.path !== 'string') return;
          step.path = partial.path;
          if (name === 'write_file' && typeof partial.content === 'string') {
            step.lines = lineCount(partial.content);
            const p = normalizePath(partial.path);
            if (p) hooks.onFile?.(p, partial.content, false);
          }
          hooks.touch();
        },
      });

      if (res.usage) {
        usage = addUsage(usage, res.usage);
        hooks.onUsage?.(res.usage);
      }

      if (res.stopReason === 'refusal') throw new Error('模型拒绝了这个请求，请换一种描述方式。');

      if (!res.toolCalls.length) {
        if (res.stopReason === 'max_tokens') {
          input = '你的输出被截断了。请继续，用工具完成剩余工作，然后调用 finish。';
          continue;
        }
        // The turn must end with `finish` (which validates). Nudge once, then accept.
        if (!nudged) {
          nudged = true;
          input = changed()
            ? 'You have not called finish yet. Call finish now with a short version title and summary; validation runs automatically.'
            : 'Use the tools (write_file / edit_file) to implement the request, then call finish.';
          continue;
        }
        if (res.text.trim() && !summary) summary = res.text.trim().slice(0, 800);
        const problems = validateApp(working);
        steps.push({
          id: stepId(),
          kind: 'validate',
          label: problems.length ? `校验发现 ${problems.length} 个问题` : '校验通过：入口、引用与脚本语法正常',
          status: problems.length ? 'error' : 'done',
          detail: problems.join('\n') || undefined,
        });
        hooks.touch();
        break;
      }

      const truncated = res.stopReason === 'max_tokens';
      const results: ToolResult[] = [];
      let done = false;
      for (const call of res.toolCalls) {
        const step = streaming.get(call.id);
        if (truncated) {
          if (step) Object.assign(step, { status: 'error', detail: '输出被截断' });
          results.push({ id: call.id, isError: true, content: 'Your output hit the token limit and this tool input was truncated. Split large files into smaller write_file calls or use edit_file.' });
          continue;
        }
        const outcome = await executeTool(call, working, step, steps, hooks, signal);
        if (call.name === 'finish' && !outcome.isError) {
          const parsed = FinishInput.safeParse(call.input);
          const problems = validateApp(working);
          const vStep: Step = {
            id: stepId(),
            kind: 'validate',
            label: problems.length ? `校验发现 ${problems.length} 个问题` : '校验通过：入口、引用与脚本语法正常',
            status: problems.length ? 'error' : 'done',
            detail: problems.join('\n') || undefined,
          };
          steps.push(vStep);
          // Static checks passed: load the app in a real browser to catch runtime errors.
          if (!problems.length && canTest) problems.push(...(await runtimeCheck(working, steps, hooks, signal)));
          if (problems.length && validationRetries < 2) {
            validationRetries++;
            results.push({ id: call.id, isError: true, content: `Validation failed. Fix these problems, then call finish again:\n- ${problems.join('\n- ')}` });
          } else {
            if (parsed.success) {
              title = parsed.data.title.trim();
              summary = parsed.data.summary.trim();
              appName = parsed.data.app_name?.trim() || null;
            }
            results.push({ id: call.id, content: 'Done.' });
            done = true;
          }
        } else {
          results.push({ id: call.id, content: outcome.content, isError: outcome.isError });
        }
      }
      hooks.touch();
      if (done) break;
      input = results;
    }
    return result(false);
  } catch (err) {
    if (signal.aborted) {
      for (const s of steps) if (s.status === 'running') s.status = 'error';
      return result(true);
    }
    throw err;
  }
}

/** Runtime check during finish. Infrastructure failures never block a version. */
async function runtimeCheck(files: Files, steps: Step[], hooks: EngineerHooks, signal: AbortSignal): Promise<string[]> {
  const step: Step = { id: stepId(), kind: 'test_app', label: '在浏览器中运行应用', status: 'running' };
  steps.push(step);
  hooks.touch();
  try {
    const r = await testApp(files, [], { signal });
    Object.assign(step, {
      status: r.ok ? 'done' : 'error',
      label: r.ok ? `运行检查通过（${(r.ms / 1000).toFixed(1)}s）` : `运行时发现 ${r.problems.length} 个问题`,
      detail: [...r.problems, ...r.warnings.map((w) => `提示：${w}`)].join('\n') || undefined,
    });
    return r.problems.map((p) => `[runtime] ${p}`);
  } catch (err) {
    if (signal.aborted) throw err;
    Object.assign(step, { status: 'done', label: '运行检查已跳过', detail: (err as Error).message.split('\n')[0] });
    return [];
  } finally {
    hooks.touch();
  }
}

const MAX_SEARCH_RESULTS = 60;

function searchFiles(files: Files, pattern: string, regex: boolean): string {
  let re: RegExp;
  try {
    re = regex ? new RegExp(pattern, 'i') : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  } catch (e) {
    throw new Error(`Invalid regular expression: ${(e as Error).message}`);
  }
  const out: string[] = [];
  let total = 0;
  for (const [path, content] of Object.entries(files)) {
    content.split('\n').forEach((line, i) => {
      if (!re.test(line)) return;
      total++;
      if (out.length < MAX_SEARCH_RESULTS) out.push(`${path}:${i + 1}: ${line.trim().slice(0, 200)}`);
    });
  }
  if (!total) return 'No matches.';
  return `${out.join('\n')}${total > out.length ? `\n… ${total - out.length} more matches` : ''}`;
}

async function executeTool(
  call: ToolCall,
  files: Files,
  streamingStep: Step | undefined,
  steps: Step[],
  hooks: EngineerHooks,
  signal: AbortSignal,
): Promise<{ content: string; isError?: boolean }> {
  const fail = (msg: string, step?: Step) => {
    if (step) Object.assign(step, { status: 'error', detail: msg });
    return { content: msg, isError: true };
  };
  const newStep = (kind: Step['kind'], label: string, path?: string): Step => {
    const s: Step = { id: stepId(), kind, label, path, status: 'done' };
    steps.push(s);
    return s;
  };

  switch (call.name) {
    case 'write_file': {
      const step = streamingStep ?? newStep('write_file', '写入文件');
      const parsed = WriteInput.safeParse(call.input);
      if (!parsed.success) return fail(`Invalid input for write_file: ${parsed.error.issues[0]?.message}. Raw: ${call.rawInput?.slice(0, 200)}`, step);
      const path = normalizePath(parsed.data.path);
      if (!path) return fail(`Invalid path "${parsed.data.path}". Use a simple relative path like "app.js".`, step);
      if (!(path in files) && Object.keys(files).length >= MAX_FILES) return fail(`Too many files (max ${MAX_FILES}).`, step);
      if (parsed.data.content.length > MAX_FILE_BYTES) return fail('File too large; split it into smaller modules.', step);
      const existed = path in files;
      files[path] = parsed.data.content;
      Object.assign(step, {
        path,
        status: 'done',
        lines: lineCount(parsed.data.content),
        label: existed ? '重写文件' : '创建文件',
      });
      hooks.onFile?.(path, parsed.data.content, true);
      return { content: `Wrote ${path} (${lineCount(parsed.data.content)} lines).` };
    }
    case 'edit_file': {
      const step = streamingStep ?? newStep('edit_file', '编辑文件');
      const parsed = EditInput.safeParse(call.input);
      if (!parsed.success) return fail(`Invalid input for edit_file: ${parsed.error.issues[0]?.message}`, step);
      const path = normalizePath(parsed.data.path);
      if (!path || !(path in files)) return fail(`File "${parsed.data.path}" does not exist. Existing files: ${Object.keys(files).join(', ')}`, step);
      const current = files[path];
      const first = current.indexOf(parsed.data.old_string);
      if (first < 0) return fail(`old_string not found in ${path}. Use read_file to get the exact current contents.`, step);
      if (current.indexOf(parsed.data.old_string, first + 1) >= 0)
        return fail(`old_string occurs more than once in ${path}; include more surrounding context to make it unique.`, step);
      files[path] = current.slice(0, first) + parsed.data.new_string + current.slice(first + parsed.data.old_string.length);
      const delta = lineCount(parsed.data.new_string) - lineCount(parsed.data.old_string);
      Object.assign(step, { path, status: 'done', label: '编辑文件', detail: `${delta >= 0 ? '+' : ''}${delta} 行`, lines: lineCount(files[path]) });
      hooks.onFile?.(path, files[path], true);
      return { content: `Edited ${path}.` };
    }
    case 'read_file': {
      const parsed = ReadInput.safeParse(call.input);
      const path = parsed.success ? normalizePath(parsed.data.path) : null;
      const step = newStep('read_file', '读取文件', path ?? undefined);
      if (!path || !(path in files)) return fail(`File not found. Existing files: ${Object.keys(files).join(', ') || '(none)'}`, step);
      const { start_line, end_line } = parsed.data!;
      if (!start_line && !end_line) return { content: files[path] };
      const lines = files[path].split('\n');
      const from = Math.max(1, start_line ?? 1);
      const to = Math.min(lines.length, end_line ?? lines.length);
      step.detail = `第 ${from}-${to} 行`;
      return { content: `(lines ${from}-${to} of ${lines.length})\n${lines.slice(from - 1, to).join('\n')}` };
    }
    case 'search_files': {
      const parsed = SearchInput.safeParse(call.input);
      const step = newStep('search_files', '搜索代码');
      if (!parsed.success) return fail('search_files requires "pattern".', step);
      step.detail = parsed.data.pattern;
      try {
        return { content: searchFiles(files, parsed.data.pattern, !!parsed.data.regex) };
      } catch (e) {
        return fail((e as Error).message, step);
      }
    }
    case 'test_app': {
      const parsed = TestInput.safeParse(call.input ?? {});
      const actions: TestAction[] = parsed.success ? (parsed.data.actions ?? []) : [];
      const step = newStep('test_app', actions.length ? `自测：执行 ${actions.length} 步操作` : '自测：运行应用');
      step.status = 'running';
      hooks.touch();
      if (!parsed.success) return fail(`Invalid input for test_app: ${parsed.error.issues[0]?.message}`, step);
      try {
        const r = await testApp(files, actions, { signal });
        const failedAction = r.actions.find((a) => a.includes('→ 失败'));
        Object.assign(step, {
          status: r.ok && !failedAction ? 'done' : 'error',
          detail: [...r.problems, ...(failedAction ? [failedAction] : []), ...r.warnings.map((w) => `提示：${w}`)].join('\n') || undefined,
        });
        return { content: formatReport(r) };
      } catch (e) {
        if (signal.aborted) throw e;
        return fail(`test_app is unavailable right now: ${(e as Error).message.split('\n')[0]}`, step);
      }
    }
    case 'delete_file': {
      const parsed = PathInput.safeParse(call.input);
      const path = parsed.success ? normalizePath(parsed.data.path) : null;
      const step = newStep('delete_file', '删除文件', path ?? undefined);
      if (!path || !(path in files)) return fail('File not found.', step);
      delete files[path];
      hooks.onFileDelete?.(path);
      return { content: `Deleted ${path}.` };
    }
    case 'finish': {
      const parsed = FinishInput.safeParse(call.input);
      if (!parsed.success) return { content: 'finish requires "title" and "summary".', isError: true };
      newStep('finish', '提交版本');
      return { content: 'ok' };
    }
    default:
      return { content: `Unknown tool ${call.name}`, isError: true };
  }
}
