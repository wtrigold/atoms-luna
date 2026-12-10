import * as acorn from 'acorn';
import type { Files } from '../../shared/types.ts';

/**
 * Static checks run when the engineer calls `finish`: the entry point exists,
 * local references resolve, and every script parses. Returns a list of problems.
 */
export function validateApp(files: Files): string[] {
  const problems: string[] = [];
  const html = files['index.html'];
  if (!html) {
    return ['缺少入口文件 index.html（应用必须以 index.html 作为入口）。'];
  }

  for (const [path, content] of Object.entries(files)) {
    if (path.endsWith('.html')) {
      for (const ref of localRefs(content)) {
        const resolved = resolvePath(path, ref);
        if (resolved && !(resolved in files)) problems.push(`${path} 引用了不存在的文件 "${ref}"。`);
      }
      for (const { code, module, line } of inlineScripts(content)) {
        const err = parseJs(code, module);
        if (err) problems.push(`${path} 第 ${line + err.line - 1} 行的内联脚本语法错误：${err.message}`);
      }
    } else if (/\.(m?js)$/.test(path)) {
      const isModule = /(^|\n)\s*(import|export)\s/.test(content) || isModuleScript(files, path);
      const err = parseJs(content, isModule);
      if (err) problems.push(`${path} 第 ${err.line} 行语法错误：${err.message}`);
      for (const spec of moduleImports(content)) {
        const resolved = resolvePath(path, spec);
        if (resolved && !(resolved in files)) problems.push(`${path} 导入了不存在的模块 "${spec}"。`);
      }
    } else if (path.endsWith('.json')) {
      try {
        JSON.parse(content);
      } catch (e) {
        problems.push(`${path} 不是合法的 JSON：${(e as Error).message}`);
      }
    }
  }
  return problems;
}

function parseJs(code: string, module: boolean): { line: number; message: string } | null {
  try {
    acorn.parse(code, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script', allowHashBang: true });
    return null;
  } catch (e) {
    const err = e as { loc?: { line: number }; message: string };
    // A classic script that uses top-level await/import is still fine as a module.
    if (!module) {
      try {
        acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
        return null;
      } catch {
        /* report the original error */
      }
    }
    return { line: err.loc?.line ?? 1, message: err.message.replace(/\s*\(\d+:\d+\)$/, '') };
  }
}

function isModuleScript(files: Files, jsPath: string): boolean {
  const name = jsPath.split('/').pop()!;
  return Object.entries(files).some(
    ([p, c]) => p.endsWith('.html') && new RegExp(`<script[^>]*type=["']module["'][^>]*src=["'][^"']*${escapeRe(name)}`, 'i').test(c),
  );
}

function localRefs(html: string): string[] {
  const refs: string[] = [];
  const re = /<(script|link|img)\b[^>]*?\b(src|href)\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tag = m[0].toLowerCase();
    if (m[1].toLowerCase() === 'link' && !/rel\s*=\s*["']?(stylesheet|modulepreload|manifest)/.test(tag)) continue;
    refs.push(m[3]);
  }
  return refs.filter(isLocal);
}

function moduleImports(js: string): string[] {
  const out: string[] = [];
  const re = /(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\s*["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(js))) out.push(m[1] ?? m[2]);
  return out.filter((s) => isLocal(s) && (s.startsWith('.') || s.startsWith('/')));
}

function inlineScripts(html: string): { code: string; module: boolean; line: number }[] {
  const out: { code: string; module: boolean; line: number }[] = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    if (/\bsrc\s*=/.test(attrs)) continue;
    const type = /type\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
    if (type && !['module', 'text/javascript', 'application/javascript'].includes(type)) continue;
    const line = html.slice(0, m.index).split('\n').length;
    out.push({ code: m[2], module: type === 'module', line });
  }
  return out;
}

function isLocal(ref: string): boolean {
  return !/^(https?:)?\/\//i.test(ref) && !/^(data|blob|mailto|tel|javascript):/i.test(ref) && !ref.startsWith('#') && ref.trim() !== '';
}

export function resolvePath(from: string, ref: string): string | null {
  const clean = ref.split(/[?#]/)[0];
  if (!clean) return null;
  const base = clean.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of clean.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') base.pop();
    else base.push(part);
  }
  return base.join('/');
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
