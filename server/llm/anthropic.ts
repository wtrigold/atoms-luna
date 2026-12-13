import Anthropic from '@anthropic-ai/sdk';
import { ToolInputAccumulator, parsePartial } from './partial.ts';
import type { ChatSession, LlmProvider, SessionOptions, StopReason, ToolResult, TurnHandlers, TurnResult } from './types.ts';

// Models that support the server-side refusal fallback and progress-update thinking display.
const FALLBACK_MODELS = /^claude-(opus-5-5|sonnet-5-5|opus-5|fable-5)/;
const UPDATES_DISPLAY_MODELS = /^claude-(opus-5-5|sonnet-5-5|fable-5)/;

export interface ProviderOverrides {
  apiKey?: string;
  baseURL?: string;
  smartModel?: string;
  fastModel?: string;
}

export function createAnthropicProvider(o: ProviderOverrides = {}): LlmProvider {
  const client = new Anthropic({
    maxRetries: 2,
    ...(o.apiKey ? { apiKey: o.apiKey } : {}),
    ...(o.baseURL ? { baseURL: o.baseURL } : {}),
  });
  const models = {
    smart: o.smartModel || process.env.ANTHROPIC_MODEL_SMART || 'claude-opus-5-5',
    fast: o.fastModel || process.env.ANTHROPIC_MODEL_FAST || 'claude-haiku-5-5',
  };

  return {
    name: 'anthropic',
    models,
    createSession(opts) {
      return new AnthropicSession(client, opts.model ?? (opts.tier === 'smart' ? models.smart : models.fast), opts);
    },
  };
}

class AnthropicSession implements ChatSession {
  private messages: Anthropic.Beta.BetaMessageParam[] = [];
  private client: Anthropic;
  private model: string;
  private opts: SessionOptions;

  constructor(client: Anthropic, model: string, opts: SessionOptions) {
    this.client = client;
    this.model = model;
    this.opts = opts;
  }

  /** Optional extras (betas, fallbacks, progress updates, eager streaming, caching) are dropped in basic mode. */
  private basic = process.env.ANTHROPIC_BASIC_PARAMS === '1';

  private buildParams(): Record<string, unknown> {
    const extras = !this.basic;
    const betas: string[] = [];
    const useUpdates = extras && UPDATES_DISPLAY_MODELS.test(this.model) && !!this.opts.tools?.length;
    if (useUpdates) betas.push('thinking-display-updates-2026-08-18');
    const useFallback = extras && FALLBACK_MODELS.test(this.model);
    if (useFallback) betas.push('server-side-fallback-2026-07-01');

    const tools = (this.opts.tools ?? []).map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
      ...(extras && t.streamInput ? { eager_input_streaming: true } : {}),
    }));

    return {
      model: this.model,
      max_tokens: this.opts.maxTokens ?? 32000,
      system: this.opts.system,
      messages: this.messages,
      ...(extras ? { cache_control: { type: 'ephemeral' } } : {}),
      thinking: { type: 'adaptive', ...(useUpdates ? { display: 'updates' } : {}) },
      output_config: { effort: this.opts.effort ?? 'medium' },
      ...(tools.length ? { tools } : {}),
      ...(betas.length ? { betas } : {}),
      ...(useFallback ? { fallbacks: 'default' } : {}),
    };
  }

  async send(input: string | ToolResult[], handlers: TurnHandlers = {}): Promise<TurnResult> {
    if (typeof input === 'string') {
      this.messages.push({ role: 'user', content: input });
    } else {
      this.messages.push({
        role: 'user',
        content: input.map((r) => ({
          type: 'tool_result' as const,
          tool_use_id: r.id,
          content: r.content,
          ...(r.isError ? { is_error: true } : {}),
        })),
      });
    }

    const acc = new ToolInputAccumulator();
    let text = '';
    let attempt = 0;
    // Retry a turn whose tool input could not be parsed or whose connection dropped;
    // typed API errors (auth, rate limit, 4xx) are rethrown.
    for (;;) {
      text = '';
      const stream = this.client.beta.messages.stream(this.buildParams() as never, { signal: this.opts.signal });
      const blockIds = new Map<number, string>();
      try {
        for await (const event of stream) {
          if (event.type === 'content_block_start') {
            const block = event.content_block as { type: string; id?: string; name?: string };
            if (block.type === 'tool_use' && block.id && block.name) {
              blockIds.set(event.index, block.id);
              acc.start(block.id, block.name);
              handlers.onToolStart?.(block.id, block.name);
            } else if (block.type === 'text' && text) {
              text += '\n\n';
              handlers.onText?.('\n\n');
            }
          } else if (event.type === 'content_block_delta') {
            const delta = event.delta as { type: string; text?: string; thinking?: string; partial_json?: string };
            if (delta.type === 'text_delta' && delta.text) {
              text += delta.text;
              handlers.onText?.(delta.text);
            } else if (delta.type === 'thinking_delta' && delta.thinking) {
              // Progress updates between tool calls (display: "updates").
              handlers.onText?.(delta.thinking);
            } else if (delta.type === 'input_json_delta' && delta.partial_json) {
              const id = blockIds.get(event.index);
              if (id) acc.append(id, delta.partial_json, handlers.onToolInput);
            }
          }
        }
        const message = await stream.finalMessage();
        this.messages.push({ role: 'assistant', content: message.content as never });
        const toolCalls = message.content
          .filter((b) => b.type === 'tool_use')
          .map((b) => {
            const block = b as { id: string; name: string; input: unknown };
            const raw = acc.raw(block.id);
            const input = block.input ?? parsePartial(raw) ?? {};
            return { id: block.id, name: block.name, input, rawInput: raw };
          });
        const u = message.usage as {
          input_tokens?: number;
          output_tokens?: number;
          cache_read_input_tokens?: number | null;
          cache_creation_input_tokens?: number | null;
        };
        const usage = {
          input: u?.input_tokens ?? 0,
          output: u?.output_tokens ?? 0,
          cacheRead: u?.cache_read_input_tokens ?? 0,
          cacheWrite: u?.cache_creation_input_tokens ?? 0,
        };
        return { text, toolCalls, stopReason: mapStop(message.stop_reason), usage };
      } catch (err) {
        if (this.opts.signal?.aborted) throw err;
        if (err instanceof Anthropic.BadRequestError && !this.basic) {
          // A gateway or older deployment may reject the optional extras; retry without them.
          console.warn('[anthropic] request rejected, retrying with basic parameters:', err.message);
          this.basic = true;
          continue;
        }
        if (err instanceof Anthropic.APIError || attempt++ >= 2) throw err;
        console.warn('[anthropic] turn failed (unparseable tool input or dropped connection), retrying', err);
      }
    }
  }
}

function mapStop(reason: string | null): StopReason {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'end';
    case 'tool_use':
      return 'tool_use';
    case 'max_tokens':
      return 'max_tokens';
    case 'refusal':
      return 'refusal';
    default:
      return 'other';
  }
}
