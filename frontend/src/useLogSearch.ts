import { useEffect, useRef, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import type { Filter, LogFile } from './lib/types.ts';
import { type FileMatches, searchFiles } from './api.ts';
import { compileQuery, isFiltering } from './lib/filter.ts';

const DEBOUNCE = 400;
/** The backend accepts up to eight logs per request. */
const BATCH_SIZE = 6;
export const MAX_RESULTS = 1_000;
/** Going back to results within this time shows them again instead of searching anew. */
const KEEP_RESULTS = 300_000;

export interface LogSearch {
  results: FileMatches[];
  incomplete: string[];
  done: number;
  total: number;
  running: boolean;
  error: string | null;
  /** Whether there is anything to search for. */
  active: boolean;
  stop: () => void;
  /** Searches one log again after it was changed, and leaves the other results in place. */
  refresh: (file: string) => void;
}

type SearchState = Omit<LogSearch, 'active' | 'stop' | 'refresh'>;

const IDLE: SearchState = { results: [], incomplete: [], done: 0, total: 0, running: false, error: null };

/** Searches logs from newest to oldest, a few at a time, so that results appear while it runs. */
export function useLogSearch(
  server: string,
  files: LogFile[],
  /** Searches only these, or everything if none are selected. */
  selected: LogFile[],
  filter: Filter,
  enabled: boolean,
): LogSearch {
  const [state, setState] = useState(IDLE);
  const [stopped, setStopped] = useState<string | null>(null);
  const finished = useRef({ key: '', at: 0 });
  const active = isFiltering(filter) && compileQuery(filter) !== undefined;
  const key = JSON.stringify([server, filter, selected.map((file) => file.path)]);

  // Searching for the same again later should start over.
  useEffect(() => {
    if (stopped !== null && stopped !== key) setStopped(null);
  }, [key]);

  useEffect(() => {
    if (!enabled || !active || stopped === key) return;
    if (finished.current.key === key && Date.now() - finished.current.at < KEEP_RESULTS) return;

    const controller = new AbortController();
    // Debug logs repeat what the other logs say.
    const searched = selected.length > 0 ? selected : files.filter((file) => file.kind !== 'debug');
    const paths = searched.map((file) => file.path);

    finished.current.key = '';
    setState({ ...IDLE, total: paths.length, running: true });

    const run = async () => {
      let found = 0;

      for (let start = 0; start < paths.length && found < MAX_RESULTS; start += BATCH_SIZE) {
        const batch = paths.slice(start, start + BATCH_SIZE);
        const results = await searchFiles(server, batch, filter, controller.signal);
        if (controller.signal.aborted) return;

        found += results.reduce((sum, result) => sum + result.matches.length, 0);
        setState((state) => ({
          ...state,
          results: [...state.results, ...results.filter((result) => result.total > 0)],
          incomplete: [...state.incomplete, ...results.filter((result) => result.incomplete).map(({ file }) => file)],
          done: state.done + batch.length,
        }));
      }

      finished.current = { key, at: Date.now() };
      setState((state) => ({ ...state, running: false }));
    };

    const timer = setTimeout(() => {
      run().catch((error) => {
        if (controller.signal.aborted) return;
        setState((state) => ({ ...state, running: false, error: httpErrorToHuman(error) }));
      });
    }, DEBOUNCE);

    return () => {
      clearTimeout(timer);
      controller.abort();
      setState((state) => ({ ...state, running: false }));
    };
    // The file list refreshes on its own, which should not restart a search.
  }, [key, enabled, active, stopped === key, files.length > 0]);

  const refresh = (file: string) => {
    if (finished.current.key !== key) {
      // Other results are out of date as well, so going back to them has to search again.
      finished.current.at = 0;
      return;
    }

    searchFiles(server, [file], filter, new AbortController().signal)
      .then(([changed]) => {
        if (finished.current.key !== key) return;
        setState((state) => ({
          ...state,
          results: state.results
            .map((result) => (result.file === file ? changed : result))
            .filter((result) => result.total > 0),
        }));
      })
      // Results that are out of date only lead to the message that the log has changed.
      .catch(() => {});
  };

  return { ...state, active, stop: () => setStopped(key), refresh };
}
