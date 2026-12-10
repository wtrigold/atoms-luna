import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  FileCode2,
  FilePen,
  FileSearch,
  FileX2,
  Flag,
  History,
  LoaderCircle,
  PenLine,
  RotateCcw,
  ShieldCheck,
  Square,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react';
import { AGENTS, type Message, type Mode, type Project, type Step } from '../../shared/types.ts';
import { AgentAvatar, Markdown, Spinner, cn } from './ui.tsx';
import { ModePicker } from './ModePicker.tsx';

export interface ChatActions {
  onPreviewVersion: (versionId: string) => void;
  onRestoreVersion: (versionId: string, number: number) => void;
  onOpenFile: (path: string) => void;
}

export function ChatPanel(props: {
  project: Project;
  messages: Message[];
  busy: boolean;
  actions: ChatActions;
  onSend: (text: string, mode: Mode) => Promise<boolean>;
  onStop: () => void;
}) {
  const { project, messages, busy } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const onScroll = () => {
    const el = scrollRef.current!;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  });

  const lastAgent = [...messages].reverse().find((m) => m.role === 'agent' && m.status === 'streaming');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={scrollRef} onScroll={onScroll} className="scrollbar-thin min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5">
        {messages.map((m) => (
          <MessageItem key={m.id} message={m} project={project} actions={props.actions} />
        ))}
        {busy && !lastAgent && (
          <div className="flex items-center gap-2 pl-1 text-sm text-zinc-400">
            <Spinner className="size-3.5" />
            <span className="shimmer">{project.status === 'racing' ? '候选正在并行生成…' : '团队正在准备…'}</span>
          </div>
        )}
      </div>
      <Composer
        key={project.id}
        defaultMode={project.mode}
        busy={busy}
        racing={project.status === 'racing'}
        onSend={props.onSend}
        onStop={props.onStop}
      />
    </div>
  );
}

