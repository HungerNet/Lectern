import type { Entry } from './types.ts';

/** Lines of a log, as the backend expects them. */
export interface LineRange {
  line: number;
  count: number;
}

export interface LineRef extends LineRange {
  /** What these lines looked like, so that the backend never changes others by mistake. */
  text: string;
}

/** The backend refuses to change more than this at once. */
const MAX_ENTRIES = 10_000;
const MAX_TEXT = 1024 * 1024;

const countOf = (entry: Entry) => 1 + (entry.trace?.length ?? 0);

export const countLines = (entries: Entry[]) => entries.reduce((sum, entry) => sum + countOf(entry), 0);

export const toRefs = (entries: Entry[]): LineRef[] =>
  entries.map((entry) => ({
    line: entry.line,
    count: countOf(entry),
    text: [`${entry.time ?? ''} ${entry.message}`, ...(entry.trace ?? [])].join('\n'),
  }));

/** Whether nothing is between these entries, so they can be edited like one text. */
export const isBlock = (entries: Entry[]) =>
  entries.every((entry, index) => index === 0 || entry.line === entries[index - 1].line + countOf(entries[index - 1]));

export const isTooMuch = (entries: Entry[]) =>
  entries.length > MAX_ENTRIES ||
  entries.reduce(
    (sum, { message, trace }) => sum + message.length + (trace?.reduce((sum, line) => sum + line.length, 0) ?? 0),
    0,
  ) >
    MAX_TEXT / 2;

/** Everything between two entries, in either direction and including both. */
export function linesBetween(entries: Entry[], from: number, to: number): number[] {
  const [first, last] = from < to ? [from, to] : [to, from];

  return entries.filter(({ line }) => line >= first && line <= last).map(({ line }) => line);
}

const ESCAPE = '\x1b';
const VISIBLE_ESCAPE = '␛';

/** Color codes of the console begin with a character that a text field would not show. */
export const showEscapes = (text: string) =>
  text.includes(VISIBLE_ESCAPE) ? text : text.replaceAll(ESCAPE, VISIBLE_ESCAPE);
export const hideEscapes = (text: string, original: string) =>
  original.includes(VISIBLE_ESCAPE) ? text : text.replaceAll(VISIBLE_ESCAPE, ESCAPE);
