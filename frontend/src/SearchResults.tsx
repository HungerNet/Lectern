import { faMagnifyingGlass } from '@fortawesome/free-solid-svg-icons';
import { useState } from 'react';
import Button from '@/elements/buttons/Button.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Progress from '@/elements/feedback/Progress.tsx';
import { useRedactAddresses } from '@/plugins/privacy/useRedactAddresses.ts';
import type { Filter, LogFile } from './lib/types.ts';
import { compileQuery, isOnlyInTrace } from './lib/filter.ts';
import { dateOf } from './lib/groups.ts';
import { fileLabel, groupLabel } from './lib/labels.ts';
import LogRow from './LogRow.tsx';
import translations from './translations.ts';
import { MAX_RESULTS, useLogSearch } from './useLogSearch.ts';

interface Props {
  server: string;
  files: LogFile[];
  filter: Filter;
  wrap: boolean;
  onOpen: (file: string, line: number) => void;
}

/** Mounted only while all logs are searched. */
export default function SearchResults({ server, files, filter, wrap, onOpen }: Props) {
  const { t, tItem } = translations.useTranslations();
  const [redact] = useRedactAddresses();
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const { results, incomplete, done, total, running, error, active, stop } = useLogSearch(server, files, filter);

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

  const pattern = compileQuery(filter);
  const shown = results.reduce((sum, result) => sum + result.matches.length, 0);
  const found = results.reduce((sum, result) => sum + result.total, 0);

  return (
    <div className='lectern-results'>
      <div className='lectern-results-status' role='status'>
        <span>
          {tItem('match', found)} · {t('search.progress', { done, total })}
        </span>
        {running && (
          <>
            <Progress className='lectern-progress' value={total > 0 ? (done / total) * 100 : 0} />
            <Button size='compact-xs' variant='default' onClick={stop}>
              {t('search.stop', {})}
            </Button>
          </>
        )}
      </div>
      <div className='lectern-scroll lectern-results-list'>
        {error && <ErrorState error={error} />}
        {!running && !error && results.length === 0 && (
          <EmptyState
            flush
            icon={faMagnifyingGlass}
            title={t('empty.noMatches', {})}
            description={t('empty.noMatchesDescription', {})}
          />
        )}
        {results.map((result) => {
          const file = files.find((file) => file.path === result.file);

          return (
            <section key={result.file}>
              <h3 className='lectern-result-file' title={result.file}>
                {file ? `${groupLabel(dateOf(file), t)} · ${fileLabel(file, t)}` : result.file}
                <span className='lectern-file-info'>
                  {result.total > result.matches.length
                    ? t('search.moreInFile', { shown: result.matches.length, total: result.total })
                    : tItem('match', result.total)}
                </span>
              </h3>
              {result.matches.map((entry) => {
                const key = `${result.file}:${entry.line}`;

                return (
                  <LogRow
                    key={key}
                    entry={entry}
                    pattern={pattern}
                    wrap={wrap}
                    redact={redact}
                    expanded={isOnlyInTrace(entry, pattern) !== toggled.has(key)}
                    lineLabel={t('viewer.showInLog', { line: entry.line })}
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
