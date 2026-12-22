import { axiosInstance } from '@/api/axios.ts';
import type { LineRange, LineRef } from './lib/lines.ts';
import type { Cursor, Entry, Filter, LogFile } from './lib/types.ts';

export const PACKAGE_NAME = 'dev.hungernet.lectern';

const url = (server: string, path: string) => `/api/client/servers/${server}/lectern/${path}`;

/** Where the list of logs is cached. */
export const filesKey = (server: string) => ['server', server, 'lectern', 'files'];
/** Which changes the keyboard shortcut of the panel undoes on this page. */
export const undoScope = (server: string) => `server:${server}:logs`;

export async function getFiles(server: string): Promise<LogFile[]> {
  const { data } = await axiosInstance.get<{ files: LogFile[] }>(url(server, 'files'));
  return data.files;
}

export interface Content {
  entries: Entry[];
  cut_start: boolean;
  cut_end: boolean;
  size: number;
  /** `null` for a log that cannot be followed. */
  cursor: Cursor | null;
}

export async function getContent(server: string, file: string, line: number | null, signal: AbortSignal) {
  const { data } = await axiosInstance.get<Content>(url(server, 'content'), {
    params: { file, line: line ?? undefined },
    signal,
  });
  return data;
}

export interface Tail {
  reset: boolean;
  continuation: string[];
  entries: Entry[];
  size: number;
  cursor: Cursor | null;
  more: boolean;
}

export async function getTail(server: string, file: string, cursor: Cursor, size: number, signal: AbortSignal) {
  const { data } = await axiosInstance.get<Tail>(url(server, 'tail'), { params: { file, ...cursor, size }, signal });
  return data;
}

export interface FileMatches {
  file: string;
  matches: Entry[];
  total: number;
  incomplete: boolean;
}

export async function searchFiles(server: string, files: string[], filter: Filter, signal: AbortSignal) {
  const { data } = await axiosInstance.post<{ results: FileMatches[] }>(
    url(server, 'search'),
    {
      files,
      query: filter.query,
      regex: filter.regex,
      case_sensitive: filter.caseSensitive,
      levels: filter.levels,
      events: filter.events,
      player: filter.player,
    },
    { signal },
  );
  return data.results;
}

/** An error that answers a download is sent as a file as well, which hides what it says. */
const readError = async (error: { response?: { data: unknown } }) => {
  const { response } = error;
  if (response?.data instanceof Blob) response.data = await response.data.text().then(JSON.parse, () => null);
  throw error;
};

/** One log as text, or several as a ZIP archive. */
export async function downloadLogs(server: string, files: string[]): Promise<Blob> {
  const request =
    files.length === 1
      ? axiosInstance.get<Blob>(url(server, 'download'), { params: { file: files[0] }, responseType: 'blob' })
      : axiosInstance.post<Blob>(url(server, 'download'), { files }, { responseType: 'blob' });
  const { data } = await request.catch(readError);
  return data;
}

export interface Deletion {
  deleted: number;
  /** What `restoreLogs` can bring back, which is nothing if the logs did not go to the trash. */
  entries: string[];
}

/** The backend accepts up to this many logs per request. */
const MAX_SELECTED = 1_000;
const inBatches = (values: string[]) =>
  Array.from({ length: Math.ceil(values.length / MAX_SELECTED) }, (_, index) =>
    values.slice(index * MAX_SELECTED, (index + 1) * MAX_SELECTED),
  );

export async function deleteLogs(server: string, files: string[], permanent: boolean): Promise<Deletion> {
  const total: Deletion = { deleted: 0, entries: [] };
  for (const batch of inBatches(files)) {
    const { data } = await axiosInstance.post<Deletion>(url(server, 'delete'), { files: batch, permanent });
    total.deleted += data.deleted;
    total.entries.push(...data.entries);
  }

  return total;
}

export async function restoreLogs(server: string, entries: string[]): Promise<number> {
  let restored = 0;
  for (const batch of inBatches(entries)) {
    const { data } = await axiosInstance.post<{ restored: number }>(url(server, 'restore'), { entries: batch });
    restored += data.restored;
  }

  return restored;
}

export interface RawLines {
  /** The lines as they are in the file, with their color codes. */
  text: string;
  /** Proves to the backend that a change is about these lines. */
  check: string;
  /** Whether an address in them is hidden from this user. */
  hidden: boolean;
}

export async function getLines(server: string, file: string, lines: LineRef[], signal: AbortSignal) {
  const { data } = await axiosInstance.post<RawLines>(url(server, 'lines'), { file, lines }, { signal });
  return data;
}

/** Replaces lines, or deletes them without a `text`. Returns what `undoChange` needs to undo it. */
export async function changeLines(
  server: string,
  file: string,
  lines: LineRange[],
  check: string,
  text: string | null,
): Promise<string | null> {
  const { data } = await axiosInstance.post<{ undo: string | null }>(url(server, 'edit'), { file, lines, check, text });
  return data.undo;
}

export const undoChange = (server: string, undo: string) => axiosInstance.post(url(server, 'undo-edit'), { undo });

export interface Settings {
  included_eggs: string[];
  excluded_eggs: string[];
}

const settingsUrl = `/api/admin/extensions/${PACKAGE_NAME}/settings`;

export const getSettings = () => axiosInstance.get<Settings>(settingsUrl).then(({ data }) => data);
export const updateSettings = (settings: Settings) =>
  axiosInstance.put<Settings>(settingsUrl, settings).then(({ data }) => data);

/** The backend adds this to each server, because only it knows the settings and the egg. */
export const isAvailable = (server: object): boolean =>
  (server as { lectern?: { enabled?: boolean } }).lectern?.enabled === true;

/** When logs begin, in the time zone of the server, or `null` where a log does not say. */
export async function getStarts(server: string, files: string[], signal: AbortSignal): Promise<(string | null)[]> {
  const { data } = await axiosInstance.post<{ starts: (string | null)[] }>(
    url(server, 'starts'),
    { files },
    { signal },
  );
  return data.starts;
}
