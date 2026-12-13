import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  ArrowUpToLine,
  ChevronUp,
  ListOrdered,
  Pause,
  Trash2,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  FileCode2,
  FilePen,
  FileSearch,
  FileX2,
  GitCompare,
  ListChecks,
  MessageCircleQuestion,
  MonitorPlay,
  Search,
  Flag,
  History,
  LoaderCircle,
  MousePointerClick,
  PenLine,
  RotateCcw,
  ShieldCheck,
  Square,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react';
import { AGENTS, type Intent, type Message, type Mode, type Plan, type Project, type SelectedElement, type Step } from '../../shared/types.ts';
import { AgentAvatar, Markdown, Spinner, TokenBadge, cn } from './ui.tsx';
import { ModePicker, PlanToggle } from './ModePicker.tsx';
import type { MessageQueue, QueuedMessage } from '../lib/messageQueue.ts';

export interface ChatActions {
  onPreviewVersion: (versionId: string) => void;
  onRestoreVersion: (versionId: string, number: number) => void;
  onOpenFile: (path: string) => void;
  onCompareVersion: (versionId: string) => void;
  onApprovePlan: (messageId: string) => Promise<void>;
  onDeclinePlan: (messageId: string) => Promise<void>;
  /** Id of the only plan that can still be approved (latest pending, project idle). */
  actionablePlanId: string | null;
}

export function ChatPanel(props: {
  project: Project;
  messages: Message[];
  busy: boolean;
  actions: ChatActions;
  onSend: (text: string, mode: Mode, intent: Intent) => Promise<boolean>;
  onStop: () => void;
  selection: SelectedElement | null;
  onClearSelection: () => void;
  queue: MessageQueue;
  onSendNow: (id: string) => void;
}) {
  const { project, messages, busy } = props;
  // Keep the composer in plan mode while Mike is waiting for answers or approval.
  const lastAgentDone = [...messages].reverse().find((m) => m.role === 'agent');
  const planning =
    lastAgentDone?.kind === 'questions' || (lastAgentDone?.kind === 'plan' && lastAgentDone.meta.plan?.status === 'pending');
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
        selection={props.selection}
        onClearSelection={props.onClearSelection}
        planning={planning}
        queue={props.queue}
        onSendNow={props.onSendNow}
      />
    </div>
  );
}

