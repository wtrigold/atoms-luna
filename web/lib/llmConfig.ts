import { useEffect, useState } from 'react';

/** Visitor-supplied model configuration. Stored only in this browser's localStorage. */
export interface LlmConfig {
  provider: 'anthropic' | 'openai';
  apiKey: string;
  baseURL?: string;
  smartModel?: string;
  fastModel?: string;
}

const KEY = 'atoms.llm';
const EVENT = 'atoms:llm-config';

export function getLlmConfig(): LlmConfig | null {
  try {
    const raw = localStorage.getItem(KEY);
    const cfg = raw ? (JSON.parse(raw) as LlmConfig) : null;
    return cfg?.apiKey ? cfg : null;
  } catch {
    return null;
  }
}

export function setLlmConfig(cfg: LlmConfig | null): void {
  if (cfg) localStorage.setItem(KEY, JSON.stringify(cfg));
  else localStorage.removeItem(KEY);
  window.dispatchEvent(new Event(EVENT));
}

export function useLlmConfig(): LlmConfig | null {
  const [cfg, setCfg] = useState(getLlmConfig);
  useEffect(() => {
    const update = () => setCfg(getLlmConfig());
    window.addEventListener(EVENT, update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener(EVENT, update);
      window.removeEventListener('storage', update);
    };
  }, []);
  return cfg;
}

export function describeConfig(cfg: LlmConfig): string {
  const model = cfg.smartModel || (cfg.provider === 'anthropic' ? 'claude-opus-5-5' : 'gpt-4.1');
  return model;
}

export const maskKey = (k: string) => (k.length > 12 ? `${k.slice(0, 6)}…${k.slice(-4)}` : '••••');
