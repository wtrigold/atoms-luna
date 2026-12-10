import { Users, Wrench } from 'lucide-react';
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
