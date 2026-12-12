import { useMemo, useState } from 'react';
import { diffLines } from 'diff';
import { FileMinus2, FilePen, FilePlus2, GitCompare, X } from 'lucide-react';
import type { Files } from '../../shared/types.ts';
import { Spinner, cn } from './ui.tsx';

type Status = 'added' | 'removed' | 'modified';

interface Row {
  type: 'ctx' | 'add' | 'del' | 'gap';
  oldNo?: number;
  newNo?: number;
  text: string;
}

interface FileDiff {
  path: string;
  status: Status;
  added: number;
  removed: number;
  rows: Row[];
}

const CONTEXT = 3;

function splitLines(value: string): string[] {
  const lines = value.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Line diff of one file, with long unchanged runs collapsed into gaps. */
function diffFile(path: string, before: string | undefined, after: string | undefined): FileDiff | null {
  if (before === after) return null;
  const status: Status = before === undefined ? 'added' : after === undefined ? 'removed' : 'modified';
  const raw: Row[] = [];
  let oldNo = 1;
  let newNo = 1;
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before ?? '', after ?? '')) {
    for (const text of splitLines(part.value)) {
      if (part.added) {
        raw.push({ type: 'add', newNo: newNo++, text });
        added++;
      } else if (part.removed) {
        raw.push({ type: 'del', oldNo: oldNo++, text });
        removed++;
      } else {
        raw.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, text });
      }
    }
  }
  // Collapse unchanged lines that are far from any change.
  const near = raw.map(() => false);
  raw.forEach((r, i) => {
    if (r.type === 'ctx') return;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(raw.length - 1, i + CONTEXT); j++) near[j] = true;
  });
  const rows: Row[] = [];
  let hidden = 0;
  raw.forEach((r, i) => {
    if (near[i]) {
      if (hidden) rows.push({ type: 'gap', text: `… ${hidden} 行未改动 …` });
      hidden = 0;
      rows.push(r);
    } else hidden++;
  });
  if (hidden) rows.push({ type: 'gap', text: `… ${hidden} 行未改动 …` });
  return { path, status, added, removed, rows };
}

const STATUS_META: Record<Status, { icon: typeof FilePen; label: string; cls: string }> = {
  added: { icon: FilePlus2, label: '新增', cls: 'text-emerald-600' },
  removed: { icon: FileMinus2, label: '删除', cls: 'text-rose-600' },
  modified: { icon: FilePen, label: '修改', cls: 'text-amber-600' },
};

export function DiffView(props: {
  fromLabel: string;
  toLabel: string;
  from: Files | null;
  to: Files | null;
  onExit: () => void;
}) {
  const diffs = useMemo(() => {
    if (!props.from || !props.to) return null;
    const paths = [...new Set([...Object.keys(props.from), ...Object.keys(props.to)])].sort();
    return paths.map((p) => diffFile(p, props.from![p], props.to![p])).filter((d): d is FileDiff => !!d);
  }, [props.from, props.to]);
  const [selected, setSelected] = useState<string | null>(null);
  const current = diffs?.find((d) => d.path === selected) ?? diffs?.[0] ?? null;
  const totals = diffs?.reduce((a, d) => ({ added: a.added + d.added, removed: a.removed + d.removed }), { added: 0, removed: 0 });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-zinc-200 bg-zinc-50/60 px-4 py-2 text-xs">
        <GitCompare className="size-3.5 text-brand-600" />
        <span className="font-medium text-zinc-700">
          {props.fromLabel} → {props.toLabel}
        </span>
        {totals && (
          <span className="text-zinc-500">
            · {diffs!.length} 个文件 <span className="text-emerald-600">+{totals.added}</span> <span className="text-rose-600">−{totals.removed}</span>
          </span>
        )}
        <button onClick={props.onExit} className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-zinc-500 hover:bg-zinc-100">
          <X className="size-3.5" /> 退出对比
        </button>
      </div>
      {!diffs ? (
        <div className="flex flex-1 items-center justify-center text-zinc-400">
          <Spinner className="size-5" />
        </div>
      ) : diffs.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-zinc-400">两个版本的代码完全相同</div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside className="scrollbar-thin w-56 shrink-0 overflow-y-auto border-r border-zinc-200 bg-zinc-50/60 py-2">
            {diffs.map((d) => {
              const meta = STATUS_META[d.status];
              return (
                <button
                  key={d.path}
                  onClick={() => setSelected(d.path)}
                  className={cn(
                    'flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-xs',
                    d.path === current?.path ? 'bg-white font-medium text-zinc-900 shadow-[inset_2px_0_0_#7c3aed]' : 'text-zinc-600 hover:bg-white/70',
                  )}
                  title={meta.label}
                >
                  <meta.icon className={cn('size-3.5 shrink-0', meta.cls)} />
                  <span className="truncate">{d.path}</span>
                  <span className="ml-auto shrink-0 text-[10px]">
                    <span className="text-emerald-600">+{d.added}</span> <span className="text-rose-600">−{d.removed}</span>
                  </span>
                </button>
              );
            })}
          </aside>
          <div className="scrollbar-thin min-w-0 flex-1 overflow-auto bg-white">
            {current && (
              <table className="w-full border-collapse font-mono text-[12px] leading-[1.6]">
                <tbody>
                  {current.rows.map((r, i) =>
                    r.type === 'gap' ? (
                      <tr key={i} className="bg-zinc-50 text-zinc-400">
                        <td colSpan={4} className="px-4 py-0.5 text-center text-[11px]">
                          {r.text}
                        </td>
                      </tr>
                    ) : (
                      <tr key={i} className={r.type === 'add' ? 'bg-emerald-50' : r.type === 'del' ? 'bg-rose-50' : ''}>
                        <td className="w-10 px-2 text-right text-zinc-300 select-none">{r.oldNo ?? ''}</td>
                        <td className="w-10 px-2 text-right text-zinc-300 select-none">{r.newNo ?? ''}</td>
                        <td className={cn('w-4 select-none', r.type === 'add' ? 'text-emerald-600' : r.type === 'del' ? 'text-rose-600' : 'text-zinc-300')}>
                          {r.type === 'add' ? '+' : r.type === 'del' ? '−' : ''}
                        </td>
                        <td className="pr-6 whitespace-pre text-zinc-800">{r.text || ' '}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
