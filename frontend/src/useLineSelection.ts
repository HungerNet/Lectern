import { useMemo, useState } from 'react';
import type { Entry } from './lib/types.ts';
import { linesBetween } from './lib/lines.ts';

type Lines = ReadonlySet<number>;

const NONE: Lines = new Set();
const EMPTY = { key: '', lines: NONE, base: NONE, start: null as number | null, picking: false };

export interface LineSelection {
  /** The selected entries, in the order of the log. */
  entries: Entry[];
  /** Whether a tap on a line selects it, for devices without a keyboard. */
  picking: boolean;
  has: (line: number) => boolean;
  pick: () => void;
  /** Drops the selection, and selects from this line next. */
  startAt: (line: number) => void;
  toggle: (line: number) => void;
  /** Selects everything from the last chosen line to this one. */
  extendTo: (line: number) => void;
  selectAll: () => void;
  clear: () => void;
}

/** Keeps track of selected lines until something else is shown, which changes `key`. */
export function useLineSelection(entries: Entry[], key: string): LineSelection {
  const [state, setState] = useState(EMPTY);
  const { lines, picking } = state.key === key ? state : EMPTY;
  const change = (change: (state: typeof EMPTY) => Partial<typeof EMPTY>) =>
    setState((state) => {
      const current = state.key === key ? state : EMPTY;
      return { ...current, ...change(current), key };
    });

  return {
    entries: useMemo(() => (lines.size > 0 ? entries.filter(({ line }) => lines.has(line)) : []), [entries, lines]),
    picking,
    has: (line) => lines.has(line),
    pick: () => change(() => ({ picking: true })),
    startAt: (start) => change(() => ({ lines: NONE, base: NONE, start })),
    toggle: (line) =>
      change(({ lines }) => {
        const next = new Set(lines);
        if (!next.delete(line)) next.add(line);
        return { lines: next, base: next, start: line };
      }),
    extendTo: (line) =>
      change(({ base, start }) => ({
        lines: new Set([...base, ...linesBetween(entries, start ?? line, line)]),
        start: start ?? line,
      })),
    selectAll: () => change(() => ({ lines: new Set(entries.map(({ line }) => line)) })),
    clear: () => setState(EMPTY),
  };
}
