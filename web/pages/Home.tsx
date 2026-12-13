import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { ArrowUp, Flag, Trash2, Sparkles } from 'lucide-react';
import { api, previewUrl } from '../api.ts';
import type { MeInfo, Mode, ProjectSummary, RaceBy } from '../../shared/types.ts';
import { AGENTS, type AgentId } from '../../shared/types.ts';
import { AgentAvatar, ConfirmDialog, Logo, Spinner, cn, timeAgo, useToast } from '../components/ui.tsx';
import { ModePicker, PlanToggle } from '../components/ModePicker.tsx';
import { createPortal } from 'react-dom';
import { ModelBadge, ModelSettingsDialog, acceptDemoMode, needsModelSetup } from '../components/ModelSettings.tsx';

const TEMPLATES = [
  { emoji: '🍅', label: '番茄钟', prompt: '做一个番茄钟专注计时器：25/5 分钟循环、可自定义时长、今日完成番茄数统计、结束时有提示音，界面温暖治愈。' },
  { emoji: '💰', label: '记账本', prompt: '做一个个人记账本：记录收入和支出（金额、分类、备注、日期），按月查看汇总，用图表展示各分类支出占比。' },
  { emoji: '🎮', label: '2048 游戏', prompt: '做一个 2048 小游戏：支持键盘方向键和手机滑动操作，有分数、最高分记录、重新开始，动画流畅。' },
  { emoji: '☕', label: '咖啡店官网', prompt: '为一家叫「晨光」的精品咖啡店做一个落地页：品牌故事、招牌菜单（带价格）、门店地址与营业时间、在线预约座位表单。' },
  { emoji: '✅', label: '习惯打卡', prompt: '做一个习惯打卡应用：可添加习惯，每天打卡，显示连续打卡天数和最近 30 天的热力图。' },
  { emoji: '📝', label: 'Markdown 笔记', prompt: '做一个 Markdown 笔记应用：左侧笔记列表可搜索，右侧编辑与实时预览分栏，自动保存。' },
];

