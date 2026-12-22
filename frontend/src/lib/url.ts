import { EMPTY_FILTER, type EventKind, type Filter, LEVELS } from './types.ts';

export type Scope = 'file' | 'all';
export type View = 'log' | 'problems';

/** What the page shows. It lives in the URL, so it can be shared and the back button works. */
export interface PageState {
  /** `null` for the latest log. */
  file: string | null;
  line: number | null;
  scope: Scope;
  view: View;
  filter: Filter;
}

export const EVENTS: EventKind[] = ['chat', 'command', 'join', 'leave', 'death', 'advancement', 'lifecycle'];

const pick = <T extends string>(value: string | null, allowed: T[]): T[] => {
  const names = value?.split(',') ?? [];
  return allowed.filter((name) => names.includes(name));
};

export function readUrl(params: URLSearchParams): PageState {
  const line = Number(params.get('line'));

  return {
    file: params.get('file') || null,
    line: Number.isSafeInteger(line) && line > 0 ? line : null,
    scope: params.get('in') === 'all' ? 'all' : 'file',
    view: params.get('view') === 'problems' ? 'problems' : 'log',
    filter: {
      ...EMPTY_FILTER,
      query: params.get('q') ?? '',
      regex: params.has('regex'),
      caseSensitive: params.has('case'),
      levels: pick(params.get('level'), LEVELS),
      events: pick(params.get('event'), EVENTS),
      player: params.get('player') || null,
    },
  };
}

export function writeUrl({ file, line, scope, view, filter }: PageState): URLSearchParams {
  const params = new URLSearchParams();
  if (file) params.set('file', file);
  if (line) params.set('line', String(line));
  if (scope === 'all') params.set('in', 'all');
  if (view === 'problems') params.set('view', 'problems');
  if (filter.query) params.set('q', filter.query);
  if (filter.regex) params.set('regex', '1');
  if (filter.caseSensitive) params.set('case', '1');
  if (filter.levels.length > 0) params.set('level', filter.levels.join(','));
  if (filter.events.length > 0) params.set('event', filter.events.join(','));
  if (filter.player) params.set('player', filter.player);

  return params;
}
