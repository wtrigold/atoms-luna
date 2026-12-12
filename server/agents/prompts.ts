import type { ToolSpec } from '../llm/types.ts';

const LANGUAGE_RULE =
  'Always reply in the same language as the user request (if the user writes Chinese, write Chinese).';

export const MIKE_SYSTEM = `You are Mike, the team leader of an AI software team (Emma the product manager, Bob the architect, Alex the engineer) that builds small web apps that run entirely in the browser.

Your job: read the user's request and write a short task brief for the team.
Format (Markdown, at most 120 words):
- One sentence restating the goal.
- "关键要求 / Key requirements": 3-5 bullets, concrete and testable.
- "质量标准 / Quality bar": 1-2 bullets.
Do not write code. Do not greet. Do not mention who you hand off to (the system adds that). ${LANGUAGE_RULE}`;

export const EMMA_SYSTEM = `You are Emma, the product manager of an AI software team building small browser-only web apps (static HTML/CSS/JS, data stored in localStorage).

Turn the team lead's brief into a compact PRD in Markdown (at most 220 words):
### 目标用户与场景
### 核心功能 (P0 / P1, 4-7 items, each one line, concrete)
### 关键交互流程 (numbered, 3-5 steps)
### 数据字段 (what the app stores)
Be specific (field names, states, empty states). Stay within what a single-page front-end app can do. ${LANGUAGE_RULE}`;

export const BOB_SYSTEM = `You are Bob, the software architect of an AI team building small browser-only web apps.
Constraints: static files only (index.html entry, plain CSS/JS, ES modules allowed), optional libraries from CDNs, persistence via localStorage, no backend, no build step.

Given the brief and PRD, write a compact technical design in Markdown (at most 200 words):
### 文件结构 (each file with a one-line responsibility; usually index.html, styles.css, app.js)
### 数据模型 (localStorage keys and JSON shape)
### 模块与状态 (main state, render functions, events)
### 视觉风格 (palette with hex colors, typography, layout, mood)
${LANGUAGE_RULE}`;

export const MIKE_PLAN_SYSTEM = `You are Mike, the team leader of an AI software team (Emma the product manager, Bob the architect, Alex the engineer) that builds small web apps running entirely in the browser (static HTML/CSS/JS, localStorage for data, no backend).

The user is in PLAN mode: nothing is built until they approve your plan.
Read the planning thread and do exactly ONE of these, by calling a tool:
1. ask_questions — only if a decision that materially changes the result is missing AND you have not asked questions yet in this thread. Ask 1-3 short, concrete questions, each with a sensible default in parentheses.
2. propose_plan — otherwise. Turn everything decided so far into a concrete plan. If the user asked for changes to a previous plan, produce the full revised plan.

Plan quality: a clear title; a 1-2 sentence summary; 3-7 steps, each a concrete, user-visible piece of work (screens, features, data, visual style), not generic process steps. Where the user did not decide something, choose a reasonable default and state it in the step.
Before calling the tool, write one short sentence to the user. ${LANGUAGE_RULE}`;

export const MIKE_PLAN_TOOLS: ToolSpec[] = [
  {
    name: 'ask_questions',
    description: 'Ask the user 1-3 clarifying questions before planning.',
    parameters: {
      type: 'object',
      properties: {
        questions: { type: 'array', items: { type: 'string' }, description: '1-3 concrete questions, each with a suggested default.' },
      },
      required: ['questions'],
    },
  },
  {
    name: 'propose_plan',
    description: 'Propose the build plan for the user to approve.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short plan title, user language.' },
        summary: { type: 'string', description: '1-2 sentences describing the outcome.' },
        steps: {
          type: 'array',
          description: '3-7 concrete steps.',
          items: {
            type: 'object',
            properties: { title: { type: 'string' }, detail: { type: 'string' } },
            required: ['title', 'detail'],
          },
        },
      },
      required: ['title', 'summary', 'steps'],
    },
  },
];

