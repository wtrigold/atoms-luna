import { Eye, GitCompare, RotateCcw, X, Flag, Undo2 } from 'lucide-react';
import type { VersionInfo } from '../../shared/types.ts';
import { cn, timeAgo } from './ui.tsx';

export function HistoryDrawer(props: {
  open: boolean;
  versions: VersionInfo[];
  currentId: string | null;
  viewingId: string | null;
  busy: boolean;
  onClose: () => void;
  onPreview: (v: VersionInfo) => void;
  onRestore: (v: VersionInfo) => void;
  onCompare: (v: VersionInfo) => void;
}) {
  if (!props.open) return null;
  const list = [...props.versions].reverse();
  return (
    <div className="absolute inset-y-0 right-0 z-30 flex w-80 flex-col border-l border-zinc-200 bg-white shadow-2xl">
      <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3">
        <div>
          <div className="text-sm font-semibold">版本历史</div>
          <div className="text-xs text-zinc-400">恢复会生成一个新版本，不会丢失任何历史</div>
        </div>
        <button onClick={props.onClose} className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100" aria-label="关闭">
          <X className="size-4" />
        </button>
      </div>
      <div className="scrollbar-thin flex-1 space-y-2 overflow-y-auto p-3">
        {list.length === 0 && <div className="py-10 text-center text-sm text-zinc-400">还没有版本</div>}
        {list.map((v) => {
          const current = v.id === props.currentId;
          const viewing = v.id === props.viewingId || (!props.viewingId && current);
          return (
            <div
              key={v.id}
              className={cn('rounded-xl border p-3 transition', viewing ? 'border-brand-200 bg-brand-50/50' : 'border-zinc-200 hover:border-zinc-300')}
            >
              <div className="flex items-start gap-2">
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-zinc-100 text-[11px] font-bold text-zinc-600">
                  V{v.number}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm leading-snug font-medium text-zinc-800">{v.title}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
                    {timeAgo(v.createdAt)} · {v.fileCount} 个文件
                    {v.source === 'restore' && (
                      <span className="flex items-center gap-0.5 rounded bg-zinc-100 px-1 text-zinc-500">
                        <Undo2 className="size-3" />
                        恢复
                      </span>
                    )}
                    {v.source === 'race' && (
                      <span className="flex items-center gap-0.5 rounded bg-brand-100 px-1 text-brand-700">
                        <Flag className="size-3" />
                        Race
                      </span>
                    )}
                    {current && <span className="rounded bg-emerald-50 px-1 text-emerald-600">当前</span>}
                  </div>
                </div>
              </div>
              <div className="mt-2 flex gap-1.5">
                <button
                  onClick={() => props.onPreview(v)}
                  className="flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-50"
                >
                  <Eye className="size-3" /> 预览
                </button>
                {v.number > 1 && (
                  <button
                    onClick={() => props.onCompare(v)}
                    className="flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-50"
                    title="与上一版本对比"
                  >
                    <GitCompare className="size-3" /> 改动
                  </button>
                )}
                {!current && (
                  <button
                    onClick={() => props.onRestore(v)}
                    disabled={props.busy}
                    className="flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-50 disabled:opacity-50"
                  >
                    <RotateCcw className="size-3" /> 恢复
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
