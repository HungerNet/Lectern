import { getTranslations } from '@/providers/TranslationProvider.tsx';
import type { LogFile } from './types.ts';
import translations from '../translations.ts';
import { toDateKey } from './groups.ts';

type Translate = ReturnType<typeof translations.useTranslations>['t'];

/** A readable day for `YYYY-MM-DD`, or for the other groups of `groupFiles`. */
export function groupLabel(key: string, t: Translate): string {
  if (key === 'current') return t('files.current', {});
  if (key === 'debug') return t('files.debug', {});

  const now = new Date();
  if (key === toDateKey(now)) return t('files.today', {});
  if (key === toDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)))
    return t('files.yesterday', {});

  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(getTranslations().language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: year === now.getFullYear() ? undefined : 'numeric',
  });
}

export function fileLabel(file: LogFile, t: Translate): string {
  if (file.kind === 'latest') return t('files.latest', {});
  if (file.kind === 'crash') return t('files.crash', {});
  if (file.kind === 'debug') return file.name;

  return file.index > 0 ? t('files.numbered', { index: file.index }) : t('files.single', {});
}

export const formatTime = (timestamp: string) =>
  new Date(timestamp).toLocaleTimeString(getTranslations().language, { hour: 'numeric', minute: '2-digit' });
