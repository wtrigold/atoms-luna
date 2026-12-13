import { useState } from 'react';
import { Heart, Maximize2, Minimize2, TriangleAlert, Trophy } from 'lucide-react';
import { candidateUrl } from '../api.ts';
import type { Race, RaceCandidate } from '../../shared/types.ts';
import { ConfirmDialog, Spinner, TokenBadge, cn } from './ui.tsx';

export function RacePanel({ race, onSelect }: { race: Race; onSelect: (c: RaceCandidate) => Promise<void> }) {
  const [confirm, setConfirm] = useState<RaceCandidate | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const running = race.status === 'running';
  const doneCount = race.candidates.filter((c) => c.status === 'done').length;
  const shown = focus ? race.candidates.filter((c) => c.id === focus) : race.candidates;

  return (
    <div className="flex h-full flex-col bg-zinc-50">
      <div className="flex items-center gap-3 border-b border-zinc-200 bg-white px-4 py-2.5">
        <Trophy className="size-4 text-amber-500" />
        <div className="text-sm">
          <span className="font-semibold">Race Mode</span>
          <span className="ml-2 text-zinc-500">
            {running ? `并行生成中 · 已完成 ${doneCount}/${race.candidates.length}` : '全部完成，逐个体验后选出你最满意的一个'}
          </span>
        </div>
      </div>
      <div
        className={cn('grid min-h-0 flex-1 gap-3 p-3', shown.length === 1 ? 'grid-cols-1' : shown.length === 2 ? 'grid-cols-2' : 'grid-cols-3')}
      >
        {shown.map((c) => (
          <CandidateCard
            key={c.id}
            candidate={c}
            focused={focus === c.id}
            onFocus={() => setFocus(focus === c.id ? null : c.id)}
            onPick={() => setConfirm(c)}
            canPick={!running}
          />
        ))}
      </div>
      <ConfirmDialog
        open={!!confirm}
        title="确认选择"
        description={
          <>
            选择 <b>{confirm?.label}</b> 作为项目的 Version 1？其他候选将被放弃，之后可以基于它继续对话迭代。
          </>
        }
        confirmText="就它了"
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          const c = confirm!;
          setConfirm(null);
          await onSelect(c);
        }}
      />
    </div>
  );
}

function CandidateCard(props: { candidate: RaceCandidate; focused: boolean; canPick: boolean; onFocus: () => void; onPick: () => void }) {
  const c = props.candidate;
  const tools = c.steps.filter((s) => s.kind !== 'note');
  const current = [...c.steps].reverse().find((s) => s.kind !== 'note');
  const [name, desc] = c.model ? [c.model, c.direction] : c.direction.split(' — ');
  return (
    <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm">
      <div className="flex items-center gap-2 border-b border-zinc-100 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            {c.label}
            <span className={cn('font-normal text-zinc-500', c.model && 'rounded bg-zinc-100 px-1.5 font-mono text-[11px]')}>
              {c.model ? name : `· ${name}`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
            <span className="truncate" title={desc}>
              {c.status === 'done' && c.title ? c.title : desc}
            </span>
            <TokenBadge usage={c.usage} className="shrink-0" />
          </div>
        </div>
        {c.status === 'done' && (
          <button onClick={props.onFocus} className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100" title={props.focused ? '返回并排' : '放大查看'}>
            {props.focused ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1 bg-zinc-50">
        {c.status === 'done' ? (
          <iframe
            src={candidateUrl(c.id)}
            title={c.label}
            sandbox="allow-scripts allow-forms allow-modals allow-popups"
            className="h-full w-full border-0 bg-white"
          />
        ) : c.status === 'running' ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
            <Spinner className="size-6 text-brand-500" />
            <div className="text-sm text-zinc-600">工程师正在开发</div>
            <div className="max-w-full truncate font-mono text-xs text-zinc-400">
              {current ? `${current.label} ${current.path ?? ''}` : '分析需求…'}
            </div>
            <div className="text-[11px] text-zinc-400">已完成 {tools.length} 个步骤</div>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-sm text-zinc-500">
            <TriangleAlert className="size-5 text-amber-500" />
            {c.status === 'stopped' ? '已停止' : c.error || '生成失败'}
          </div>
        )}
      </div>
      <div className="border-t border-zinc-100 p-2">
        <button
          onClick={props.onPick}
          disabled={!props.canPick || c.status !== 'done'}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-900 py-2 text-xs font-medium text-white transition hover:bg-zinc-700 disabled:bg-zinc-100 disabled:text-zinc-400"
        >
          <Heart className="size-3.5" /> I'm loving this one
        </button>
      </div>
    </div>
  );
}
