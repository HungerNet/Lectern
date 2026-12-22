import { useMemo, useRef, useState } from 'react';
import type { LogFile } from './lib/types.ts';
import { addRange, toggle, toggleGroup } from './lib/selection.ts';

export interface Selection {
  files: LogFile[];
  has: (path: string) => boolean;
  set: (paths: string[]) => void;
  toggle: (path: string) => void;
  /** Selects from the log that was used last up to this one, as they are ordered in `list`. */
  extendTo: (path: string, list: string[]) => void;
  toggleGroup: (paths: string[]) => void;
  /** Starts the next range at this log. */
  startAt: (path: string) => void;
  clear: () => void;
}

/** The logs that are selected to do something with all of them. */
export function useSelection(files: LogFile[], open: string | null): Selection {
  const [paths, setPaths] = useState<string[]>([]);
  const start = useRef<string | null>(null);

  // Logs can disappear at any time, and must not come back as selected.
  const selected = useMemo(() => {
    const wanted = new Set(paths);
    return files.filter((file) => wanted.has(file.path));
  }, [files, paths]);
  const known = useMemo(() => new Set(selected.map((file) => file.path)), [selected]);

  return {
    files: selected,
    has: (path) => known.has(path),
    set: setPaths,
    toggle: (path) => {
      start.current = path;
      setPaths(toggle([...known], path));
    },
    extendTo: (path, list) => setPaths(addRange([...known], list, start.current ?? open ?? path, path)),
    toggleGroup: (group) => setPaths(toggleGroup([...known], group)),
    startAt: (path) => {
      start.current = path;
    },
    clear: () => {
      start.current = null;
      setPaths([]);
    },
  };
}
