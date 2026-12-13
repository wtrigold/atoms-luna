import { existsSync } from 'node:fs';
import type { Browser, Page } from 'playwright-core';
import type { Files } from '../../shared/types.ts';
import { MIME } from '../preview.ts';
import { isPublicHost } from '../lib/net.ts';

/**
 * Server-side self-test for generated apps: load the app in headless Chrome,
 * optionally drive a few interactions, and report what a user would hit —
 * uncaught exceptions, console errors, missing files, broken layout — plus a
 * compact outline of what is on screen. The engineer agent calls this as a tool,
 * and `finish` runs it automatically.
 *
 * App files are served through request interception on a fake origin, so no
 * server is involved. Every other request must go to a public host (SSRF guard).
 */

const ORIGIN = 'https://app.atoms.test';
const MAX_CONCURRENT = Math.max(1, Number(process.env.SELF_TEST_CONCURRENCY) || 2);
const IDLE_CLOSE_MS = 60_000;

export interface TestAction {
  action: 'click' | 'fill' | 'press' | 'select' | 'wait';
  selector?: string;
  value?: string;
}

export interface TestReport {
  ok: boolean;
  /** Blocking problems: uncaught exceptions, console errors, missing local files, load failure. */
  problems: string[];
  /** Non-blocking findings: failed external resources, horizontal overflow on phones. */
  warnings: string[];
  /** Results of each requested action. */
  actions: string[];
  /** Compact outline of the page after the actions. */
  outline: string;
  ms: number;
}

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
];

let executable: string | null | undefined;

/** Path of a usable Chrome, or null when self-test is unavailable/disabled. */
export function chromePath(): string | null {
  if (process.env.SELF_TEST === '0') return null;
  if (executable === undefined) executable = CANDIDATES.find((p) => p && existsSync(p)) ?? null;
  return executable;
}

export const selfTestAvailable = () => chromePath() !== null;

let browserPromise: Promise<Browser> | null = null;
let active = 0;
let idleTimer: NodeJS.Timeout | null = null;
const waiters: (() => void)[] = [];

async function acquire(): Promise<Browser> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((r) => waiters.push(r));
  active++;
  if (idleTimer) clearTimeout(idleTimer);
  try {
    return await launched();
  } catch (err) {
    release();
    throw err;
  }
}

/** The shared browser, (re)launched if it was never started or has died. */
async function launched(): Promise<Browser> {
  const current = browserPromise;
  if (current) {
    const b = await current.catch(() => null);
    if (b?.isConnected()) return b;
    // Only drop it if nobody replaced it while we were waiting.
    if (browserPromise === current) browserPromise = null;
  }
  // Assigned synchronously so concurrent callers share one launch.
  browserPromise ??= launch();
  return browserPromise;
}

function launch(): Promise<Browser> {
  const p: Promise<Browser> = import('playwright-core')
    .then(({ chromium }) =>
      chromium.launch({
        executablePath: chromePath()!,
        headless: true,
        // Playwright's own signal handlers try a graceful close that can hang and keep
        // the process alive on SIGTERM; the server handles shutdown itself.
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        ...(proxy() ? { proxy: { server: proxy()! } } : {}),
        // Containers usually lack the user namespaces Chrome's sandbox needs.
        args: process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-dev-shm-usage'] : ['--disable-dev-shm-usage'],
      }),
    )
    .then((b) => {
      // A crashed or killed Chrome must not poison later runs.
      b.on('disconnected', () => {
        if (browserPromise === p) browserPromise = null;
      });
      return b;
    })
    .catch((err) => {
      if (browserPromise === p) browserPromise = null;
      throw err;
    });
  return p;
}

/** Close the shared browser (used on shutdown); never waits more than `ms`. */
export async function closeSharedBrowser(ms = 3000): Promise<void> {
  const p = browserPromise;
  browserPromise = null;
  if (!p) return;
  await Promise.race([p.then((b) => b.close()).catch(() => {}), new Promise((r) => setTimeout(r, ms).unref())]);
}

/** Test hook: the shared browser if one is running. */
export const sharedBrowserForTest = () => browserPromise;

function release() {
  active--;
  waiters.shift()?.();
  if (active === 0) {
    idleTimer = setTimeout(() => {
      const p = browserPromise;
      browserPromise = null;
      void p?.then((b) => b.close()).catch(() => {});
    }, IDLE_CLOSE_MS);
    idleTimer.unref();
  }
}

