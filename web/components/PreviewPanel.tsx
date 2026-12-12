import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Monitor, MousePointerClick, RefreshCw, RotateCcw, Smartphone, TriangleAlert, Wrench, ChevronDown, ChevronUp, X } from 'lucide-react';
import { previewUrl } from '../api.ts';
import type { Message, SelectedElement, VersionInfo } from '../../shared/types.ts';
import { AGENTS } from '../../shared/types.ts';
import { AgentAvatar, Spinner, cn } from './ui.tsx';

export type Device = 'desktop' | 'mobile';

export function PreviewPanel(props: {
  versionId: string | null;
  viewingOld: VersionInfo | null;
  reloadKey: number;
  device: Device;
  busy: boolean;
  messages: Message[];
  onBackToLatest: () => void;
  onRestore: (v: VersionInfo) => void;
  onResolve: (errors: string[]) => void;
  selecting: boolean;
  onSelect: (el: SelectedElement) => void;
  onSelectCancel: () => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [loading, setLoading] = useState(true);
  const src = props.versionId ? previewUrl(props.versionId) : null;

  useEffect(() => {
    setErrors([]);
    setDismissed(false);
    setExpanded(false);
    setLoading(true);
  }, [src, props.reloadKey]);

  // Keep the latest callbacks without re-subscribing the message listener.
  const handlers = useRef(props);
  handlers.current = props;

  const postSelectMode = (on: boolean) =>
    iframeRef.current?.contentWindow?.postMessage({ __atoms: 1, type: 'select-mode', on }, '*');

  useEffect(() => {
    postSelectMode(props.selecting);
  }, [props.selecting]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow) return;
      const d = e.data as { __atoms?: number; type?: string; kind?: string; message?: string; stack?: string; element?: SelectedElement };
      if (!d?.__atoms) return;
      if (d.type === 'ready') {
        setLoading(false);
        if (handlers.current.selecting) postSelectMode(true);
      }
      if (d.type === 'selected' && d.element) handlers.current.onSelect(d.element);
      if (d.type === 'select-cancel') handlers.current.onSelectCancel();
      if (d.type === 'error') {
        const line = `[${d.kind}] ${d.message}${d.stack ? `\n${d.stack.split('\n').slice(0, 3).join('\n')}` : ''}`;
        setErrors((list) => (list.includes(line) || list.length >= 8 ? list : [...list, line]));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  if (!src) return <BuildingPlaceholder messages={props.messages} busy={props.busy} />;

  const showIssues = errors.length > 0 && !dismissed && !props.viewingOld && !props.busy;

  return (
    <div className="relative flex h-full flex-col">
      {props.viewingOld && (
        <div className="flex items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
          <span>
            正在预览历史版本 <b>Version {props.viewingOld.number}</b>：{props.viewingOld.title}
          </span>
          <div className="ml-auto flex gap-2">
            <button onClick={() => props.onRestore(props.viewingOld!)} className="flex items-center gap-1 rounded-md bg-white px-2 py-1 font-medium shadow-sm hover:bg-amber-100">
              <RotateCcw className="size-3" /> 恢复此版本
            </button>
            <button onClick={props.onBackToLatest} className="rounded-md px-2 py-1 hover:bg-amber-100">
              返回最新
            </button>
          </div>
        </div>
      )}
      {props.selecting && (
        <div className="flex items-center gap-2 border-b border-brand-200 bg-brand-50 px-4 py-1.5 text-xs text-brand-700">
          <MousePointerClick className="size-3.5" /> 点击预览中的任意元素来选中它，按 Esc 取消
          <button onClick={props.onSelectCancel} className="ml-auto rounded px-1.5 py-0.5 hover:bg-brand-100">
            取消
          </button>
        </div>
      )}
      {props.busy && !props.viewingOld && (
        <div className="flex items-center gap-2 border-b border-brand-100 bg-brand-50 px-4 py-1.5 text-xs text-brand-700">
          <Spinner className="size-3" /> 团队正在修改应用，完成后预览会自动刷新
        </div>
      )}
      <div className={cn('relative min-h-0 flex-1', props.device === 'mobile' && 'flex items-center justify-center overflow-auto bg-zinc-100 p-6')}>
        <div
          className={cn(
            'relative bg-white',
            props.device === 'mobile' ? 'h-[760px] max-h-full w-[375px] shrink-0 overflow-hidden rounded-[2rem] border-[10px] border-zinc-900 shadow-2xl' : 'h-full w-full',
          )}
        >
          <iframe
            ref={iframeRef}
            key={`${src}#${props.reloadKey}`}
            src={src}
            title="应用预览"
            sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock"
            onLoad={() => setLoading(false)}
            className="h-full w-full border-0"
          />
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center bg-white/60">
              <Spinner className="size-5 text-zinc-400" />
            </div>
          )}
        </div>
      </div>

      {showIssues && (
        <div className="absolute bottom-4 left-4 z-10 w-[min(420px,calc(100%-2rem))] rounded-xl border border-amber-200 bg-white shadow-xl">
          <div className="flex items-center gap-2 px-3.5 py-2.5">
            <TriangleAlert className="size-4 shrink-0 text-amber-500" />
            <div className="min-w-0 flex-1 text-sm">
              <div className="font-medium text-zinc-800">检测到 {errors.length} 个运行时问题</div>
              <div className="truncate text-xs text-zinc-500">{errors[0].split('\n')[0]}</div>
            </div>
            <button onClick={() => setExpanded((v) => !v)} className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100" aria-label="展开错误详情">
              {expanded ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
            </button>
            <button
              onClick={() => {
                setDismissed(true);
                props.onResolve(errors);
              }}
              className="flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
            >
              <Wrench className="size-3.5" /> Resolve
            </button>
            <button onClick={() => setDismissed(true)} className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100" aria-label="忽略">
              <X className="size-4" />
            </button>
          </div>
          {expanded && (
            <pre className="scrollbar-thin max-h-48 overflow-auto border-t border-zinc-100 px-3.5 py-2 font-mono text-[11px] whitespace-pre-wrap text-rose-700">
              {errors.join('\n\n')}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export function PreviewToolbar(props: {
  device: Device;
  onDevice: (d: Device) => void;
  onRefresh: () => void;
  versionId: string | null;
  selecting: boolean;
  canSelect: boolean;
  onToggleSelect: () => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <button
        onClick={props.onToggleSelect}
        disabled={!props.canSelect}
        className={cn(
          'flex items-center gap-1 rounded-md px-2 py-1.5 text-xs disabled:opacity-40',
          props.selecting ? 'bg-brand-100 text-brand-700' : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800',
        )}
        title="选择元素：在预览中点选一个元素，再描述要怎么改"
        aria-label="选择元素"
        aria-pressed={props.selecting}
      >
        <MousePointerClick className="size-3.5" />
        <span className="hidden xl:inline">选择元素</span>
      </button>
      <div className="flex rounded-lg bg-zinc-100 p-0.5">
        {(['desktop', 'mobile'] as Device[]).map((d) => (
          <button
            key={d}
            onClick={() => props.onDevice(d)}
            className={cn('rounded-md p-1.5', props.device === d ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500 hover:text-zinc-800')}
            title={d === 'desktop' ? '桌面视图' : '手机视图'}
            aria-label={d === 'desktop' ? '桌面视图' : '手机视图'}
          >
            {d === 'desktop' ? <Monitor className="size-3.5" /> : <Smartphone className="size-3.5" />}
          </button>
        ))}
      </div>
      <button onClick={props.onRefresh} className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800" title="刷新预览" aria-label="刷新预览">
        <RefreshCw className="size-3.5" />
      </button>
      {props.versionId && (
        <a
          href={previewUrl(props.versionId)}
          target="_blank"
          rel="noreferrer"
          className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
          title="在新标签页打开"
          aria-label="在新标签页打开"
        >
          <ExternalLink className="size-3.5" />
        </a>
      )}
    </div>
  );
}

function BuildingPlaceholder({ messages, busy }: { messages: Message[]; busy: boolean }) {
  const active = [...messages].reverse().find((m) => m.role === 'agent');
  const agent = active?.agent ? AGENTS[active.agent] : null;
  const order = ['mike', 'emma', 'bob', 'alex'] as const;
  const seen = new Set(messages.filter((m) => m.role === 'agent').map((m) => m.agent));
  return (
    <div className="flex h-full flex-col items-center justify-center bg-gradient-to-br from-white to-brand-50/50 p-8 text-center">
      {busy ? (
        <>
          <div className="flex items-center gap-3">
            {order.map((a) => (
              <div key={a} className={cn('transition', active?.agent === a ? 'scale-125' : seen.has(a) ? 'opacity-70' : 'opacity-25 grayscale')}>
                <AgentAvatar agent={a} size={40} />
              </div>
            ))}
          </div>
          <div className="mt-6 text-base font-medium text-zinc-800">
            {agent ? `${agent.name}（${agent.role}）正在工作` : '团队正在集结'}
          </div>
          <div className="mt-1 text-sm text-zinc-500">第一个版本完成后，应用会在这里实时呈现</div>
          <div className="mt-6 h-1 w-56 overflow-hidden rounded-full bg-zinc-200">
            <div className="h-full w-1/3 animate-[slide_1.4s_ease-in-out_infinite] rounded-full bg-brand-500" />
          </div>
          <style>{`@keyframes slide{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}`}</style>
        </>
      ) : (
        <div className="text-sm text-zinc-400">还没有生成任何版本，在左侧描述你的需求开始吧。</div>
      )}
    </div>
  );
}
