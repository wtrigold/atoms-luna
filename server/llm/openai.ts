import OpenAI from 'openai';
import { ToolInputAccumulator, parsePartial } from './partial.ts';
import type { ProviderOverrides } from './anthropic.ts';
import type { ChatSession, LlmProvider, SessionOptions, StopReason, TokenUsage, ToolResult, TurnHandlers, TurnResult } from './types.ts';

/**
 * Any OpenAI-compatible Chat Completions endpoint (OpenAI, DeepSeek, Qwen/DashScope,
 * Moonshot, OpenRouter, ...). Configure with OPENAI_BASE_URL / OPENAI_API_KEY.
 */
export function createOpenAIProvider(o: ProviderOverrides = {}): LlmProvider {
  const client = new OpenAI({
    apiKey: o.apiKey ?? process.env.OPENAI_API_KEY,
    baseURL: (o.apiKey ? o.baseURL : process.env.OPENAI_BASE_URL) || undefined,
    maxRetries: 2,
  });
  const smart = o.smartModel || (o.apiKey ? '' : process.env.OPENAI_MODEL_SMART) || 'gpt-4.1';
  const models = {
    smart,
    fast: o.fastModel || (o.apiKey ? '' : process.env.OPENAI_MODEL_FAST) || (o.smartModel ? smart : 'gpt-4.1-mini'),
  };
  return {
    name: 'openai-compatible',
    models,
    createSession(opts) {
      return new OpenAISession(client, opts.model ?? (opts.tier === 'smart' ? models.smart : models.fast), opts);
    },
  };
}

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

class OpenAISession implements ChatSession {
  private messages: ChatMessage[];
  private client: OpenAI;
  private model: string;
  private opts: SessionOptions;
  /** Ask for usage in the stream; dropped if a gateway rejects the option. */
  private streamUsage = true;

  constructor(client: OpenAI, model: string, opts: SessionOptions) {
    this.client = client;
    this.model = model;
    this.opts = opts;
    this.messages = [{ role: 'system', content: opts.system }];
  }

  async send(input: string | ToolResult[], handlers: TurnHandlers = {}): Promise<TurnResult> {
    if (typeof input === 'string') {
      this.messages.push({ role: 'user', content: input });
    } else {
      for (const r of input) {
        this.messages.push({ role: 'tool', tool_call_id: r.id, content: r.isError ? `ERROR: ${r.content}` : r.content });
      }
    }

    const tools = (this.opts.tools ?? []).map((t) => ({
      type: 'function' as const,
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));

    const create = () =>
      this.client.chat.completions.create(
        {
          model: this.model,
          messages: this.messages,
          max_tokens: this.opts.maxTokens ?? 16000,
          stream: true,
          ...(this.streamUsage ? { stream_options: { include_usage: true } } : {}),
          ...(tools.length ? { tools } : {}),
        },
        { signal: this.opts.signal },
      );
    let stream;
    try {
      stream = await create();
    } catch (err) {
      if (!(err instanceof OpenAI.BadRequestError) || !this.streamUsage) throw err;
      console.warn('[openai] request rejected, retrying without stream usage:', err.message);
      this.streamUsage = false;
      stream = await create();
    }

    const acc = new ToolInputAccumulator();
    const calls = new Map<number, { id: string; name: string }>();
    let text = '';
    let finish: string | null = null;
    let usage: TokenUsage | undefined;

    for await (const chunk of stream) {
      // With include_usage the final chunk carries usage and no choices.
      if (chunk.usage) {
        const cached = (chunk.usage as { prompt_tokens_details?: { cached_tokens?: number } }).prompt_tokens_details?.cached_tokens ?? 0;
        usage = {
          input: Math.max(0, (chunk.usage.prompt_tokens ?? 0) - cached),
          output: chunk.usage.completion_tokens ?? 0,
          cacheRead: cached,
        };
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      if (delta.content) {
        text += delta.content;
        handlers.onText?.(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        let call = calls.get(tc.index);
        if (!call) {
          call = { id: tc.id || `call_${tc.index}_${Date.now()}`, name: tc.function?.name || '' };
          calls.set(tc.index, call);
          acc.start(call.id, call.name);
          if (call.name) handlers.onToolStart?.(call.id, call.name);
        } else if (tc.function?.name && !call.name) {
          call.name = tc.function.name;
        }
        if (tc.function?.arguments) acc.append(call.id, tc.function.arguments, handlers.onToolInput);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }

    const toolCalls = [...calls.values()].map((c) => {
      const raw = acc.raw(c.id);
      let input: unknown;
      try {
        input = JSON.parse(raw || '{}');
      } catch {
        input = parsePartial(raw) ?? {};
      }
      return { id: c.id, name: c.name, input, rawInput: raw };
    });

    this.messages.push({
      role: 'assistant',
      content: text || null,
      ...(toolCalls.length
        ? {
            tool_calls: toolCalls.map((c) => ({
              id: c.id,
              type: 'function' as const,
              function: { name: c.name, arguments: c.rawInput || '{}' },
            })),
          }
        : {}),
    });

    return { text, toolCalls, stopReason: mapStop(finish, toolCalls.length > 0), usage };
  }
}

function mapStop(reason: string | null, hasTools: boolean): StopReason {
  if (reason === 'length') return 'max_tokens';
  if (reason === 'content_filter') return 'refusal';
  if (reason === 'tool_calls' || hasTools) return 'tool_use';
  if (reason === 'stop') return 'end';
  return 'other';
}
