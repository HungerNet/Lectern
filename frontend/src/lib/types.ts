export type LogKind = 'latest' | 'archive' | 'debug' | 'crash';
export type Level = 'error' | 'warn' | 'info' | 'debug';
export type EventKind = 'chat' | 'command' | 'join' | 'leave' | 'death' | 'advancement' | 'lifecycle';

export interface LogFile {
  path: string;
  name: string;
  kind: LogKind;
  /** The date in the file name, as `YYYY-MM-DD`. */
  date: string | null;
  index: number;
  size: number;
  modified: string;
}

export interface Entry {
  line: number;
  time?: string;
  level?: Level;
  source?: string;
  thread?: string;
  event?: EventKind;
  player?: string;
  message: string;
  /** The message with its color codes, when it has any. */
  styled?: string;
  trace?: string[];
}

export interface Cursor {
  line: number;
  check: string;
}

export interface Filter {
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  levels: Level[];
  events: EventKind[];
  player: string | null;
}

export const LEVELS: Level[] = ['error', 'warn', 'info', 'debug'];

export const EMPTY_FILTER: Filter = {
  query: '',
  regex: false,
  caseSensitive: false,
  levels: [],
  events: [],
  player: null,
};
