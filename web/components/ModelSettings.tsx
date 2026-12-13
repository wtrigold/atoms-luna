import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, KeyRound, ShieldCheck, X, XCircle, Zap } from 'lucide-react';
import { api } from '../api.ts';
import { describeConfig, getLlmConfig, maskKey, setLlmConfig, useLlmConfig, type LlmConfig } from '../lib/llmConfig.ts';
import type { MeInfo } from '../../shared/types.ts';
import { Spinner, cn, useToast } from './ui.tsx';

interface Preset {
  id: string;
  label: string;
  provider: LlmConfig['provider'];
  baseURL?: string;
  smart: string;
  fast: string;
  keyHint: string;
}

// Model names are editable starting points; providers rename models often.
const PRESETS: Preset[] = [
  { id: 'anthropic', label: 'Anthropic', provider: 'anthropic', smart: 'claude-opus-5-5', fast: 'claude-haiku-5-5', keyHint: 'sk-ant-…' },
  { id: 'deepseek', label: 'DeepSeek', provider: 'openai', baseURL: 'https://api.deepseek.com/v1', smart: 'deepseek-chat', fast: 'deepseek-chat', keyHint: 'sk-…' },
  { id: 'qwen', label: '通义千问', provider: 'openai', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', smart: 'qwen-plus', fast: 'qwen-turbo', keyHint: 'sk-…' },
  { id: 'openai', label: 'OpenAI', provider: 'openai', baseURL: 'https://api.openai.com/v1', smart: 'gpt-4.1', fast: 'gpt-4.1-mini', keyHint: 'sk-…' },
  { id: 'custom', label: '其他兼容接口', provider: 'openai', baseURL: '', smart: '', fast: '', keyHint: 'API Key' },
];

function presetFor(cfg: LlmConfig | null): Preset {
  if (!cfg) return PRESETS[0];
  if (cfg.provider === 'anthropic') return PRESETS[0];
  return PRESETS.find((p) => p.baseURL && p.baseURL === cfg.baseURL) ?? PRESETS[PRESETS.length - 1];
}

/** Header pill showing which model pays for generations; opens the settings dialog. */
export function ModelBadge({ me, compact }: { me: MeInfo | null; compact?: boolean }) {
  const cfg = useLlmConfig();
  const [open, setOpen] = useState(false);
  const remaining = me ? me.credits.limit - me.credits.used : null;
  const demo = me?.provider.name === 'mock';

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={cn(
          'flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition hover:shadow-sm',
          cfg ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-zinc-200 bg-white text-zinc-600',
        )}
        title="模型与 API Key 设置"
      >
        {cfg ? <KeyRound className="size-3.5" /> : <Zap className="size-3.5 text-amber-500" />}
        {cfg
          ? compact
            ? '自带 Key'
            : `自带 Key · ${describeConfig(cfg)}`
          : demo
            ? '演示模式 · 设置 Key'
            : remaining !== null
              ? `今日额度 ${remaining}/${me!.credits.limit}`
              : '模型设置'}
      </button>
      {/* Portal: the header uses backdrop-filter, which would trap a fixed-position dialog. */}
      {open && createPortal(<ModelSettingsDialog me={me} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

/**
 * `gate`: shown before a generation when no model is available (platform in demo
 * mode and no visitor key). Saving continues the generation; the visitor may also
 * explicitly continue with demo output. Closing cancels.
 */
export function ModelSettingsDialog({
  me,
  onClose,
  gate,
}: {
  me: MeInfo | null;
  onClose: () => void;
  gate?: { onSaved: () => void; onDemo: () => void };
}) {
  const toast = useToast();
  const saved = useLlmConfig();
  const [preset, setPreset] = useState<Preset>(presetFor(saved));
  const [apiKey, setApiKey] = useState(saved?.apiKey ?? '');
  const [baseURL, setBaseURL] = useState(saved?.baseURL ?? preset.baseURL ?? '');
  const [smartModel, setSmartModel] = useState(saved?.smartModel ?? '');
  const [fastModel, setFastModel] = useState(saved?.fastModel ?? '');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const choose = (p: Preset) => {
    setPreset(p);
    setBaseURL(p.baseURL ?? '');
    setSmartModel('');
    setFastModel('');
    setResult(null);
  };

  const build = (): LlmConfig => ({
    provider: preset.provider,
    apiKey: apiKey.trim(),
    baseURL: preset.provider === 'openai' ? baseURL.trim() || undefined : undefined,
    smartModel: smartModel.trim() || preset.smart || undefined,
    fastModel: fastModel.trim() || preset.fast || smartModel.trim() || undefined,
  });

  const valid = apiKey.trim().length >= 8 && (preset.provider === 'anthropic' || preset.id !== 'custom' || (baseURL.trim() && smartModel.trim()));

  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      const r = await api.testLlm(build());
      setResult(r.ok ? { ok: true, text: `连接成功：${r.model}，耗时 ${((r.ms ?? 0) / 1000).toFixed(1)} 秒` } : { ok: false, text: r.error ?? '连接失败' });
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const save = () => {
    setLlmConfig(build());
    toast('success', '已保存，之后的生成将使用你的 Key');
    onClose();
    gate?.onSaved();
  };

  const clear = () => {
    setLlmConfig(null);
    toast('success', me?.provider.name === 'mock' ? '已清除，回到演示模式' : '已清除，回到平台额度');
    onClose();
  };

  const input = 'w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm outline-none focus:border-brand-200 focus:ring-2 focus:ring-brand-50';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/30 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal aria-label="模型设置">
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-base font-semibold">{gate ? '先配置模型，再开始生成' : '模型设置'}</h3>
            <p className="mt-0.5 text-xs text-zinc-500">
              {gate
                ? '这个站点没有内置模型 Key，需要你自己的 Key 才能让 AI 团队真实生成应用。Key 只保存在你的浏览器里。'
                : me?.provider.name === 'mock'
                ? '当前是演示模式，生成的是固定示例应用。填入你自己的 Key，即可让 AI 团队真正为你写代码。'
                : `默认使用平台额度（${me?.provider.smartModel ?? ''}，每天 ${me?.credits.limit ?? ''} 次）。填入自己的 Key 后不受额度限制。`}
            </p>
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100" aria-label="关闭">
            <X className="size-4" />
          </button>
        </div>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => choose(p)}
              className={cn(
                'rounded-lg border px-2.5 py-1 text-xs transition',
                preset.id === p.id ? 'border-brand-200 bg-brand-50 font-medium text-brand-700' : 'border-zinc-200 text-zinc-600 hover:border-zinc-300',
              )}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="mt-4 space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-zinc-600">API Key</span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={preset.keyHint}
              autoComplete="off"
              className={cn(input, 'font-mono')}
            />
          </label>
          {preset.provider === 'openai' && (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600">Base URL</span>
              <input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} placeholder="https://api.example.com/v1" className={cn(input, 'font-mono')} />
            </label>
          )}
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600">编码模型（Alex）</span>
              <input value={smartModel} onChange={(e) => setSmartModel(e.target.value)} placeholder={preset.smart || '模型名称'} className={cn(input, 'font-mono')} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-600">规划模型（Mike 等）</span>
              <input value={fastModel} onChange={(e) => setFastModel(e.target.value)} placeholder={preset.fast || '同编码模型'} className={cn(input, 'font-mono')} />
            </label>
          </div>
        </div>

        {result && (
          <div className={cn('mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-xs', result.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')}>
            {result.ok ? <CheckCircle2 className="mt-px size-3.5 shrink-0" /> : <XCircle className="mt-px size-3.5 shrink-0" />}
            <span className="break-all">{result.text}</span>
          </div>
        )}

        <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-zinc-400">
          <ShieldCheck className="mt-px size-3.5 shrink-0" />
          Key 只保存在你的浏览器里，仅在你发起生成时随请求发送给服务端调用模型，服务端不会存储或记录它。
        </p>

        <div className="mt-4 flex items-center gap-2">
          {gate && (
            <button
              onClick={() => {
                onClose();
                gate.onDemo();
              }}
              className="mr-auto text-xs text-zinc-500 underline-offset-2 hover:text-zinc-800 hover:underline"
              title="不调用真实模型，生成一个固定的示例应用，用来体验完整流程"
            >
              先用演示模式看看流程
            </button>
          )}
          {saved && !gate && (
            <button onClick={clear} className="mr-auto text-xs text-zinc-500 hover:text-rose-600">
              清除（{maskKey(saved.apiKey)}）
            </button>
          )}
          <div className="ml-auto flex gap-2">
            <button
              onClick={test}
              disabled={!valid || testing}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-50 disabled:opacity-40"
            >
              {testing && <Spinner className="size-3.5" />} 测试连接
            </button>
            <button onClick={save} disabled={!valid} className="rounded-lg bg-zinc-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:bg-zinc-200">
              {gate ? '保存并开始生成' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const DEMO_OK = 'atoms.demoOk';

/** True when a generation would silently fall back to the offline demo provider. */
export function needsModelSetup(me: MeInfo | null): boolean {
  return me?.provider.name === 'mock' && !getLlmConfig() && sessionStorage.getItem(DEMO_OK) !== '1';
}

/** Remember (for this tab) that the visitor chose to continue with demo output. */
export function acceptDemoMode(): void {
  sessionStorage.setItem(DEMO_OK, '1');
}