function Composer(props: {
  defaultMode: Mode;
  busy: boolean;
  racing: boolean;
  onSend: (text: string, mode: Mode) => Promise<boolean>;
  onStop: () => void;
}) {
  const [text, setText] = useState('');
  const [mode, setMode] = useState<Mode>(props.defaultMode);
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const disabled = props.busy || props.racing;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const send = async () => {
    const t = text.trim();
    if (!t || disabled || sending) return;
    setSending(true);
    const ok = await props.onSend(t, mode);
    setSending(false);
    if (ok) setText('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div className="border-t border-zinc-200 bg-white p-3">
      <div className="rounded-xl border border-zinc-200 bg-white px-2.5 py-2 focus-within:border-brand-200 focus-within:ring-2 focus-within:ring-brand-50">
        <textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          placeholder={
            props.racing ? '请先在右侧选择一个 Race 候选…' : props.busy ? '团队工作中，完成后可继续提需求…' : '描述你想要的修改，例如：加一个深色模式切换'
          }
          className="max-h-44 w-full resize-none bg-transparent px-1 py-1 text-sm outline-none placeholder:text-zinc-400"
        />
        <div className="mt-1 flex items-center justify-between">
          <ModePicker value={mode} onChange={setMode} />
          {props.busy ? (
            <button
              onClick={props.onStop}
              className="flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
            >
              <Square className="size-3 fill-current" /> 停止
            </button>
          ) : (
            <button
              onClick={send}
              disabled={!text.trim() || disabled || sending}
              className="flex size-8 items-center justify-center rounded-lg bg-zinc-900 text-white transition hover:bg-zinc-700 disabled:bg-zinc-200"
              aria-label="发送"
            >
              {sending ? <Spinner className="size-3.5" /> : <ArrowUp className="size-4" />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- messages ----------

function MessageItem({ message: m, project, actions }: { message: Message; project: Project; actions: ChatActions }) {
  if (m.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-zinc-900 px-3.5 py-2.5 text-sm whitespace-pre-wrap text-white">
          {m.kind === 'resolve' && (
            <div className="mb-1 flex items-center gap-1.5 text-xs text-amber-300">
              <Wrench className="size-3.5" /> 自动修复
            </div>
          )}
          {m.content}
          {m.kind === 'resolve' && m.meta.errors && <ErrorList errors={m.meta.errors} dark />}
        </div>
      </div>
    );
  }

  if (m.role === 'system') {
    return (
      <div
        className={cn(
          'rounded-xl border px-3.5 py-2.5 text-sm',
          m.kind === 'error' ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-zinc-200 bg-white text-zinc-600',
        )}
      >
        <div className="flex items-start gap-2">
          {m.kind === 'error' ? <TriangleAlert className="mt-0.5 size-4 shrink-0" /> : <History className="mt-0.5 size-4 shrink-0 text-zinc-400" />}
          <Markdown>{m.content}</Markdown>
        </div>
        {m.meta.versionId && <VersionCard message={m} project={project} actions={actions} />}
      </div>
    );
  }

  const agent = AGENTS[m.agent!];
  const streaming = m.status === 'streaming';
  return (
    <div className="flex gap-2.5">
      <AgentAvatar agent={m.agent!} />
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center gap-1.5 text-xs">
          <span className="font-semibold text-zinc-800">{agent.name}</span>
          <span className="text-zinc-400">| {agent.role}</span>
          {m.status === 'stopped' && <span className="rounded bg-zinc-100 px-1.5 text-zinc-500">已停止</span>}
          {m.status === 'error' && <span className="rounded bg-rose-50 px-1.5 text-rose-600">出错</span>}
        </div>
        {m.kind === 'prd' || m.kind === 'design' ? (
          <DocCard message={m} />
        ) : m.kind === 'build' ? (
          <BuildBody message={m} project={project} actions={actions} />
        ) : m.kind === 'race' ? (
          <div className="rounded-xl border border-brand-100 bg-brand-50/50 px-3.5 py-2.5">
            <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-brand-700">
              <Flag className="size-3.5" /> Race Mode
            </div>
            <Markdown>{m.content}</Markdown>
          </div>
        ) : (
          <div className="text-zinc-700">
            {m.content ? <Markdown className={cn(streaming && 'caret')}>{m.content}</Markdown> : streaming && <Thinking />}
          </div>
        )}
        {m.meta.handoff && m.status === 'done' && (
          <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-zinc-100 py-0.5 pr-2.5 pl-1 text-xs text-zinc-600">
            <AgentAvatar agent={m.meta.handoff} size={18} />
            交接给 @{AGENTS[m.meta.handoff].name}
          </div>
        )}
      </div>
    </div>
  );
}

function Thinking() {
  return (
    <span className="flex items-center gap-2 text-sm">
      <Spinner className="size-3.5 text-zinc-400" />
      <span className="shimmer">思考中…</span>
    </span>
  );
}

function DocCard({ message: m }: { message: Message }) {
  const [open, setOpen] = useState(false);
  const streaming = m.status === 'streaming';
  const expanded = open || streaming;
  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 border-b border-zinc-100 bg-zinc-50/60 px-3.5 py-2 text-left text-xs font-medium text-zinc-600"
      >
        <BookOpen className="size-3.5" />
        {m.kind === 'prd' ? '产品需求文档 (PRD)' : '技术设计文档'}
        {streaming && <Spinner className="ml-1 size-3" />}
        <span className="ml-auto">{expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}</span>
      </button>
      <div className={cn('relative px-3.5 py-2.5', !expanded && 'max-h-28 overflow-hidden')}>
        {m.content ? <Markdown className={cn(streaming && 'caret')}>{m.content}</Markdown> : <Thinking />}
        {!expanded && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-white" />}
      </div>
    </div>
  );
}

function BuildBody({ message: m, project, actions }: { message: Message; project: Project; actions: ChatActions }) {
  const steps = m.meta.steps ?? [];
  const streaming = m.status === 'streaming';
  return (
    <div className="space-y-2">
      <StepsCard steps={steps} streaming={streaming} onOpenFile={actions.onOpenFile} />
      {!streaming && m.content && <Markdown className="text-zinc-700">{m.content}</Markdown>}
      {m.meta.versionId && <VersionCard message={m} project={project} actions={actions} />}
    </div>
  );
}

const STEP_ICON: Record<Step['kind'], typeof FileCode2> = {
  note: PenLine,
  read_file: FileSearch,
  write_file: FileCode2,
  edit_file: FilePen,
  delete_file: FileX2,
  validate: ShieldCheck,
  finish: Check,
};

function StepsCard({ steps, streaming, onOpenFile }: { steps: Step[]; streaming: boolean; onOpenFile: (p: string) => void }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? streaming;
  const toolSteps = steps.filter((s) => s.kind !== 'note').length;
  const current = [...steps].reverse().find((s) => s.status === 'running');
  const lastNote = [...steps].reverse().find((s) => s.kind === 'note');

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
      <button onClick={() => setOpen(!expanded)} className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-xs">
        {streaming ? <LoaderCircle className="size-3.5 animate-spin text-brand-600" /> : <Check className="size-3.5 text-emerald-500" />}
        <span className={cn('font-medium', streaming ? 'shimmer' : 'text-zinc-700')}>
          {streaming
            ? current
              ? `${current.label} ${current.path ?? ''}`
              : lastNote?.label.slice(0, 40) || '工作中…'
            : `已处理 ${toolSteps} 个步骤`}
        </span>
        <span className="ml-auto text-zinc-400">{expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}</span>
      </button>
      {expanded && steps.length > 0 && (
        <ol className="space-y-1 border-t border-zinc-100 px-3.5 py-2.5">
          {steps.map((s) => {
            const Icon = STEP_ICON[s.kind];
            if (s.kind === 'note') {
              return (
                <li key={s.id} className="py-0.5 text-[13px] leading-relaxed whitespace-pre-wrap text-zinc-500">
                  {s.label.trim()}
                </li>
              );
            }
            return (
              <li key={s.id} className="text-xs">
                <div className="flex items-center gap-2">
                  {s.status === 'running' ? (
                    <Spinner className="size-3.5 text-brand-600" />
                  ) : (
                    <Icon className={cn('size-3.5', s.status === 'error' ? 'text-rose-500' : 'text-zinc-400')} />
                  )}
                  <span className="text-zinc-600">{s.label}</span>
                  {s.path && (
                    <button
                      onClick={() => onOpenFile(s.path!)}
                      className="truncate rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 hover:bg-brand-50 hover:text-brand-700"
                    >
                      {s.path}
                    </button>
                  )}
                  {s.lines !== undefined && <span className="text-zinc-400">{s.lines} 行</span>}
                  {s.detail && s.kind !== 'validate' && <span className={cn(s.status === 'error' ? 'text-rose-500' : 'text-zinc-400', 'truncate')}>{s.detail}</span>}
                </div>
                {s.kind === 'validate' && s.detail && (
                  <pre className="mt-1 ml-5 rounded-md bg-rose-50 px-2 py-1 text-[11px] whitespace-pre-wrap text-rose-700">{s.detail}</pre>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function VersionCard({ message: m, project, actions }: { message: Message; project: Project; actions: ChatActions }) {
  const isCurrent = project.currentVersionId === m.meta.versionId;
  return (
    <div className="mt-2 flex items-center gap-3 rounded-xl border border-zinc-200 bg-gradient-to-r from-white to-brand-50/40 px-3 py-2.5">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-xs font-bold text-brand-700">
        V{m.meta.versionNumber}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-zinc-800">
          Version {m.meta.versionNumber}: {m.meta.versionTitle}
        </div>
        <div className="text-xs text-zinc-400">{isCurrent ? '当前版本' : '历史版本'}</div>
      </div>
      <button
        onClick={() => actions.onPreviewVersion(m.meta.versionId!)}
        className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-600 hover:bg-white"
        title="预览此版本"
      >
        <Eye className="size-3.5" /> 预览
      </button>
      {!isCurrent && (
        <button
          onClick={() => actions.onRestoreVersion(m.meta.versionId!, m.meta.versionNumber!)}
          className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-600 hover:bg-white"
          title="恢复到此版本"
        >
          <RotateCcw className="size-3.5" /> 恢复
        </button>
      )}
    </div>
  );
}

export function ErrorList({ errors, dark, onClose }: { errors: string[]; dark?: boolean; onClose?: () => void }) {
  return (
    <div className={cn('mt-2 space-y-1 rounded-lg p-2 font-mono text-[11px]', dark ? 'bg-white/10 text-zinc-300' : 'bg-rose-50 text-rose-700')}>
      {onClose && (
        <button onClick={onClose} className="float-right">
          <X className="size-3" />
        </button>
      )}
      {errors.map((e, i) => (
        <div key={i} className="line-clamp-3 break-all">
          {e}
        </div>
      ))}
    </div>
  );
}
