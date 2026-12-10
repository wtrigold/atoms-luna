import { useEffect, useMemo, useRef } from 'react';
import hljs from 'highlight.js/lib/core';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import { FileCode2, FileJson, FileText, Palette, Copy } from 'lucide-react';
import type { Files } from '../../shared/types.ts';
import { Spinner, cn, useToast } from './ui.tsx';

hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('markdown', markdown);

const LANG: Record<string, string> = { html: 'xml', svg: 'xml', css: 'css', js: 'javascript', mjs: 'javascript', json: 'json', md: 'markdown' };

function fileIcon(path: string) {
  const ext = path.split('.').pop();
  if (ext === 'css') return Palette;
  if (ext === 'json') return FileJson;
  if (ext === 'md' || ext === 'txt') return FileText;
  return FileCode2;
}

function sortFiles(paths: string[]) {
  const rank = (p: string) => (p === 'index.html' ? 0 : p.endsWith('.html') ? 1 : p.endsWith('.css') ? 2 : p.endsWith('.js') ? 3 : 4);
  return paths.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function CodePanel(props: {
  files: Files;
  selected: string | null;
  onSelect: (path: string) => void;
  writingPath: string | null;
  label: string;
}) {
  const toast = useToast();
  const paths = useMemo(() => sortFiles(Object.keys(props.files)), [props.files]);
  const selected = props.selected && props.selected in props.files ? props.selected : (paths[0] ?? null);
  const content = selected ? props.files[selected] : '';
  const codeRef = useRef<HTMLDivElement>(null);
  const writing = props.writingPath === selected;

  const html = useMemo(() => {
    if (!selected) return '';
    const lang = LANG[selected.split('.').pop() ?? ''];
    // Highlighting a file that is still streaming in is wasteful; show plain text.
    if (!lang || writing || content.length > 200_000) return escapeHtml(content);
    try {
      return hljs.highlight(content, { language: lang }).value;
    } catch {
      return escapeHtml(content);
    }
  }, [selected, content, writing]);

  // Follow the cursor while a file is being written.
  useEffect(() => {
    if (writing && codeRef.current) codeRef.current.scrollTop = codeRef.current.scrollHeight;
  }, [content, writing]);

  const lines = content.split('\n').length;

  if (!paths.length) {
    return <div className="flex h-full items-center justify-center text-sm text-zinc-400">还没有文件</div>;
  }

  return (
    <div className="flex h-full min-h-0">
      <aside className="scrollbar-thin w-52 shrink-0 overflow-y-auto border-r border-zinc-200 bg-zinc-50/60 py-2">
        <div className="px-3 pb-2 text-[11px] font-medium tracking-wide text-zinc-400 uppercase">{props.label}</div>
        {paths.map((p) => {
          const Icon = fileIcon(p);
          return (
            <button
              key={p}
              onClick={() => props.onSelect(p)}
              className={cn(
                'flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-xs',
                p === selected ? 'bg-white font-medium text-zinc-900 shadow-[inset_2px_0_0_#7c3aed]' : 'text-zinc-600 hover:bg-white/70',
              )}
            >
              <Icon className="size-3.5 shrink-0 text-zinc-400" />
              <span className="truncate">{p}</span>
              {props.writingPath === p && <Spinner className="ml-auto size-3 text-brand-600" />}
            </button>
          );
        })}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-zinc-200 px-4 py-2 text-xs text-zinc-500">
          <span className="font-mono text-zinc-700">{selected}</span>
          <span>· {lines} 行</span>
          {writing && (
            <span className="flex items-center gap-1 text-brand-600">
              <Spinner className="size-3" /> Alex 正在写入…
            </span>
          )}
          <button
            onClick={() => navigator.clipboard.writeText(content).then(() => toast('success', '已复制到剪贴板'))}
            className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 hover:bg-zinc-100"
          >
            <Copy className="size-3.5" /> 复制
          </button>
        </div>
        <div ref={codeRef} className="scrollbar-thin min-h-0 flex-1 overflow-auto bg-white">
          <div className="flex min-w-max font-mono text-[12.5px] leading-[1.6]">
            <div className="sticky left-0 shrink-0 bg-white px-3 py-3 text-right text-zinc-300 select-none">
              {Array.from({ length: lines }, (_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            <pre className="py-3 pr-6">
              <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}

function escapeHtml(s: string) {
  return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
}
