import { isPrivateHostname } from '../lib/net.ts';
import { createAnthropicProvider } from './anthropic.ts';
import { createOpenAIProvider } from './openai.ts';
import { createMockProvider } from './mock.ts';
import type { LlmProvider } from './types.ts';

function pickProvider(): LlmProvider {
  const explicit = (process.env.LLM_PROVIDER || '').toLowerCase();
  if (explicit === 'mock') return createMockProvider();
  if (explicit === 'openai') return createOpenAIProvider();
  if (explicit === 'anthropic') return createAnthropicProvider();
  // Auto-detect from available credentials.
  if (process.env.ANTHROPIC_API_KEY) return createAnthropicProvider();
  if (process.env.OPENAI_API_KEY) return createOpenAIProvider();
  console.warn('[llm] No API key configured, falling back to the offline mock provider.');
  return createMockProvider();
}

/** The platform's own provider (server-side key, or mock when none is configured). */
export const llm: LlmProvider = pickProvider();

/** A visitor-supplied model configuration ("bring your own key"). Never persisted. */
export interface UserLlmConfig {
  provider: 'anthropic' | 'openai';
  apiKey: string;
  baseURL?: string;
  smartModel?: string;
  fastModel?: string;
}

/**
 * Reject base URLs that would let a visitor make the server call internal
 * addresses (SSRF). Only public https endpoints are allowed.
 */
export function checkBaseURL(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'Base URL 格式不正确';
  }
  if (url.protocol !== 'https:') return 'Base URL 必须以 https:// 开头';
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isPrivateHostname(host)) return 'Base URL 不能指向内网地址';
  return null;
}

export function providerFromUserConfig(cfg: UserLlmConfig): LlmProvider {
  const o = {
    apiKey: cfg.apiKey,
    baseURL: cfg.baseURL || undefined,
    smartModel: cfg.smartModel || undefined,
    fastModel: cfg.fastModel || undefined,
  };
  const p = cfg.provider === 'anthropic' ? createAnthropicProvider(o) : createOpenAIProvider(o);
  return { ...p, name: `${p.name} (自带 Key)`, ownKey: true };
}

/** The same provider, but with a different model on the smart tier (used by Race by model). */
export function withSmartModel(p: LlmProvider, model: string): LlmProvider {
  return {
    ...p,
    models: { ...p.models, smart: model },
    createSession: (opts) => p.createSession(opts.tier === 'smart' ? { ...opts, model } : opts),
  };
}

/** Distinct coding models a provider can race against each other, strongest first. */
export function raceModels(p: LlmProvider): string[] {
  const list =
    p.name === 'mock'
      ? ['mock-opus', 'mock-sonnet', 'mock-haiku']
      : p.name.startsWith('anthropic')
        ? [p.models.smart, 'claude-sonnet-5-5', 'claude-haiku-5-5']
        : [p.models.smart, p.models.fast];
  return [...new Set(list.filter(Boolean))];
}

export type * from './types.ts';
