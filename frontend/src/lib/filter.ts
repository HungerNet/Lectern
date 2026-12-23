import type { Entry, Filter } from './types.ts';

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const isFiltering = (filter: Filter) =>
  filter.query !== '' || filter.levels.length > 0 || filter.events.length > 0 || filter.player !== null;

/** Leaves out a query that is not a valid expression (yet), so that the log stays readable while typing. */
export const validFilter = (filter: Filter): Filter =>
  compileQuery(filter) === undefined ? { ...filter, query: '' } : filter;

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

/** The line of a stack trace that matches, when nothing else in the entry shows the match. */
export const findInTrace = (entry: Entry, pattern: RegExp | null | undefined): string | undefined =>
  !pattern || contains(pattern, entry.message) || (!!entry.source && contains(pattern, entry.source))
    ? undefined
    : entry.trace?.find((line) => contains(pattern, line));

/**
 * Mirrors `Matcher::matches` in the backend, which searches the other logs. With `matchesQuery`, the query
 * itself is not looked at.
 */
export function filterEntries(entries: Entry[], filter: Filter, matchesQuery?: (entry: Entry) => boolean): Entry[] {
  if (!isFiltering(filter)) return entries;

  const query = matchesQuery ? null : compileQuery(filter);
  if (query === undefined) return [];

  const levels = new Set(filter.levels);
  const events = new Set(filter.events);
  const player = filter.player ? new RegExp(`(?:^|\\W)${escapeRegex(filter.player)}(?:\\W|$)`) : null;

  return entries.filter(
    (entry) =>
      (levels.size === 0 || (!!entry.level && levels.has(entry.level))) &&
      (events.size === 0 || (!!entry.event && events.has(entry.event))) &&
      (!player || entry.player === filter.player || player.test(entry.message)) &&
      (!matchesQuery || matchesQuery(entry)) &&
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
