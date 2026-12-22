import type { Entry } from './types.ts';

/** An entry as text, to paste it somewhere else. */
export function toText(entry: Entry): string {
  const head = [entry.time && `[${entry.time}]`, entry.level && `[${entry.level.toUpperCase()}]`]
    .filter(Boolean)
    .join(' ');
  const source = entry.source ? `[${entry.source}] ` : '';

  return [`${head && `${head} `}${source}${entry.message}`, ...(entry.trace ?? [])].join('\n');
}

const toMinutes = (time: string) => time.slice(0, 5);

/** When a log starts and ends, in the time zone of the server. */
export function timeRange(entries: Entry[]): { start: string; end: string } | null {
  const start = entries.find((entry) => entry.time)?.time;
  const end = entries.findLast((entry) => entry.time)?.time;

  return start && end ? { start: toMinutes(start), end: toMinutes(end) } : null;
}
