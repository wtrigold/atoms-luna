import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Code2, Eye, History, Pencil, Trophy } from 'lucide-react';
import { api } from '../api.ts';
import { useProjectStream } from '../lib/useProjectStream.ts';
import type { Files, MeInfo, Mode, RaceCandidate, VersionInfo } from '../../shared/types.ts';
import { ChatPanel, type ChatActions } from '../components/Chat.tsx';
import { PreviewPanel, PreviewToolbar, type Device } from '../components/PreviewPanel.tsx';
import { CodePanel } from '../components/CodePanel.tsx';
import { HistoryDrawer } from '../components/HistoryDrawer.tsx';
import { PublishButton } from '../components/PublishButton.tsx';
import { RacePanel } from '../components/RacePanel.tsx';
import { ModelBadge } from '../components/ModelSettings.tsx';
import { ConfirmDialog, Logo, Spinner, cn, useToast } from '../components/ui.tsx';

type Tab = 'preview' | 'code' | 'race';

export default function Workspace() {
  const { id } = useParams<{ id: string }>();
  const projectId = id!;
  const state = useProjectStream(projectId);
  const toast = useToast();
  const navigate = useNavigate();
  const { project, messages, versions, race, live } = state;

  const [tab, setTab] = useState<Tab>('preview');
  const [device, setDevice] = useState<Device>('desktop');
  const [reloadKey, setReloadKey] = useState(0);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [viewingFiles, setViewingFiles] = useState<Files | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<VersionInfo | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [me, setMe] = useState<MeInfo | null>(null);

  useEffect(() => {
    api.me().then(setMe).catch(() => {});
  }, [project?.currentVersionId]);

  const busy = project?.status === 'running' || race?.status === 'running';
  const racePending = project?.status === 'racing' && race?.status !== 'selected';
  const viewingOld = viewingId && viewingId !== project?.currentVersionId ? (versions.find((v) => v.id === viewingId) ?? null) : null;

  // Race in progress takes over the right panel; jump back to preview once a candidate is chosen.
  useEffect(() => {
    if (racePending) setTab('race');
    else setTab((t) => (t === 'race' ? 'preview' : t));
  }, [racePending]);

  // A new version landed: show latest.
  useEffect(() => {
    if (state.versionTick) setViewingId(null);
  }, [state.versionTick]);

  // Follow the file Alex is writing.
  useEffect(() => {
    if (live?.writingPath) setSelectedFile(live.writingPath);
  }, [live?.writingPath]);

  useEffect(() => {
    if (project) document.title = `${project.title} · Atoms Demo`;
  }, [project?.title]);

  useEffect(() => {
    if (!viewingOld) {
      setViewingFiles(null);
      return;
    }
    let cancelled = false;
    api
      .getVersion(projectId, viewingOld.id)
      .then((v) => !cancelled && setViewingFiles(v.files))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [viewingOld?.id, projectId]);

  const codeFiles = viewingOld ? (viewingFiles ?? {}) : (live?.files ?? state.files);
  const codeLabel = viewingOld ? `Version ${viewingOld.number}` : live ? '工作区（实时）' : '当前版本';

  const send = useCallback(
    async (text: string, mode: Mode, errors?: string[]) => {
      try {
        await api.sendMessage(projectId, text, mode, errors);
        setViewingId(null);
        return true;
      } catch (e) {
        toast('error', (e as Error).message);
        return false;
      }
    },
    [projectId, toast],
  );

  const actions: ChatActions = useMemo(
    () => ({
      onPreviewVersion: (vid) => {
        setViewingId(vid);
        setTab('preview');
      },
      onRestoreVersion: (vid) => {
        const v = versions.find((x) => x.id === vid);
        if (v) setRestoreTarget(v);
      },
      onOpenFile: (path) => {
        setSelectedFile(path);
        setTab('code');
      },
    }),
    [versions],
  );

  const doRestore = async (v: VersionInfo) => {
    setRestoreTarget(null);
    try {
      await api.restoreVersion(projectId, v.id);
      setViewingId(null);
      toast('success', `已恢复到 Version ${v.number}`);
    } catch (e) {
      toast('error', (e as Error).message);
    }
  };

  const selectCandidate = async (c: RaceCandidate) => {
    try {
      await api.selectCandidate(projectId, c.id);
      toast('success', `已选择 ${c.label}`);
    } catch (e) {
      toast('error', (e as Error).message);
    }
  };

  if (state.status === 'not_found') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-zinc-500">
        <div>项目不存在，或不属于当前浏览器。</div>
        <Link to="/" className="text-sm text-brand-600 hover:underline">
          返回首页
        </Link>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="flex h-full items-center justify-center text-zinc-400">
        <Spinner className="size-5" />
      </div>
    );
  }

  const previewVersionId = viewingId ?? project.currentVersionId;

  return (
    <div className="flex h-full flex-col bg-white">
      {/* Top bar */}
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-zinc-200 px-3">
        <button onClick={() => navigate('/')} className="flex items-center gap-1.5 rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100" aria-label="返回首页">
          <ArrowLeft className="size-4" />
          <Logo className="size-5" />
        </button>
        <div className="flex min-w-0 items-center gap-1.5">
          {editingTitle ? (
            <TitleEditor
              initial={project.title}
              onDone={async (title) => {
                setEditingTitle(false);
                if (title && title !== project.title) await api.renameProject(project.id, title).catch((e) => toast('error', e.message));
              }}
            />
          ) : (
            <button onClick={() => setEditingTitle(true)} className="group flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-zinc-100">
              <span className="truncate text-sm font-semibold">{project.title}</span>
              <Pencil className="size-3 shrink-0 text-zinc-300 group-hover:text-zinc-500" />
            </button>
          )}
          <button
            onClick={() => setHistoryOpen((v) => !v)}
            className={cn('flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100', historyOpen && 'bg-zinc-100 text-zinc-900')}
            title="版本历史"
          >
            <History className="size-3.5" />
            {versions.length > 0 && `V${versions.find((v) => v.id === project.currentVersionId)?.number ?? ''}`}
          </button>
          {busy && (
            <span className="flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700">
              <Spinner className="size-3" /> 生成中
            </span>
          )}
        </div>

        <div className="mx-auto flex rounded-lg bg-zinc-100 p-0.5">
          {racePending && <TabButton active={tab === 'race'} onClick={() => setTab('race')} icon={Trophy} label="Race" />}
          <TabButton active={tab === 'preview'} onClick={() => setTab('preview')} icon={Eye} label="预览" />
          <TabButton active={tab === 'code'} onClick={() => setTab('code')} icon={Code2} label="代码" />
        </div>

        <div className="flex items-center gap-2">
          {tab === 'preview' && <PreviewToolbar device={device} onDevice={setDevice} onRefresh={() => setReloadKey((k) => k + 1)} versionId={previewVersionId} />}
          <ModelBadge me={me} compact />
          <PublishButton project={project} versions={versions} />
        </div>
      </header>

      {state.status === 'error' && (
        <div className="bg-amber-50 px-4 py-1.5 text-center text-xs text-amber-700">与服务器的连接中断，正在重连…</div>
      )}

      <div className="flex min-h-0 flex-1">
        <section className="flex w-[400px] shrink-0 flex-col border-r border-zinc-200 bg-zinc-50/50 lg:w-[440px]">
          <ChatPanel
            project={project}
            messages={messages}
            busy={busy}
            actions={actions}
            onSend={(t, m) => send(t, m)}
            onStop={() => api.stop(projectId).catch(() => {})}
          />
        </section>

        <section className="relative min-w-0 flex-1">
          {tab === 'race' && race ? (
            <RacePanel race={race} onSelect={selectCandidate} />
          ) : tab === 'code' ? (
            <CodePanel files={codeFiles} selected={selectedFile} onSelect={setSelectedFile} writingPath={viewingOld ? null : (live?.writingPath ?? null)} label={codeLabel} />
          ) : (
            <PreviewPanel
              versionId={previewVersionId}
              viewingOld={viewingOld}
              reloadKey={reloadKey + state.versionTick * 1000}
              device={device}
              busy={busy}
              messages={messages}
              onBackToLatest={() => setViewingId(null)}
              onRestore={(v) => setRestoreTarget(v)}
              onResolve={(errors) => send(`修复预览中出现的 ${errors.length} 个错误`, 'engineer', errors)}
            />
          )}
          <HistoryDrawer
            open={historyOpen}
            versions={versions}
            currentId={project.currentVersionId}
            viewingId={viewingId}
            busy={busy}
            onClose={() => setHistoryOpen(false)}
            onPreview={(v) => {
              setViewingId(v.id === project.currentVersionId ? null : v.id);
              if (tab === 'race') setTab('preview');
            }}
            onRestore={(v) => setRestoreTarget(v)}
          />
        </section>
      </div>

      <ConfirmDialog
        open={!!restoreTarget}
        title={`恢复到 Version ${restoreTarget?.number}？`}
        description={
          <>
            将以「{restoreTarget?.title}」的代码创建一个新版本。当前版本仍保留在历史中，随时可以再恢复回来。
          </>
        }
        confirmText="恢复"
        onCancel={() => setRestoreTarget(null)}
        onConfirm={() => doRestore(restoreTarget!)}
      />
    </div>
  );
}

function TabButton(props: { active: boolean; onClick: () => void; icon: typeof Eye; label: string }) {
  return (
    <button
      onClick={props.onClick}
      className={cn(
        'flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition',
        props.active ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500 hover:text-zinc-800',
      )}
    >
      <props.icon className="size-3.5" />
      {props.label}
    </button>
  );
}

function TitleEditor({ initial, onDone }: { initial: string; onDone: (title: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <input
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => onDone(value.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onDone(value.trim());
        if (e.key === 'Escape') onDone(initial);
      }}
      maxLength={60}
      className="w-56 rounded-md border border-brand-200 px-2 py-1 text-sm font-semibold outline-none ring-2 ring-brand-50"
    />
  );
}
