import { useEffect, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import type { Filter, LogFile } from './lib/types.ts';
import { type FileMatches, searchFiles } from './api.ts';
import { compileQuery, isFiltering } from './lib/filter.ts';

const DEBOUNCE = 400;
/** The backend accepts up to eight logs per request. */
const BATCH_SIZE = 6;
export const MAX_RESULTS = 1_000;

interface SearchState {
  results: FileMatches[];
  incomplete: string[];
  done: number;
  total: number;
  running: boolean;
  error: string | null;
}

const IDLE: SearchState = { results: [], incomplete: [], done: 0, total: 0, running: false, error: null };

/** Searches logs from newest to oldest, a few at a time, so that results appear while it runs. */
export function useLogSearch(server: string, files: LogFile[], filter: Filter) {
  const [state, setState] = useState(IDLE);
  const [stopped, setStopped] = useState(false);
  const active = isFiltering(filter) && compileQuery(filter) !== undefined;
  const key = JSON.stringify([server, filter]);

  useEffect(() => {
    setStopped(false);
  }, [key, active]);

  useEffect(() => {
    if (!active || stopped) return;
    const controller = new AbortController();
    // Debug logs repeat what the other logs say.
    const paths = files.filter((file) => file.kind !== 'debug').map((file) => file.path);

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
    };

    const timer = setTimeout(() => {
      run()
        .then(() => {
          if (!controller.signal.aborted) setState((state) => ({ ...state, running: false }));
        })
        .catch((error) => {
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
  }, [key, active, stopped, files.length > 0]);

  return { ...(active ? state : IDLE), active, stop: () => setStopped(true) };
}
