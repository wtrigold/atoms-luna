import type { ChatSession, LlmProvider, SessionOptions, ToolResult, TurnHandlers, TurnResult } from './types.ts';

/**
 * Offline provider for local development and automated tests (LLM_PROVIDER=mock).
 * It streams canned planner text and builds a small working to-do app through the
 * same tool protocol as the real models, so the whole pipeline can be exercised
 * without network access or cost.
 */
export function createMockProvider(): LlmProvider {
  return {
    name: 'mock',
    models: { smart: 'mock-smart', fast: 'mock-fast' },
    createSession: (opts) => new MockSession(opts),
  };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  });

const delay = () => Number(process.env.MOCK_DELAY_MS ?? 15);

class MockSession implements ChatSession {
  private opts: SessionOptions;
  private turn = 0;
  private request = '';
  private hasFiles = false;
  private tested = false;

  constructor(opts: SessionOptions) {
    this.opts = opts;
  }

  private async streamText(text: string, handlers: TurnHandlers) {
    for (const chunk of text.match(/[\s\S]{1,6}/g) ?? []) {
      await sleep(delay(), this.opts.signal);
      handlers.onText?.(chunk);
    }
  }

  async send(input: string | ToolResult[], handlers: TurnHandlers = {}): Promise<TurnResult> {
    const res = await this.turnOnce(input, handlers);
    // Rough estimate (~4 chars per token) so usage tracking can be exercised offline.
    const inChars = typeof input === 'string' ? input.length : input.reduce((n, r) => n + r.content.length, 0);
    const outChars = res.text.length + res.toolCalls.reduce((n, c) => n + JSON.stringify(c.input).length, 0);
    return { ...res, usage: { input: Math.ceil(inChars / 4) + 500, output: Math.ceil(outChars / 4) + 20, cacheRead: 0 } };
  }

  private async turnOnce(input: string | ToolResult[], handlers: TurnHandlers): Promise<TurnResult> {
    this.turn++;
    if (typeof input === 'string') {
      this.request = input;
      this.hasFiles = input.includes('<file path=');
    }
    if (this.opts.tools?.some((t) => t.name === 'propose_plan')) return this.plan(handlers);
    if (!this.opts.tools?.length) {
      const text = `（Mock 模式）针对需求：${extractRequest(this.request).slice(0, 60)}\n\n- 目标：交付一个可用、简洁的 Web 应用\n- 核心功能：新增、完成、删除、筛选条目，数据本地持久化\n- 质量要求：移动端适配、空状态、无控制台报错`;
      await this.streamText(text, handlers);
      return { text, toolCalls: [], stopReason: 'end' };
    }

    if (this.turn === 1) {
      await this.streamText('先搭建页面结构、样式和交互逻辑。', handlers);
      if (this.hasFiles) {
        const call = {
          id: `mock_${Date.now()}`,
          name: 'edit_file',
          input: { path: 'styles.css', old_string: '--accent: #7c3aed;', new_string: '--accent: #0ea5e9;' },
        };
        handlers.onToolStart?.(call.id, call.name);
        return { text: '', toolCalls: [call], stopReason: 'tool_use' };
      }
      const title = extractRequest(this.request).slice(0, 24) || '待办清单';
      const calls = [];
      for (const [path, content] of Object.entries(mockApp(title))) {
        const id = `mock_${path}_${Date.now()}`;
        handlers.onToolStart?.(id, 'write_file');
        for (let i = 400; i < content.length; i += 400) {
          await sleep(delay(), this.opts.signal);
          handlers.onToolInput?.(id, 'write_file', { path, content: content.slice(0, i) });
        }
        calls.push({ id, name: 'write_file', input: { path, content } });
      }
      return { text: '', toolCalls: calls, stopReason: 'tool_use' };
    }

    const results = input as ToolResult[];
    // New apps: exercise the main flow once in the browser before finishing.
    if (!this.hasFiles && !this.tested && this.opts.tools?.some((t) => t.name === 'test_app')) {
      this.tested = true;
      await this.streamText('在浏览器里试一下添加待办。', handlers);
      const call = {
        id: `mock_test_${Date.now()}`,
        name: 'test_app',
        input: { actions: [{ action: 'fill', selector: '#input', value: '自测条目' }, { action: 'press', selector: '#input', value: 'Enter' }] },
      };
      handlers.onToolStart?.(call.id, call.name);
      return { text: '', toolCalls: [call], stopReason: 'tool_use' };
    }
    if (results.some((r) => r.isError) && this.turn < 4) {
      await this.streamText('校验发现问题，正在修复。', handlers);
    }
    const call = {
      id: `mock_finish_${Date.now()}`,
      name: 'finish',
      input: {
        title: this.hasFiles ? '主题色调整为天蓝色' : '待办清单首个版本',
        summary: this.hasFiles ? '- 将主题强调色改为天蓝色' : '- 新增、完成、删除待办\n- 按状态筛选\n- 数据自动持久化',
      },
    };
    handlers.onToolStart?.(call.id, call.name);
    return { text: '', toolCalls: [call], stopReason: 'tool_use' };
  }

