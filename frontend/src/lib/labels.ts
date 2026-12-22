import { getTranslations } from '@/providers/TranslationProvider.tsx';
import type { LogFile } from './types.ts';
import translations from '../translations.ts';
import { crashTimeOf, dateOf, toDateKey } from './groups.ts';

type Translate = ReturnType<typeof translations.useTranslations>['t'];

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** Creating a format is slow, and there may be hundreds of days in a list. */
function dayFormat(language: string, withYear: boolean): Intl.DateTimeFormat {
  const key = `${language} ${withYear}`;
  const known = dayFormats.get(key);
  if (known) return known;

  const format = new Intl.DateTimeFormat(language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: withYear ? 'numeric' : undefined,
  });
  dayFormats.set(key, format);
  return format;
}

/** A readable day for `YYYY-MM-DD`, or for the other groups of `groupFiles`. */
export function groupLabel(key: string, t: Translate): string {
  if (key === 'current') return t('files.current', {});
  if (key === 'debug') return t('files.debug', {});

  const now = new Date();
  if (key === toDateKey(now)) return t('files.today', {});
  if (key === toDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)))
    return t('files.yesterday', {});

  const [year, month, day] = key.split('-').map(Number);
  return dayFormat(getTranslations().language, year !== now.getFullYear()).format(new Date(year, month - 1, day));
}

export function fileLabel(file: LogFile, t: Translate): string {
  if (file.kind === 'latest') return t('files.latest', {});
  if (file.kind === 'crash') return t('files.crash', {});
  if (file.kind === 'debug') return file.name;

  return file.index > 0 ? t('files.numbered', { index: file.index }) : t('files.single', {});
}

/** Names a log outside of the list, where the day is not visible. */
export function fullLabel(file: LogFile, t: Translate): string {
  const label = fileLabel(file, t);
  if (file.kind === 'latest' || file.kind === 'debug') return label;

  return [groupLabel(dateOf(file), t), label, crashTimeOf(file)].filter(Boolean).join(' · ');
}
