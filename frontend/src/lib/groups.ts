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

/** The time in the name of a crash report, which is in the time zone of the server like its log. */
export const crashTimeOf = (file: LogFile) =>
  file.kind === 'crash'
    ? (file.name
        .match(/_(\d{2})\.(\d{2})\.\d{2}/)
        ?.slice(1)
        .join(':') ?? null)
    : null;

/** Whether a running server writes to this log, which must not be deleted until it stops. */
export const isWrittenTo = (file: LogFile) => file.kind === 'latest' || file.name === 'debug.log';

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
