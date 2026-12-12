import { ListChecks, Users, Wrench } from 'lucide-react';
import type { Mode } from '../../shared/types.ts';
import { cn } from './ui.tsx';

const MODES: { id: Mode; label: string; icon: typeof Users; hint: string }[] = [
  { id: 'engineer', label: 'Engineer', icon: Wrench, hint: '工程师 Alex 直接动手，速度快、省额度' },
  { id: 'team', label: 'Team', icon: Users, hint: 'Mike 拆解 → Emma 写需求 → Bob 做设计 → Alex 实现' },
];

export function ModePicker({ value, onChange, disabled }: { value: Mode; onChange: (m: Mode) => void; disabled?: boolean }) {
  return (
    <div className="inline-flex rounded-lg bg-zinc-100 p-0.5" role="radiogroup" aria-label="工作模式">
      {MODES.map((m) => (
        <button
          key={m.id}
          type="button"
          role="radio"
          aria-checked={value === m.id}
          disabled={disabled}
          title={m.hint}
          onClick={() => onChange(m.id)}
          className={cn(
            'flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition',
            value === m.id ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500 hover:text-zinc-800',
          )}
        >
          <m.icon className="size-3.5" />
          {m.label}
        </button>
      ))}
    </div>
  );
}

/** Plan intent: Mike clarifies requirements and proposes a plan; nothing is built until approved. */
export function PlanToggle({ value, onChange, disabled }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label="Plan 模式"
      disabled={disabled}
      title="Plan 模式：先和 Mike 讨论需求、确认方案，批准后才开始写代码"
      onClick={() => onChange(!value)}
      className={cn(
        'flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition',
        value ? 'border-amber-300 bg-amber-50 text-amber-700' : 'border-zinc-200 text-zinc-500 hover:text-zinc-800',
      )}
    >
      <ListChecks className="size-3.5" />
      Plan
    </button>
  );
}
