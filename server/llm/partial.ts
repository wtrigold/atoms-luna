import { parse, Allow } from 'partial-json';

/**
 * Accumulates streamed tool-input JSON fragments and emits best-effort parsed
 * snapshots, throttled so large file bodies do not flood the client.
 */
export class ToolInputAccumulator {
  private buffers = new Map<string, { name: string; json: string; lastEmit: number }>();
  private intervalMs: number;

  constructor(intervalMs = 120) {
    this.intervalMs = intervalMs;
  }

  start(id: string, name: string) {
    this.buffers.set(id, { name, json: '', lastEmit: 0 });
  }

  append(id: string, fragment: string, emit?: (id: string, name: string, partial: Record<string, unknown>) => void) {
    const buf = this.buffers.get(id);
    if (!buf) return;
    buf.json += fragment;
    const t = Date.now();
    if (emit && t - buf.lastEmit >= this.intervalMs) {
      buf.lastEmit = t;
      const partial = parsePartial(buf.json);
      if (partial) emit(id, buf.name, partial);
    }
  }

  raw(id: string): string {
    return this.buffers.get(id)?.json ?? '';
  }
}

export function parsePartial(json: string): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const v = parse(json, Allow.ALL);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
