import { axiosInstance } from '@/api/axios.ts';
import type { Cursor, Entry, Filter, LogFile } from './lib/types.ts';

export const PACKAGE_NAME = 'dev.hungernet.lectern';

const url = (server: string, path: string) => `/api/client/servers/${server}/lectern/${path}`;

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

export async function downloadLog(server: string, file: string): Promise<Blob> {
  const { data } = await axiosInstance.get<Blob>(url(server, 'download'), { params: { file }, responseType: 'blob' });
  return data;
}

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
