import { useEffect, useReducer } from 'react';
import type { Files, LiveState, Message, Project, Race, StreamEvent, VersionInfo } from '../../shared/types.ts';

export interface ProjectState {
  status: 'connecting' | 'ready' | 'error' | 'not_found';
  project: Project | null;
  messages: Message[];
  versions: VersionInfo[];
  /** Files of the current version. */
  files: Files;
  race: Race | null;
  live: LiveState | null;
  /** Bumps whenever a new version lands, so the preview reloads. */
  versionTick: number;
}

const initial: ProjectState = {
  status: 'connecting',
  project: null,
  messages: [],
  versions: [],
  files: {},
  race: null,
  live: null,
  versionTick: 0,
};

type Action = StreamEvent | { type: 'reset' } | { type: 'conn'; status: ProjectState['status'] };

function upsert(list: Message[], m: Message): Message[] {
  const i = list.findIndex((x) => x.id === m.id);
  if (i < 0) return [...list, m];
  const next = list.slice();
  next[i] = m;
  return next;
}

function reducer(state: ProjectState, a: Action): ProjectState {
  switch (a.type) {
    case 'reset':
      return initial;
    case 'conn':
      return { ...state, status: a.status };
    case 'snapshot': {
      const s = a.snapshot;
      return {
        ...state,
        status: 'ready',
        project: s.project,
        messages: s.messages,
        versions: s.versions,
        files: s.currentFiles,
        race: s.race,
        live: s.live,
      };
    }
    case 'project':
      return { ...state, project: a.project };
    case 'message':
      return { ...state, messages: upsert(state.messages, a.message) };
    case 'delta':
      return {
        ...state,
        messages: state.messages.map((m) => (m.id === a.messageId ? { ...m, content: m.content + a.text } : m)),
      };
    case 'version':
      return {
        ...state,
        versions: [...state.versions.filter((v) => v.id !== a.version.id), a.version],
        files: a.files,
        project: state.project ? { ...state.project, currentVersionId: a.version.id } : state.project,
        versionTick: state.versionTick + 1,
      };
    case 'live_reset':
      return { ...state, live: { files: a.files, writingPath: null } };
    case 'file': {
      const live = state.live ?? { files: { ...state.files }, writingPath: null };
      return {
        ...state,
        live: { files: { ...live.files, [a.path]: a.content }, writingPath: a.done ? null : a.path },
      };
    }
    case 'file_delete': {
      if (!state.live) return state;
      const files = { ...state.live.files };
      delete files[a.path];
      return { ...state, live: { ...state.live, files } };
    }
    case 'live_end':
      return { ...state, live: null };
    case 'race':
      return { ...state, race: a.race };
    default:
      return state;
  }
}

/** Subscribes to the project's server-sent event stream (snapshot + live events). */
export function useProjectStream(projectId: string) {
  const [state, dispatch] = useReducer(reducer, initial);

  useEffect(() => {
    dispatch({ type: 'reset' });
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let failures = 0;

    const connect = () => {
      es = new EventSource(`/api/projects/${projectId}/stream`);
      es.onmessage = (ev) => {
        failures = 0;
        const event = JSON.parse(ev.data) as StreamEvent | { type: 'ping' };
        if (event.type !== 'ping') dispatch(event as StreamEvent);
      };
      es.onerror = async () => {
        es?.close();
        if (closed) return;
        failures++;
        // Distinguish "project gone / not ours" from a dropped connection.
        const list = await fetch('/api/projects')
          .then((r) => (r.ok ? (r.json() as Promise<{ id: string }[]>) : null))
          .catch(() => null);
        if (list && !list.some((p) => p.id === projectId)) {
          dispatch({ type: 'conn', status: 'not_found' });
          return;
        }
        if (failures > 2) dispatch({ type: 'conn', status: 'error' });
        retry = setTimeout(connect, Math.min(1000 * failures, 5000));
      };
    };
    connect();
    return () => {
      closed = true;
      es?.close();
      if (retry) clearTimeout(retry);
    };
  }, [projectId]);

  return state;
}