function Composer(props: {
  defaultMode: Mode;
  busy: boolean;
  racing: boolean;
  onSend: (text: string, mode: Mode, intent: Intent) => Promise<boolean>;
  onStop: () => void;
  selection: SelectedElement | null;
  onClearSelection: () => void;
  planning: boolean;
  queue: MessageQueue;
  onSendNow: (id: string) => void;
}) {
  const [text, setText] = useState('');
  const [mode, setMode] = useState<Mode>(props.defaultMode);
  const [plan, setPlan] = useState(props.planning);

  useEffect(() => {
    setPlan(props.planning);
  }, [props.planning]);
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const disabled = props.racing;
  // While the team works (or earlier messages are still waiting) new messages join the queue.
  const queueing = props.busy || props.queue.items.length > 0;

  useEffect(() => {
    if (props.selection) ref.current?.focus();
  }, [props.selection]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const send = async () => {
    const t = text.trim();
    if (!t || disabled || sending) return;
    const intent = plan ? 'plan' : 'build';
    if (queueing) {
      props.queue.add({ text: t, mode, intent });
      setText('');
      return;
    }
    setSending(true);
    const ok = await props.onSend(t, mode, intent);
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
      {props.queue.items.length > 0 && <QueueList queue={props.queue} busy={props.busy} onSendNow={props.onSendNow} />}
      <div className="rounded-xl border border-zinc-200 bg-white px-2.5 py-2 focus-within:border-brand-200 focus-within:ring-2 focus-within:ring-brand-50">
        {props.selection && (
          <div className="mb-1.5 flex items-center gap-1.5">
            <ElementChip element={props.selection} />
            <button onClick={props.onClearSelection} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100" aria-label="取消选中元素">
              <X className="size-3.5" />
            </button>
          </div>
        )}
        <textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          placeholder={
            props.racing
              ? '请先在右侧选择一个 Race 候选…'
              : props.busy
                ? '团队工作中，新消息会排队，完成后自动发送…'
                : props.planning
                  ? '回答 Mike 的问题，或补充你的想法…'
                  : plan
                    ? '和 Mike 讨论你的想法，确认方案后再开始构建'
                    : props.selection
                      ? '描述你想对选中元素做的修改，例如：改成圆角绿色按钮'
                      : '描述你想要的修改，例如：加一个深色模式切换'
          }
          className="max-h-44 w-full resize-none bg-transparent px-1 py-1 text-sm outline-none placeholder:text-zinc-400"
        />
        <div className="mt-1 flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <ModePicker value={mode} onChange={setMode} />
            <PlanToggle value={plan} onChange={setPlan} />
          </div>
          {props.busy && !text.trim() ? (
            <button
              onClick={props.onStop}
              className="flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
            >
              <Square className="size-3 fill-current" /> 停止
            </button>
          ) : queueing ? (
            <button
              onClick={send}
              disabled={!text.trim() || disabled}
              className="flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700 disabled:bg-zinc-200"
            >
              <ListOrdered className="size-3.5" /> 加入队列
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

function QueueList({ queue, busy, onSendNow }: { queue: MessageQueue; busy: boolean; onSendNow: (id: string) => void }) {
  return (
    <div className="mb-2 rounded-xl border border-zinc-200 bg-zinc-50" data-testid="message-queue">
      <div className="flex items-center gap-1.5 px-3 pt-2 pb-1 text-[11px] font-medium text-zinc-500">
        <ListOrdered className="size-3.5" />
        排队中的消息 · {queue.items.length}
        {queue.paused ? (
          <button onClick={queue.resume} className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-amber-700 hover:bg-amber-50">
            <Pause className="size-3" /> 已暂停，点击继续
          </button>
        ) : (
          <span className="ml-auto text-zinc-400">{busy ? '当前任务完成后依次发送' : '即将发送…'}</span>
        )}
      </div>
      <ul className="max-h-40 space-y-1 overflow-y-auto px-1.5 pb-1.5">
        {queue.items.map((item, i) => (
          <QueueItem key={item.id} item={item} first={i === 0} queue={queue} busy={busy} onSendNow={onSendNow} />
        ))}
      </ul>
    </div>
  );
}

function QueueItem(props: { item: QueuedMessage; first: boolean; queue: MessageQueue; busy: boolean; onSendNow: (id: string) => void }) {
  const { item, queue } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.text);
  const save = () => {
    const t = draft.trim();
    if (t) queue.update(item.id, t);
    else setDraft(item.text);
    setEditing(false);
  };
  const btn = 'rounded p-1 text-zinc-400 hover:bg-white hover:text-zinc-700';
  return (
    <li className="group flex items-start gap-1.5 rounded-lg bg-white px-2 py-1.5 text-xs shadow-xs">
      {item.intent === 'plan' && <ListChecks className="mt-0.5 size-3.5 shrink-0 text-amber-600" aria-label="Plan" />}
      {editing ? (
        <textarea
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              save();
            }
            if (e.key === 'Escape') {
              setDraft(item.text);
              setEditing(false);
            }
          }}
          rows={2}
          className="min-w-0 flex-1 resize-none rounded border border-zinc-200 px-1.5 py-1 outline-none"
        />
      ) : (
        <button onClick={() => setEditing(true)} className="min-w-0 flex-1 text-left break-words whitespace-pre-wrap text-zinc-700" title="点击编辑">
          {item.text}
        </button>
      )}
      <div className="flex shrink-0 items-center opacity-70 group-hover:opacity-100">
        {!props.first && (
          <button onClick={() => queue.moveUp(item.id)} className={btn} aria-label="上移" title="上移">
            <ChevronUp className="size-3.5" />
          </button>
        )}
        {props.busy && (
          <button onClick={() => props.onSendNow(item.id)} className={btn} aria-label="立即发送" title="停止当前任务并立即发送这条">
            <ArrowUpToLine className="size-3.5" />
          </button>
        )}
        <button onClick={() => setEditing(true)} className={btn} aria-label="编辑" title="编辑">
          <PenLine className="size-3.5" />
        </button>
        <button onClick={() => queue.remove(item.id)} className={btn} aria-label="删除" title="删除">
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </li>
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
          {m.meta.intent === 'plan' && (
            <div className="mb-1 flex items-center gap-1.5 text-xs text-amber-300">
              <ListChecks className="size-3.5" /> Plan
            </div>
          )}
          {m.meta.element && (
            <div className="mb-1.5">
              <ElementChip element={m.meta.element} dark />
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
          <TokenBadge
            usage={m.meta.usage}
            className="ml-auto"
            extra={[m.meta.model && `模型 ${m.meta.model}`, m.meta.usage && (m.meta.ownKey ? '由你的 Key 支付' : '使用平台额度')]}
          />
          {m.status === 'stopped' && <span className="rounded bg-zinc-100 px-1.5 text-zinc-500">已停止</span>}
          {m.status === 'error' && <span className="rounded bg-rose-50 px-1.5 text-rose-600">出错</span>}
        </div>
        {m.kind === 'prd' || m.kind === 'design' ? (
          <DocCard message={m} />
        ) : m.kind === 'build' ? (
          <BuildBody message={m} project={project} actions={actions} />
        ) : m.kind === 'plan' && m.meta.plan ? (
          <>
            {m.content && <Markdown className="mb-2 text-zinc-700">{m.content}</Markdown>}
            <PlanCard message={m} plan={m.meta.plan} actions={actions} />
          </>
        ) : m.kind === 'questions' && m.meta.questions ? (
          <>
            {m.content && <Markdown className="mb-2 text-zinc-700">{m.content}</Markdown>}
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 px-3.5 py-2.5">
              <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-amber-700">
                <MessageCircleQuestion className="size-3.5" /> 需要你确认
              </div>
              <ol className="list-decimal space-y-1 pl-5 text-sm text-zinc-700">
                {m.meta.questions.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ol>
            </div>
          </>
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

const PLAN_STATUS: Record<Plan['status'], { label: string; cls: string }> = {
  pending: { label: '待确认', cls: 'bg-amber-100 text-amber-700' },
  approved: { label: '已批准', cls: 'bg-emerald-100 text-emerald-700' },
  declined: { label: '已拒绝', cls: 'bg-zinc-100 text-zinc-500' },
  superseded: { label: '已被新方案替代', cls: 'bg-zinc-100 text-zinc-500' },
};

function PlanCard({ message: m, plan, actions }: { message: Message; plan: Plan; actions: ChatActions }) {
  const [pending, setPending] = useState<'approve' | 'decline' | null>(null);
  const actionable = actions.actionablePlanId === m.id && plan.status === 'pending';
  const status = PLAN_STATUS[plan.status];
  const act = async (kind: 'approve' | 'decline') => {
    setPending(kind);
    try {
      await (kind === 'approve' ? actions.onApprovePlan(m.id) : actions.onDeclinePlan(m.id));
    } finally {
      setPending(null);
    }
  };
  return (
    <div
      className={cn('overflow-hidden rounded-xl border bg-white', plan.status === 'pending' ? 'border-amber-200' : 'border-zinc-200')}
      data-testid="plan-card"
    >
      <div className="flex items-center gap-2 border-b border-zinc-100 bg-zinc-50/60 px-3.5 py-2">
        <ListChecks className="size-3.5 text-zinc-500" />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-800">{plan.title}</span>
        <span className={cn('rounded px-1.5 py-0.5 text-[11px] font-medium', status.cls)}>{status.label}</span>
      </div>
      <div className={cn('px-3.5 py-2.5', plan.status === 'superseded' && 'opacity-60')}>
        {plan.summary && <p className="mb-2 text-sm text-zinc-600">{plan.summary}</p>}
        <ol className="space-y-1.5">
          {plan.steps.map((s, i) => (
            <li key={i} className="flex gap-2 text-sm">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[11px] font-medium text-zinc-500">
                {i + 1}
              </span>
              <span className="min-w-0">
                <span className="font-medium text-zinc-800">{s.title}</span>
                {s.detail && <span className="text-zinc-500"> — {s.detail}</span>}
              </span>
            </li>
          ))}
        </ol>
      </div>
      {actionable && (
        <div className="flex items-center gap-2 border-t border-zinc-100 px-3.5 py-2">
          <button
            onClick={() => act('approve')}
            disabled={!!pending}
            className="flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
          >
            {pending === 'approve' ? <Spinner className="size-3" /> : <Check className="size-3.5" />} 批准并开始构建
          </button>
          <button
            onClick={() => act('decline')}
            disabled={!!pending}
            className="rounded-lg px-3 py-1.5 text-xs font-medium text-zinc-500 hover:bg-zinc-100 disabled:opacity-50"
          >
            拒绝
          </button>
          <span className="ml-auto text-[11px] text-zinc-400">也可以直接回复来修改方案</span>
        </div>
      )}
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
  test_app: MonitorPlay,
  search_files: Search,
};

// Steps whose detail is a multi-line report rather than a short inline note.
const BLOCK_DETAIL = new Set<Step['kind']>(['validate', 'test_app']);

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
                  {s.detail && !BLOCK_DETAIL.has(s.kind) && <span className={cn(s.status === 'error' ? 'text-rose-500' : 'text-zinc-400', 'truncate')}>{s.detail}</span>}
                </div>
                {BLOCK_DETAIL.has(s.kind) && s.detail && (
                  <pre
                    className={cn(
                      'mt-1 ml-5 rounded-md px-2 py-1 text-[11px] whitespace-pre-wrap',
                      s.status === 'error' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-800',
                    )}
                  >
                    {s.detail}
                  </pre>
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
      {m.meta.versionNumber! > 1 && (
        <button
          onClick={() => actions.onCompareVersion(m.meta.versionId!)}
          className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-600 hover:bg-white"
          title="查看相对上一版本的代码改动"
        >
          <GitCompare className="size-3.5" /> 改动
        </button>
      )}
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

function ElementChip({ element, dark }: { element: SelectedElement; dark?: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]',
        dark ? 'bg-white/15 text-zinc-200' : 'bg-brand-50 text-brand-700',
      )}
      title={element.selector}
    >
      <MousePointerClick className="size-3 shrink-0" />
      <code className="font-mono">{element.label}</code>
      {element.text && <span className="truncate opacity-80">「{element.text.slice(0, 24)}」</span>}
    </span>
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