/** Reuse the process proxy (if any) so CDN requests behave like the server's own traffic. */
const proxy = () => (process.env.NODE_USE_ENV_PROXY === '1' ? process.env.HTTPS_PROXY || process.env.https_proxy || null : null);

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export async function testApp(files: Files, actions: TestAction[] = [], opts: { signal?: AbortSignal } = {}): Promise<TestReport> {
  const started = Date.now();
  let browser = await acquire();
  const newContext = () => browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  let context;
  try {
    context = await newContext().catch(async () => {
      // The browser died between runs: relaunch once.
      browserPromise = null;
      browser = await launched();
      return newContext();
    });
  } catch (err) {
    release();
    throw err;
  }
  const problems: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const add = (list: string[]) => (p: string) => {
    const s = clip(p, 400);
    if (!seen.has(s) && seen.size < 20) {
      seen.add(s);
      list.push(s);
    }
  };
  const problem = add(problems);
  const warn = add(warnings);
  const onAbort = () => void context.close().catch(() => {});
  opts.signal?.addEventListener('abort', onAbort);

  try {
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === ORIGIN) {
        let path = decodeURIComponent(url.pathname).replace(/^\/+/, '');
        if (!path || path.endsWith('/')) path += 'index.html';
        const body = files[path];
        if (body === undefined) {
          if (!path.endsWith('favicon.ico')) problem(`请求的本地文件不存在：${path}`);
          return route.fulfill({ status: 404, body: 'Not found' });
        }
        const ext = path.split('.').pop()!.toLowerCase();
        return route.fulfill({ status: 200, body, headers: { 'Content-Type': MIME[ext] ?? 'application/octet-stream' } });
      }
      if (url.protocol.startsWith('http') && (await isPublicHost(url.hostname))) return route.continue();
      if (url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
      return route.abort('blockedbyclient');
    });

    const page = await context.newPage();
    page.on('pageerror', (e) => problem(`未捕获的异常：${e.message}`));
    page.on('console', (m) => {
      // Failed loads are reported (with their URL) by the request handlers instead.
      if (m.type() === 'error' && !/favicon|Failed to load resource/i.test(m.text())) problem(`控制台错误：${m.text()}`);
    });
    page.on('requestfailed', (r) => {
      const u = r.url();
      if (u.startsWith(ORIGIN)) return;
      const reason = r.failure()?.errorText ?? '';
      if (reason.includes('BLOCKED_BY_CLIENT')) warn(`已拦截对非公网地址的请求：${clip(u, 120)}（生成的应用只能访问公网资源）`);
      else warn(`外部资源加载失败：${clip(u, 120)}（${reason}）`);
    });

    await page.goto(`${ORIGIN}/index.html`, { waitUntil: 'load', timeout: 15_000 }).catch((e) => problem(`页面加载超时或失败：${e.message.split('\n')[0]}`));
    await page.waitForTimeout(400);

    const results: string[] = [];
    for (const [i, a] of actions.slice(0, 15).entries()) {
      const n = `${i + 1}. ${a.action}${a.selector ? ` ${a.selector}` : ''}${a.value !== undefined ? ` = ${JSON.stringify(a.value)}` : ''}`;
      try {
        await runAction(page, a);
        await page.waitForTimeout(150);
        results.push(`${n} → ok`);
      } catch (e) {
        const msg = (e as Error).message.split('\n')[0];
        results.push(`${n} → 失败：${/Timeout/.test(msg) ? '3 秒内没有找到可见、可操作的匹配元素' : msg}`);
        break;
      }
    }

    const outline = await pageOutline(page);
    // Layout check on a small phone.
    await page.setViewportSize({ width: 375, height: 740 });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth).catch(() => 0);
    if (overflow > 8) warn(`在 375px 宽的手机屏幕上出现横向滚动（内容超出 ${overflow}px）`);

    return { ok: problems.length === 0, problems, warnings, actions: results, outline, ms: Date.now() - started };
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    await context.close().catch(() => {});
    release();
  }
}

async function runAction(page: Page, a: TestAction) {
  const timeout = 3000;
  const need = () => {
    if (!a.selector) throw new Error('缺少 selector');
    return page.locator(a.selector).first();
  };
  switch (a.action) {
    case 'click':
      return need().click({ timeout });
    case 'fill':
      return need().fill(a.value ?? '', { timeout });
    case 'press':
      return a.selector ? need().press(a.value || 'Enter', { timeout }) : page.keyboard.press(a.value || 'Enter');
    case 'select':
      return need().selectOption(a.value ?? '', { timeout });
    case 'wait':
      return a.selector ? need().waitFor({ timeout }) : page.waitForTimeout(Math.min(Number(a.value) || 500, 3000));
    default:
      throw new Error(`未知操作 ${String(a.action)}`);
  }
}

/** Title, visible text and interactive elements — enough for the model to "see" the page. */
async function pageOutline(page: Page): Promise<string> {
  return page
    .evaluate(() => {
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const describe = (el: Element) => {
        const tag = el.tagName.toLowerCase();
        const id = el.id ? `#${el.id}` : '';
        const cls = !id && el.classList.length ? `.${[...el.classList].slice(0, 2).join('.')}` : '';
        const i = el as HTMLInputElement;
        const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
        const extra = [
          i.type && tag === 'input' ? `type=${i.type}` : '',
          i.placeholder ? `placeholder="${i.placeholder}"` : '',
          el.getAttribute('aria-label') ? `aria-label="${el.getAttribute('aria-label')}"` : '',
          i.value && tag !== 'button' ? `value="${String(i.value).slice(0, 30)}"` : '',
          text && tag !== 'select' ? `"${text}"` : '',
          i.disabled ? 'disabled' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return `${tag}${id}${cls} ${extra}`.trim();
      };
      const controls = [...document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [onclick]')]
        .filter(visible)
        .slice(0, 40)
        .map(describe);
      const text = (document.body?.innerText || '').replace(/\n{2,}/g, '\n').trim();
      const keys = Object.keys(localStorage);
      return [
        `title: ${document.title || '(无)'}`,
        `visible text (${text.length} chars):\n${text.slice(0, 1500)}${text.length > 1500 ? '\n…' : ''}`,
        `interactive elements (${controls.length}):\n${controls.map((c) => `- ${c}`).join('\n') || '(none)'}`,
        `localStorage keys: ${keys.join(', ') || '(none)'}`,
      ].join('\n\n');
    })
    .catch((e) => `（无法读取页面内容：${(e as Error).message.split('\n')[0]}）`);
}

export function formatReport(r: TestReport): string {
  return [
    r.ok ? `No blocking problems (${r.ms} ms).` : `Problems found (${r.problems.length}):\n- ${r.problems.join('\n- ')}`,
    r.warnings.length ? `Warnings:\n- ${r.warnings.join('\n- ')}` : '',
    r.actions.length ? `Actions:\n${r.actions.join('\n')}` : '',
    `Page after actions:\n${r.outline}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
