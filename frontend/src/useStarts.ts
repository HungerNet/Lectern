import { type RefObject, useEffect, useState } from 'react';
import type { LogFile } from './lib/types.ts';
import { getStarts } from './api.ts';

/** The backend accepts up to twenty logs per request. */
const BATCH_SIZE = 20;
const COLLECT_DELAY = 80;

/** Archived logs never change, so what is known about them is kept until the page is reloaded. */
const known = new Map<string, string | null>();
const keyOf = (server: string, file: LogFile) => `${server}\n${file.path}\n${file.modified}`;

/**
 * Looks up when the logs in a list begin once they are scrolled into view, as it takes opening each
 * of them. Elements in the list name their log in `data-path`.
 */
export function useStarts(server: string, files: LogFile[], list: RefObject<HTMLElement | null>) {
  const [, setLoads] = useState(0);
  const key = files.map((file) => keyOf(server, file)).join('\n');

  useEffect(() => {
    if (!list.current) return;
    const controller = new AbortController();
    const byPath = new Map(files.map((file) => [file.path, file]));
    const queue = new Set<LogFile>();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const load = async () => {
      const batch = [...queue].slice(0, BATCH_SIZE);
      for (const file of batch) queue.delete(file);
      if (batch.length === 0) return;

      try {
        const starts = await getStarts(
          server,
          batch.map((file) => file.path),
          controller.signal,
        );
        for (const [index, file] of batch.entries()) known.set(keyOf(server, file), starts[index]?.slice(0, 5) ?? null);
        setLoads((loads) => loads + 1);
        load();
      } catch {
        // The times are only a help to find a log, so the list works without them.
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries) {
          const file = byPath.get((target as HTMLElement).dataset.path ?? '');
          if (isIntersecting && file?.kind === 'archive' && !known.has(keyOf(server, file))) queue.add(file);
        }
        clearTimeout(timer);
        timer = setTimeout(load, COLLECT_DELAY);
      },
      { root: list.current, rootMargin: '200px 0px' },
    );
    for (const element of list.current.querySelectorAll('[data-path]')) observer.observe(element);

    return () => {
      controller.abort();
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [key]);

  return (file: LogFile) => known.get(keyOf(server, file)) ?? null;
}
