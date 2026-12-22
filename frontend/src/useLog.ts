import { useEffect, useRef, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import type { Entry } from './lib/types.ts';
import { type Content, getContent, getTail, type Tail } from './api.ts';

const POLL_INTERVAL = 2_000;
const RETRY_INTERVAL = 10_000;
/** Keeps a tab that is left open for days from growing forever. */
const MAX_ENTRIES = 100_000;

function append(entries: Entry[], tail: Tail): Entry[] {
  if (tail.continuation.length === 0 && tail.entries.length === 0) return entries;

  const next = entries.slice(Math.max(0, entries.length + tail.entries.length - MAX_ENTRIES));
  const last = next.at(-1);
  if (last && tail.continuation.length > 0) {
    next[next.length - 1] = { ...last, trace: [...(last.trace ?? []), ...tail.continuation] };
  }
  next.push(...tail.entries);

  return next;
}

/** Whether a line can be shown without loading another part of the log. */
function covers({ entries, cut_start, cut_end }: Content, line: number | null): boolean {
  if (line === null) return !cut_end;

  const last = entries.at(-1);
  const end = last ? last.line + (last.trace?.length ?? 0) : 0;
  return (!cut_start || line >= (entries[0]?.line ?? 0)) && (!cut_end || line <= end);
}

interface State {
  /** The log this belongs to. */
  key: string;
  /** Counts how often a log was loaded. */
  load: number;
  content: Content | null;
  error: string | null;
}

/** Loads a log, and follows it while `live` is set and the log is still being written. */
export function useLog(server: string, file: string | null, line: number | null, live: boolean) {
  const key = `${server}\n${file}`;
  const [reloads, setReloads] = useState(0);
  const [state, setState] = useState<State>({ key: '', load: 0, content: null, error: null });
  const latest = useRef({ state, reloads });

  // A reload keeps the old content on screen, but another log must not show it.
  const current = state.key === key ? state : null;
  const content = current?.content ?? null;
  const canFollow = !!content?.cursor;

  useEffect(() => {
    latest.current.state = state;
  }, [state]);

  useEffect(() => {
    if (!file) return;
    const { state } = latest.current;
    const loaded = state.key === key && latest.current.reloads === reloads ? state.content : null;
    if (loaded && covers(loaded, line)) return;

    const controller = new AbortController();
    const finish = (content: Content | null, error: string | null) => {
      if (controller.signal.aborted) return;
      latest.current.reloads = reloads;
      setState((state) => ({ key, load: state.load + 1, content, error }));
    };

    getContent(server, file, line, controller.signal)
      .then((content) => finish(content, null))
      .catch((error) => finish(null, httpErrorToHuman(error)));

    return () => controller.abort();
  }, [key, line, reloads]);

  useEffect(() => {
    if (!file || !live || !content?.cursor) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    let position = { cursor: content.cursor, size: content.size };

    const poll = async () => {
      if (polling || document.hidden || controller.signal.aborted) return;
      polling = true;
      clearTimeout(timer);
      let delay = POLL_INTERVAL;

      try {
        const tail = await getTail(server, file, position.cursor, position.size, controller.signal);
        if (controller.signal.aborted) return;
        if (tail.reset || !tail.cursor) {
          setReloads((reloads) => reloads + 1);
          return;
        }

        const { cursor, size } = tail;
        position = { cursor, size };
        setState((state) =>
          state.key === key && state.content
            ? { ...state, content: { ...state.content, entries: append(state.content.entries, tail), cursor, size } }
            : state,
        );
        if (tail.more) delay = 0;
      } catch {
        if (controller.signal.aborted) return;
        delay = RETRY_INTERVAL;
      } finally {
        polling = false;
      }

      timer = setTimeout(poll, delay);
    };

    // Also catches up at once after live updates were paused.
    poll();
    document.addEventListener('visibilitychange', poll);

    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
    };
    // Each load starts a new follower. What it appends must not restart it.
  }, [key, live, canFollow, current?.load]);

  return {
    content,
    error: current?.error ?? null,
    loading: !!file && current === null,
    /** Changes when the log was replaced, as a server does when it starts. */
    load: current?.load ?? 0,
    canFollow,
    reload: () => setReloads((reloads) => reloads + 1),
  };
}
