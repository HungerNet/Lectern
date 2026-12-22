import { faMagnifyingGlass } from '@fortawesome/free-solid-svg-icons';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import Button from '@/elements/buttons/Button.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import type { LogFile } from './lib/types.ts';
import { dateOf } from './lib/groups.ts';
import { fileLabel, groupLabel } from './lib/labels.ts';
import LogRow, { type RowActions } from './LogRow.tsx';
import translations from './translations.ts';
import { type LogSearch, MAX_RESULTS } from './useLogSearch.ts';

interface Props extends Omit<RowActions, 'onLine'> {
  search: LogSearch;
  files: LogFile[];
  pattern?: RegExp | null;
  wrap: boolean;
  /** How far the results were scrolled when the user left them, to return there. */
  place: number | null;
  currentPlace: RefObject<number | null>;
  onOpen: (file: string, line?: number) => void;
  onClear: () => void;
}

/** What was found in all logs, grouped by log. */
export default function SearchResults({
  search,
  files,
  pattern,
  wrap,
  place,
  currentPlace,
  onOpen,
  onClear,
  ...actions
}: Props) {
  const { t, tItem } = translations.useTranslations();
  const list = useRef<HTMLDivElement>(null);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const { results, incomplete, done, total, running, error, active } = search;

  useLayoutEffect(() => {
    currentPlace.current = place;
    if (place !== null && list.current) list.current.scrollTop = place;
  }, []);

  if (!active) {
    return (
      <div className='lectern-notice'>
        <EmptyState
          flush
          icon={faMagnifyingGlass}
          title={t('search.prompt', {})}
          description={t('search.promptDescription', {})}
        />
      </div>
    );
  }

  const shown = results.reduce((sum, result) => sum + result.matches.length, 0);

  return (
    <div className='lectern-results'>
      <div className='lectern-progress'>
        {running && <div style={{ width: `${total > 0 ? Math.max(4, (done / total) * 100) : 4}%` }} />}
      </div>
      <div
        ref={list}
        className='lectern-scroll lectern-results-list'
        onScroll={(event) => {
          currentPlace.current = event.currentTarget.scrollTop;
        }}
      >
        {error && <ErrorState error={error} />}
        {!running && !error && results.length === 0 && (
          <EmptyState
            flush
            icon={faMagnifyingGlass}
            title={t('empty.noMatches', {})}
            description={t('empty.noMatchesDescription', {})}
          >
            <Button size='xs' variant='default' onClick={onClear}>
              {t('search.clear', {})}
            </Button>
          </EmptyState>
        )}
        {results.map((result) => {
          const file = files.find((file) => file.path === result.file);

          return (
            <section key={result.file}>
              <h3 className='lectern-result-file'>
                <button type='button' className='lectern-link' title={result.file} onClick={() => onOpen(result.file)}>
                  {!file
                    ? result.file
                    : file.kind === 'latest'
                      ? fileLabel(file, t)
                      : `${groupLabel(dateOf(file), t)} · ${fileLabel(file, t)}`}
                </button>
                <span className='lectern-file-info'>
                  {result.total > result.matches.length
                    ? t('search.moreInFile', { shown: result.matches.length, total: result.total.toLocaleString() })
                    : tItem('match', result.total)}
                </span>
              </h3>
              {result.matches.map((entry) => {
                const key = `${result.file}:${entry.line}`;

                return (
                  <LogRow
                    key={key}
                    {...actions}
                    entry={entry}
                    pattern={pattern}
                    wrap={wrap}
                    filtered
                    expanded={toggled.has(key)}
                    onLine={(line) => onOpen(result.file, line)}
                    onToggle={() =>
                      setToggled((toggled) => {
                        const next = new Set(toggled);
                        if (!next.delete(key)) next.add(key);
                        return next;
                      })
                    }
                  />
                );
              })}
            </section>
          );
        })}
        {!running && shown >= MAX_RESULTS && <p className='lectern-hint'>{t('search.stopped', { count: shown })}</p>}
        {incomplete.length > 0 && (
          <p className='lectern-hint'>{t('search.incomplete', { files: incomplete.join(', ') })}</p>
        )}
      </div>
    </div>
  );
}
