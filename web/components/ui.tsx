import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CheckCircle2, AlertCircle, X } from 'lucide-react';
import { AGENTS, type AgentId } from '../../shared/types.ts';
import { totalTokens, type TokenUsage } from '../../shared/types.ts';

export function cn(...xs: (string | false | null | undefined)[]) {
  return xs.filter(Boolean).join(' ');
}

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn('md', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{children}</ReactMarkdown>
    </div>
  );
}

export function AgentAvatar({ agent, size = 28 }: { agent: AgentId; size?: number }) {
  const a = AGENTS[agent];
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-full font-semibold text-white shadow-sm"
      style={{ width: size, height: size, background: a.color, fontSize: size * 0.42 }}
      title={`${a.name} · ${a.role}`}
    >
      {a.name[0]}
    </div>
  );
}

export function timeAgo(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

// ---------- toast ----------

interface Toast {
  id: number;
  kind: 'success' | 'error';
  text: string;
}
const ToastCtx = createContext<(kind: Toast['kind'], text: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed top-4 left-1/2 z-[100] flex -translate-x-1/2 flex-col items-center gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-sm shadow-lg"
          >
            {t.kind === 'success' ? (
              <CheckCircle2 className="size-4 text-emerald-500" />
            ) : (
              <AlertCircle className="size-4 text-rose-500" />
            )}
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- confirm dialog ----------

export function ConfirmDialog(props: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmText?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!props.open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.open, props.onCancel]);
  if (!props.open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/30 p-4 backdrop-blur-[2px]" onClick={props.onCancel}>
      <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal>
        <div className="flex items-start justify-between">
          <h3 className="text-base font-semibold">{props.title}</h3>
          <button onClick={props.onCancel} className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100" aria-label="关闭">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-2 text-sm text-zinc-600">{props.description}</div>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={props.onCancel} className="rounded-lg px-3.5 py-2 text-sm text-zinc-600 hover:bg-zinc-100">
            取消
          </button>
          <button
            onClick={props.onConfirm}
            autoFocus
            className={cn(
              'rounded-lg px-3.5 py-2 text-sm font-medium text-white',
              props.danger ? 'bg-rose-600 hover:bg-rose-700' : 'bg-zinc-900 hover:bg-zinc-800',
            )}
          >
            {props.confirmText ?? '确认'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cn('animate-spin', className ?? 'size-4')} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return <img src="/favicon.svg" alt="" className={className ?? 'size-7'} />;
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

/** Multi-line breakdown shown on hover. */
export function usageDetail(u: TokenUsage, extra: (string | false | undefined)[] = []): string {
  return [
    `输入 ${u.input.toLocaleString()}`,
    `输出 ${u.output.toLocaleString()}`,
    u.cacheRead ? `缓存命中 ${u.cacheRead.toLocaleString()}` : '',
    u.cacheWrite ? `缓存写入 ${u.cacheWrite.toLocaleString()}` : '',
    u.calls ? `${u.calls} 次模型调用` : '',
    ...extra,
  ]
    .filter(Boolean)
    .join('\n');
}

export function TokenBadge({ usage, extra, className }: { usage: TokenUsage | null | undefined; extra?: (string | false | undefined)[]; className?: string }) {
  const total = totalTokens(usage);
  if (!usage || !total) return null;
  return (
    <span
      className={cn('inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 text-[11px] text-zinc-500 tabular-nums', className)}
      title={usageDetail(usage, extra)}
      data-testid="token-badge"
    >
      {formatTokens(total)} tokens
    </span>
  );
}
