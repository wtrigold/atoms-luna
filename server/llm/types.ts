// Provider-neutral LLM interface. Each provider keeps its own native message
// history inside a ChatSession, so the agent loop never deals with wire formats.

export interface ToolSpec {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
  };
  /** Stream this tool's input as it is generated (large file bodies). */
  streamInput?: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  /** Set when the provider could not parse the tool input as JSON. */
  rawInput?: string;
}

export interface ToolResult {
  id: string;
  content: string;
  isError?: boolean;
}

export type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';

import type { TokenUsage } from '../../shared/types.ts';
export type { TokenUsage };

export interface TurnResult {
  text: string;
  toolCalls: ToolCall[];
  stopReason: StopReason;
  /** Missing when the provider/gateway does not report usage. */
  usage?: TokenUsage;
}

export interface TurnHandlers {
  /** Visible text or progress notes produced by the model. */
  onText?: (delta: string) => void;
  /** A tool call block started streaming. */
  onToolStart?: (id: string, name: string) => void;
  /** Partial (best-effort parsed) input of a streaming tool call. */
  onToolInput?: (id: string, name: string, partial: Record<string, unknown>) => void;
}

export type Tier = 'smart' | 'fast';

export interface SessionOptions {
  tier: Tier;
  system: string;
  tools?: ToolSpec[];
  maxTokens?: number;
  effort?: 'low' | 'medium' | 'high';
  signal?: AbortSignal;
  /** Explicit model id; overrides the tier's default model. */
  model?: string;
}

export interface ChatSession {
  send(input: string | ToolResult[], handlers?: TurnHandlers): Promise<TurnResult>;
}

export interface LlmProvider {
  name: string;
  /** Configured by the visitor ("bring your own key"). */
  ownKey?: boolean;
  models: { smart: string; fast: string };
  createSession(opts: SessionOptions): ChatSession;
}
