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

export const llm: LlmProvider = pickProvider();
export type * from './types.ts';
