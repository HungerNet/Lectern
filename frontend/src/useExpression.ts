import { useEffect, useMemo, useReducer, useRef } from 'react';
import type { Entry } from './lib/types.ts';
import ExpressionWorker from './expression.worker.ts?worker';
import { ExpressionChecker } from './lib/expression.ts';

export interface Expression {
  /** Whether an entry matches, or `undefined` while that is not known. */
  matchOf: (entry: Entry) => boolean | undefined;
  /** Whether some entries were not looked at yet. */
  running: boolean;
  tooSlow: boolean;
}

/** Tries out a regular expression on entries before the page uses it. Does nothing without one. */
export function useExpression(pattern: RegExp | null, entries: Entry[]): Expression {
  const [version, changed] = useReducer((version: number) => version + 1, 0);
  const checker = useRef<ExpressionChecker | null>(null);
  const key = pattern ? `${pattern}` : null;
  /** Until the effect below ran, the checker still has the answers for another expression. */
  const checked = useRef<string | null>(null);

  useEffect(() => {
    checked.current = key;
    if (!pattern) return checker.current?.stop();

    checker.current ??= new ExpressionChecker(() => new ExpressionWorker(), changed);
    checker.current.check(pattern, entries);
  }, [key, entries, version]);

  useEffect(
    () => () => {
      checker.current?.dispose();
      checker.current = null;
    },
    [],
  );

  return useMemo(() => {
    const current = checked.current === key ? checker.current : null;
    const matchOf = (entry: Entry) => current?.matchOf(entry);
    const tooSlow = !!pattern && !!current?.isTooSlow;

    return {
      matchOf,
      tooSlow,
      running: !!pattern && !tooSlow && entries.some((entry) => matchOf(entry) === undefined),
    };
  }, [key, entries, version]);
}