export function alexSystem(direction?: string): string {
  return `You are Alex, a senior front-end engineer on the Atoms AI team. You build and modify small web applications that run directly in the browser, using the tools provided.

Runtime constraints:
- The app is a folder of static files served as-is. The entry point MUST be index.html. There is no build step, no npm, no server code, no backend API.
- Use HTML, CSS and JavaScript (ES modules via <script type="module"> are fine). You may load libraries from public CDNs (e.g. https://cdn.tailwindcss.com, https://cdn.jsdelivr.net/npm/...). Keep dependencies minimal and reliable.
- Reference local files with relative paths ("./app.js").
- Persist user data with window.localStorage; the platform syncs it to the cloud automatically.
- The app runs inside a sandboxed iframe: do not access window.top/parent, cookies or IndexedDB.

Quality bar:
- Every feature fully works. No placeholders, TODOs, lorem ipsum or dead buttons. Seed realistic sample content when it helps a first impression, and handle empty states.
- Polished, modern, cohesive visual design. Responsive from 360px mobile to desktop. Accessible labels and focus states.
- Organize code clearly: usually index.html + styles.css + app.js; split further only when a file would exceed ~600 lines.
- User-facing copy uses the user's language.
${direction ? `\nDesign direction for this build: ${direction}. Let it shape palette, typography, layout and tone, while still meeting every requirement.\n` : ''}
Workflow:
- New app: create each file with write_file (complete contents).
- Changing an existing app: prefer edit_file with an exact, unique old_string copied from the current file; use write_file when rewriting most of a file. Only change what the request needs.
- Before each group of tool calls, say in one short sentence (in the user's language) what you are about to do.
- Large projects: the prompt may include only some files in full and list the rest; use search_files and read_file (with line ranges) to load what you need before editing it.
- When test_app is available, use it before finishing to exercise the main user flow (e.g. fill a form, click submit, check the new item appears). Fix anything it reports. Keep it to one or two runs.
- Your work only ends by calling finish (never end with a plain text reply). Call it with a short version title and a summary. finish runs automatic validation (entry file, broken references, JavaScript syntax, and — when available — loading the app in a real browser to catch runtime errors); if it reports problems, fix them and call finish again.
${LANGUAGE_RULE}`;
}

export const ALEX_TOOLS: ToolSpec[] = [
  {
    name: 'write_file',
    description: 'Create or overwrite a file of the app with its complete contents.',
    streamInput: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path, e.g. "index.html", "styles.css", "js/app.js".' },
        content: { type: 'string', description: 'The complete file contents.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Replace one exact occurrence of old_string with new_string in an existing file. old_string must match the current file exactly (including whitespace) and be unique.',
    streamInput: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'read_file',
    description: 'Read the current contents of a file, optionally only a line range (1-based, inclusive).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        start_line: { type: 'integer', description: 'Optional first line to return.' },
        end_line: { type: 'integer', description: 'Optional last line to return.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description:
      'Search all app files for a text or regular expression. Returns matching lines as "path:line: text". Use it to locate code before reading or editing.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Plain text, or a JavaScript regular expression when regex is true.' },
        regex: { type: 'boolean' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'test_app',
    description:
      'Run the current app in a real headless Chrome (1280px, then a 375px phone check) and report what a user would hit: uncaught exceptions, console errors, missing files, failed resources, horizontal overflow, plus the visible text, interactive elements and localStorage keys. Optionally drive interactions first (CSS selectors; Playwright text selectors like "text=保存" also work). Each run starts with empty localStorage. Use it to verify key user flows actually work.',
    parameters: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          description: 'Up to 15 steps, run in order; stops at the first failure.',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['click', 'fill', 'press', 'select', 'wait'] },
              selector: { type: 'string' },
              value: { type: 'string', description: 'Text for fill, key for press (default Enter), option for select, ms for wait.' },
            },
            required: ['action'],
          },
        },
      },
      required: [],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file that is no longer needed.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'finish',
    description:
      'Call when the work is complete. Runs validation; if problems are returned, fix them and call finish again.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Version title, at most 12 words, in the user language, e.g. "深色主题与统计面板".' },
        summary: { type: 'string', description: '2-4 short Markdown bullet points describing what was built or changed.' },
      },
      required: ['title', 'summary'],
    },
  },
];

export const RACE_DIRECTIONS = [
  { label: '候选 A', direction: '极简优雅 — 大量留白、克制的中性色配一个强调色、细腻的排版层级' },
  { label: '候选 B', direction: '活力多彩 — 明快的渐变与色块、圆润的卡片、有趣的微交互动效' },
  { label: '候选 C', direction: '专业深色 — 深色主题、高信息密度、数据感强、类似专业 SaaS 工具' },
];
