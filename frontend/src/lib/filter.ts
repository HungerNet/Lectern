import type { Entry, Filter } from './types.ts';

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const isFiltering = (filter: Filter) =>
  filter.query !== '' || filter.levels.length > 0 || filter.events.length > 0 || filter.player !== null;

/** The pattern to look for, `null` without a query, or `undefined` for an invalid expression. */
export function compileQuery(filter: Filter): RegExp | null | undefined {
  if (!filter.query) return null;

  try {
    return new RegExp(filter.regex ? filter.query : escapeRegex(filter.query), filter.caseSensitive ? 'g' : 'gi');
  } catch {
    return undefined;
  }
}

/** Unlike `test`, `search` leaves no state behind in the shared pattern. */
const contains = (pattern: RegExp, text: string) => text.search(pattern) !== -1;

const traceMatches = (entry: Entry, pattern: RegExp | null | undefined) =>
  !!pattern && !!entry.trace?.some((line) => contains(pattern, line));

/** Whether a match would stay unseen while the stack trace is folded. */
export const isOnlyInTrace = (entry: Entry, pattern: RegExp | null | undefined) =>
  !!pattern && !contains(pattern, entry.message) && traceMatches(entry, pattern);

/** Mirrors `Matcher::matches` in the backend, which searches the other logs. */
export function filterEntries(entries: Entry[], filter: Filter): Entry[] {
  if (!isFiltering(filter)) return entries;

  const query = compileQuery(filter);
  if (query === undefined) return [];

  const levels = new Set(filter.levels);
  const events = new Set(filter.events);
  const player = filter.player ? new RegExp(`(?:^|\\W)${escapeRegex(filter.player)}(?:\\W|$)`) : null;

  return entries.filter(
    (entry) =>
      (levels.size === 0 || (!!entry.level && levels.has(entry.level))) &&
      (events.size === 0 || (!!entry.event && events.has(entry.event))) &&
      (!player || entry.player === filter.player || player.test(entry.message)) &&
      (!query ||
        contains(query, entry.message) ||
        (!!entry.source && contains(query, entry.source)) ||
        traceMatches(entry, query)),
  );
}

export interface Summary {
  levels: Partial<Record<NonNullable<Entry['level']>, number>>;
  events: Partial<Record<NonNullable<Entry['event']>, number>>;
  players: string[];
}

export function summarize(entries: Entry[]): Summary {
  const levels: Summary['levels'] = {};
  const events: Summary['events'] = {};
  const players = new Set<string>();

  for (const entry of entries) {
    if (entry.level) levels[entry.level] = (levels[entry.level] ?? 0) + 1;
    if (entry.event) events[entry.event] = (events[entry.event] ?? 0) + 1;
    if (entry.player) players.add(entry.player);
  }

  return { levels, events, players: [...players].sort((a, b) => a.localeCompare(b)) };
}
