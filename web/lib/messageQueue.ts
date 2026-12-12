import { useCallback, useEffect, useRef, useState } from 'react';
import type { Intent, Mode } from '../../shared/types.ts';

export interface QueuedMessage {
  id: string;
  text: string;
  mode: Mode;
  intent: Intent;
}

export interface MessageQueue {
  items: QueuedMessage[];
  paused: boolean;
  add: (item: Omit<QueuedMessage, 'id'>) => void;
  update: (id: string, text: string) => void;
  remove: (id: string) => void;
  moveUp: (id: string) => void;
  /** Move to the front; the caller stops the current run so it goes out next. */
  prioritize: (id: string) => void;
  resume: () => void;
}

const key = (projectId: string) => `atoms.queue.${projectId}`;

function load(projectId: string): QueuedMessage[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(projectId)) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * Follow-up messages typed while the team is working. Kept per project in
 * localStorage (survives reloads) and sent one by one whenever the project is idle.
 * A failed send pauses the queue instead of retrying in a loop.
 */
export function useMessageQueue(
  projectId: string,
  idle: boolean,
  send: (item: QueuedMessage) => Promise<boolean>,
): MessageQueue {
  const [items, setItems] = useState<QueuedMessage[]>(() => load(projectId));
  const [paused, setPaused] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const sendRef = useRef(send);
  sendRef.current = send;

  useEffect(() => {
    setItems(load(projectId));
    setPaused(false);
  }, [projectId]);

  useEffect(() => {
    if (items.length) localStorage.setItem(key(projectId), JSON.stringify(items));
    else localStorage.removeItem(key(projectId));
  }, [projectId, items]);

  // Release the lock once the server reports the run (busy) — or after a failure.
  useEffect(() => {
    if (!idle) setDispatching(false);
  }, [idle]);

  useEffect(() => {
    if (!idle || paused || dispatching || !items.length) return;
    const next = items[0];
    setDispatching(true);
    void sendRef.current(next).then((ok) => {
      if (ok) {
        setItems((list) => list.filter((x) => x.id !== next.id));
        // Normally released when the run shows up as busy; this covers a run so short
        // that its running → idle transition was batched away.
        setTimeout(() => setDispatching(false), 2000);
      } else {
        setDispatching(false);
        setPaused(true);
      }
    });
  }, [idle, paused, items, dispatching]);

  return {
    items,
    paused,
    add: useCallback((item) => setItems((l) => [...l, { ...item, id: Math.random().toString(36).slice(2, 10) }]), []),
    update: useCallback((id, text) => setItems((l) => l.map((x) => (x.id === id ? { ...x, text } : x))), []),
    remove: useCallback((id) => setItems((l) => l.filter((x) => x.id !== id)), []),
    moveUp: useCallback(
      (id) =>
        setItems((l) => {
          const i = l.findIndex((x) => x.id === id);
          if (i <= 0) return l;
          const copy = [...l];
          [copy[i - 1], copy[i]] = [copy[i], copy[i - 1]];
          return copy;
        }),
      [],
    ),
    prioritize: useCallback(
      (id) =>
        setItems((l) => {
          const item = l.find((x) => x.id === id);
          return item ? [item, ...l.filter((x) => x.id !== id)] : l;
        }),
      [],
    ),
    resume: useCallback(() => setPaused(false), []),
  };
}
