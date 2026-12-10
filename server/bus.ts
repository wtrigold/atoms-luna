import type { Files, LiveState, Message, StreamEvent } from '../shared/types.ts';
import { saveMessage } from './db.ts';

type Listener = (event: StreamEvent) => void;

const listeners = new Map<string, Set<Listener>>();

export function subscribe(projectId: string, fn: Listener): () => void {
  let set = listeners.get(projectId);
  if (!set) listeners.set(projectId, (set = new Set()));
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (!set!.size) listeners.delete(projectId);
  };
}

export function publish(projectId: string, event: StreamEvent): void {
  for (const fn of listeners.get(projectId) ?? []) {
    try {
      fn(event);
    } catch (err) {
      console.error('[bus] listener failed', err);
    }
  }
}

// ---------- in-flight runs ----------

export interface RunState {
  projectId: string;
  controller: AbortController;
  live: LiveState | null;
  /** Messages currently streaming; kept in memory and persisted on a throttle. */
  messages: Map<string, Message>;
}

const runs = new Map<string, RunState>();

export function startRun(projectId: string): RunState {
  const run: RunState = { projectId, controller: new AbortController(), live: null, messages: new Map() };
  runs.set(projectId, run);
  return run;
}

export function getRun(projectId: string): RunState | undefined {
  return runs.get(projectId);
}

export function endRun(projectId: string): void {
  runs.delete(projectId);
}

export function activeRunCount(): number {
  return runs.size;
}

/** Overlay in-memory streaming messages on top of persisted ones. */
export function mergeLiveMessages(projectId: string, persisted: Message[]): Message[] {
  const run = runs.get(projectId);
  if (!run) return persisted;
  return persisted.map((m) => run.messages.get(m.id) ?? m);
}

export function setLiveFiles(run: RunState, files: Files): void {
  run.live = { files: { ...files }, writingPath: null };
  publish(run.projectId, { type: 'live_reset', files: run.live.files });
}

// ---------- throttled message persistence ----------

const pendingSaves = new Map<string, NodeJS.Timeout>();

export function persistSoon(message: Message): void {
  if (pendingSaves.has(message.id)) return;
  pendingSaves.set(
    message.id,
    setTimeout(() => {
      pendingSaves.delete(message.id);
      saveMessage(message);
    }, 400),
  );
}

export function persistNow(message: Message): void {
  const t = pendingSaves.get(message.id);
  if (t) clearTimeout(t);
  pendingSaves.delete(message.id);
  saveMessage(message);
}
