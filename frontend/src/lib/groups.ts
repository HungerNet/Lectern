import type { LogFile } from './types.ts';

export interface LogGroup {
  /** `current`, `debug`, or a date as `YYYY-MM-DD`. */
  key: string;
  files: LogFile[];
}

export function toDateKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const dateOf = (file: LogFile) => file.date ?? toDateKey(new Date(file.modified));

/** Groups files by day. Expects them sorted from newest to oldest, as the backend returns them. */
export function groupFiles(files: LogFile[]): LogGroup[] {
  const groups = new Map<string, LogFile[]>();
  const debug: LogFile[] = [];

  for (const file of files) {
    if (file.kind === 'debug') {
      debug.push(file);
      continue;
    }

    const key = file.kind === 'latest' ? 'current' : dateOf(file);
    const group = groups.get(key);
    if (group) group.push(file);
    else groups.set(key, [file]);
  }

  return [
    ...[...groups].map(([key, files]) => ({ key, files })),
    ...(debug.length > 0 ? [{ key: 'debug', files: debug }] : []),
  ];
}