export default function Home() {
  const navigate = useNavigate();
  const toast = useToast();
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<Mode>('team');
  const [race, setRace] = useState(0);
  const [plan, setPlan] = useState(false);
  const [raceBy, setRaceBy] = useState<RaceBy>('direction');
  const [raceMenu, setRaceMenu] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [me, setMe] = useState<MeInfo | null>(null);
  const [toDelete, setToDelete] = useState<ProjectSummary | null>(null);
  const [setupGate, setSetupGate] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const load = () => {
    api.listProjects().then(setProjects).catch(() => setProjects([]));
    api.me().then(setMe).catch(() => {});
  };
  useEffect(load, []);

  // Refresh cards while something is generating.
  useEffect(() => {
    if (!projects?.some((p) => p.status !== 'idle')) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [projects]);

  const submit = async () => {
    const text = prompt.trim();
    if (text.length < 2 || submitting) return;
    // No platform model and no visitor key: ask for a key instead of silently producing demo output.
    if (needsModelSetup(me)) {
      setSetupGate(true);
      return;
    }
    setSubmitting(true);
    try {
      const { id } = await api.createProject(text, mode, plan ? 0 : race, plan ? 'plan' : 'build', raceBy);
      navigate(`/project/${id}`);
    } catch (e) {
      toast('error', (e as Error).message);
      setSubmitting(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="min-h-full">
      <header className="sticky top-0 z-20 border-b border-zinc-200/60 bg-white/70 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-5">
          <Link to="/" className="flex items-center gap-2 font-semibold">
            <Logo />
            Atoms <span className="text-zinc-400">Demo</span>
          </Link>
          <ModelBadge me={me} />
          {setupGate &&
            createPortal(
              <ModelSettingsDialog
                me={me}
                onClose={() => setSetupGate(false)}
                gate={{
                  onSaved: () => void submit(),
                  onDemo: () => {
                    acceptDemoMode();
                    void submit();
                  },
                }}
              />,
              document.body,
            )}
        </div>
      </header>

      <section className="hero-glow">
        <div className="mx-auto max-w-3xl px-5 pt-16 pb-10 text-center">
          <div className="mb-5 flex items-center justify-center -space-x-2">
            {(Object.keys(AGENTS) as AgentId[]).map((a) => (
              <div key={a} className="rounded-full ring-2 ring-white">
                <AgentAvatar agent={a} size={34} />
              </div>
            ))}
          </div>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">把想法变成可运行的应用</h1>
          <p className="mt-3 text-zinc-500">
            你的 AI 团队 —— Mike 拆解任务、Emma 梳理需求、Bob 设计架构、Alex 编写并验证代码
          </p>

          <div className="mt-8 rounded-2xl border border-zinc-200 bg-white p-3 text-left shadow-[0_8px_40px_-12px_rgba(76,29,149,0.25)] focus-within:border-brand-200">
            <textarea
              ref={inputRef}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={onKeyDown}
              rows={3}
              autoFocus
              placeholder="描述你想做的应用，例如：一个帮我记录每天喝水量的小工具…"
              className="w-full resize-none bg-transparent px-2 py-1.5 text-[15px] outline-none placeholder:text-zinc-400"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ModePicker value={mode} onChange={setMode} disabled={race > 0} />
                <PlanToggle
                  value={plan}
                  onChange={(v) => {
                    setPlan(v);
                    if (v) setRace(0);
                  }}
                />
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setRaceMenu((v) => !v)}
                    className={cn(
                      'flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition',
                      race ? 'border-brand-200 bg-brand-50 text-brand-700' : 'border-zinc-200 text-zinc-500 hover:text-zinc-800',
                    )}
                    title="Race Mode：同一需求并行生成多个候选，比较后选出最好的"
                  >
                    <Flag className="size-3.5" />
                    {race ? `Race ×${race}${raceBy === 'model' ? ' · 模型' : ''}` : 'Race Mode'}
                  </button>
                  {raceMenu && (
                    <div className="absolute top-full left-0 z-10 mt-1 w-60 rounded-xl border border-zinc-200 bg-white p-1 shadow-lg">
                      <div className="m-1 mb-1.5 flex rounded-lg bg-zinc-100 p-0.5 text-xs" role="radiogroup" aria-label="Race 维度">
                        {(
                          [
                            ['direction', '比设计方向'],
                            ['model', '比模型'],
                          ] as const
                        ).map(([v, label]) => (
                          <button
                            key={v}
                            role="radio"
                            aria-checked={raceBy === v}
                            onClick={() => setRaceBy(v)}
                            className={cn(
                              'flex-1 rounded-md py-1 font-medium',
                              raceBy === v ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500',
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {[0, 2, 3].map((n) => (
                        <button
                          key={n}
                          onClick={() => {
                            setRace(n);
                            if (n) setPlan(false);
                            setRaceMenu(false);
                          }}
                          className={cn(
                            'block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-zinc-50',
                            race === n && 'bg-zinc-50 font-medium',
                          )}
                        >
                          {n === 0 ? '关闭' : `${n} 个候选并行`}
                          <div className="text-xs text-zinc-400">
                            {n === 0
                              ? '常规单线开发'
                              : raceBy === 'model'
                                ? `同一需求，${n === 2 ? '两' : '三'}个模型各做一版`
                                : `不同设计方向，消耗 ${n} 点额度`}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <button
                onClick={submit}
                disabled={prompt.trim().length < 2 || submitting}
                className="flex size-9 items-center justify-center rounded-xl bg-zinc-900 text-white transition hover:bg-zinc-700 disabled:bg-zinc-200"
                aria-label="开始生成"
              >
                {submitting ? <Spinner /> : <ArrowUp className="size-4" />}
              </button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {TEMPLATES.map((t) => (
              <button
                key={t.label}
                onClick={() => {
                  setPrompt(t.prompt);
                  inputRef.current?.focus();
                }}
                className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-600 transition hover:border-zinc-300 hover:text-zinc-900"
              >
                {t.emoji} {t.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 pb-16">
        <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold text-zinc-700">
          <Sparkles className="size-4 text-brand-500" /> 我的项目
        </h2>
        {projects === null ? (
          <div className="flex justify-center py-10 text-zinc-400">
            <Spinner />
          </div>
        ) : projects.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-200 py-12 text-center text-sm text-zinc-400">
            还没有项目，在上面描述一个想法开始吧
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((p) => (
              <ProjectCard key={p.id} project={p} onDelete={() => setToDelete(p)} />
            ))}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={!!toDelete}
        title="删除项目"
        description={`确定删除「${toDelete?.title}」吗？所有版本和对话都会被删除，无法恢复。`}
        confirmText="删除"
        danger
        onCancel={() => setToDelete(null)}
        onConfirm={async () => {
          const p = toDelete!;
          setToDelete(null);
          try {
            await api.deleteProject(p.id);
            setProjects((list) => list?.filter((x) => x.id !== p.id) ?? null);
            toast('success', '项目已删除');
          } catch (e) {
            toast('error', (e as Error).message);
          }
        }}
      />
    </div>
  );
}

function ProjectCard({ project: p, onDelete }: { project: ProjectSummary; onDelete: () => void }) {
  return (
    <Link
      to={`/project/${p.id}`}
      className="group relative overflow-hidden rounded-2xl border border-zinc-200 bg-white transition hover:-translate-y-0.5 hover:shadow-lg"
    >
      <div className="relative h-40 overflow-hidden bg-gradient-to-br from-brand-50 to-sky-50">
        {p.currentVersionId ? (
          <iframe
            src={previewUrl(p.currentVersionId)}
            title={p.title}
            sandbox="allow-scripts"
            loading="lazy"
            tabIndex={-1}
            className="pointer-events-none absolute top-0 left-0 h-[400%] w-[400%] origin-top-left scale-25 border-0 bg-white"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-zinc-400">
            {p.status !== 'idle' ? (
              <span className="flex items-center gap-2">
                <Spinner /> 生成中…
              </span>
            ) : (
              '暂无版本'
            )}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-zinc-100 px-4 py-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{p.title}</div>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-zinc-400">
            {timeAgo(p.updatedAt)}
            {p.currentVersionNumber && <span>· V{p.currentVersionNumber}</span>}
            {p.status === 'running' && <span className="text-brand-600">· 生成中</span>}
            {p.status === 'racing' && <span className="text-brand-600">· Race 待选择</span>}
            {p.publishSlug && <span className="text-emerald-600">· 已发布</span>}
          </div>
        </div>
        <button
          onClick={(e) => {
            e.preventDefault();
            onDelete();
          }}
          className="rounded-md p-1.5 text-zinc-300 opacity-0 transition group-hover:opacity-100 hover:bg-rose-50 hover:text-rose-500"
          aria-label="删除项目"
        >
          <Trash2 className="size-4" />
        </button>
      </div>
    </Link>
  );
}