  /** Plan mode: ask once, then propose a plan. */
  private async plan(handlers: TurnHandlers): Promise<TurnResult> {
    const asked = this.request.includes('Mike asked:');
    const call = asked
      ? {
          id: `mock_plan_${Date.now()}`,
          name: 'propose_plan',
          input: {
            title: '待办清单 MVP',
            summary: '单页待办应用，数据保存在本地。',
            steps: [
              { title: '页面结构', detail: '标题、输入框、筛选栏和列表' },
              { title: '交互逻辑', detail: '新增、完成、删除和按状态筛选' },
              { title: '持久化', detail: '使用 localStorage 保存数据' },
            ],
          },
        }
      : { id: `mock_q_${Date.now()}`, name: 'ask_questions', input: { questions: ['需要支持多个清单吗？', '需要截止日期吗？'] } };
    await this.streamText(asked ? '根据你的回答整理了方案：' : '开始之前想确认两点：', handlers);
    handlers.onToolStart?.(call.id, call.name);
    return { text: '', toolCalls: [call], stopReason: 'tool_use' };
  }
}

function extractRequest(input: string): string {
  const m = input.match(/<user_request>\s*([\s\S]*?)\s*<\/user_request>/);
  return (m ? m[1] : input).trim().split('\n')[0];
}

function mockApp(title: string): Record<string, string> {
  return {
    'index.html': `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <main class="app">
    <h1>${escapeHtml(title)}</h1>
    <form id="form"><input id="input" placeholder="添加一项…" autocomplete="off" /><button>添加</button></form>
    <nav id="filters"><button data-f="all" class="on">全部</button><button data-f="todo">未完成</button><button data-f="done">已完成</button></nav>
    <ul id="list"></ul>
    <p id="empty">还没有内容，先添加一项吧。</p>
  </main>
  <script src="./app.js"></script>
</body>
</html>
`,
    'styles.css': `:root { --accent: #7c3aed; font-family: system-ui, sans-serif; }
body { margin: 0; background: #f5f5f7; color: #18181b; }
.app { max-width: 520px; margin: 48px auto; padding: 24px; background: #fff; border-radius: 16px; box-shadow: 0 8px 30px rgba(0,0,0,.06); }
h1 { margin: 0 0 16px; font-size: 22px; }
form { display: flex; gap: 8px; }
input { flex: 1; padding: 10px 12px; border: 1px solid #e4e4e7; border-radius: 10px; font-size: 15px; }
button { padding: 10px 14px; border: 0; border-radius: 10px; background: var(--accent); color: #fff; cursor: pointer; }
nav { display: flex; gap: 6px; margin: 16px 0; }
nav button { background: #f4f4f5; color: #3f3f46; padding: 6px 12px; }
nav button.on { background: var(--accent); color: #fff; }
ul { list-style: none; padding: 0; margin: 0; }
li { display: flex; align-items: center; gap: 10px; padding: 10px 4px; border-bottom: 1px solid #f4f4f5; }
li.done span { text-decoration: line-through; color: #a1a1aa; }
li span { flex: 1; }
li .del { background: transparent; color: #a1a1aa; padding: 4px 8px; }
#empty { color: #a1a1aa; text-align: center; }
`,
    'app.js': `const KEY = 'todos';
let todos = JSON.parse(localStorage.getItem(KEY) || '[]');
let filter = 'all';
const $ = (s) => document.querySelector(s);
function save() { localStorage.setItem(KEY, JSON.stringify(todos)); }
function render() {
  const list = $('#list');
  list.innerHTML = '';
  const shown = todos.filter((t) => filter === 'all' || (filter === 'done' ? t.done : !t.done));
  for (const t of shown) {
    const li = document.createElement('li');
    li.className = t.done ? 'done' : '';
    li.innerHTML = '<input type="checkbox"' + (t.done ? ' checked' : '') + ' /><span></span><button class="del">删除</button>';
    li.querySelector('span').textContent = t.text;
    li.querySelector('input').onchange = () => { t.done = !t.done; save(); render(); };
    li.querySelector('.del').onclick = () => { todos = todos.filter((x) => x !== t); save(); render(); };
    list.appendChild(li);
  }
  $('#empty').style.display = shown.length ? 'none' : 'block';
}
$('#form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('#input').value.trim();
  if (!text) return;
  todos.unshift({ text, done: false });
  $('#input').value = '';
  save();
  render();
};
document.querySelectorAll('#filters button').forEach((b) => {
  b.onclick = () => {
    filter = b.dataset.f;
    document.querySelectorAll('#filters button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  };
});
render();
`,
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
