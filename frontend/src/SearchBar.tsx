import { faMagnifyingGlass } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useDebouncedCallback } from '@mantine/hooks';
import classNames from 'classnames';
import { useEffect, useRef, useState } from 'react';
import Button from '@/elements/buttons/Button.tsx';
import Select from '@/elements/input/Select.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import { compileQuery, isFiltering, type Summary } from './lib/filter.ts';
import { EMPTY_FILTER, type Filter, LEVELS } from './lib/types.ts';
import { EVENTS, type Scope } from './lib/url.ts';
import translations from './translations.ts';

interface Props {
  scope: Scope;
  filter: Filter;
  /** What the current log contains, to hide filters that would find nothing in it. */
  summary: Summary;
  onScope: (scope: Scope) => void;
  onFilter: (filter: Filter) => void;
}

const toggle = <T,>(values: T[], value: T) =>
  values.includes(value) ? values.filter((other) => other !== value) : [...values, value];

export default function SearchBar({ scope, filter, summary, onScope, onFilter }: Props) {
  const { t } = translations.useTranslations();
  const input = useRef<HTMLInputElement>(null);
  const sent = useRef(filter.query);
  const [query, setQuery] = useState(filter.query);

  const send = useDebouncedCallback((query: string) => {
    sent.current = query;
    onFilter({ ...filter, query });
  }, 200);

  // The query also changes from outside, such as with the back button.
  useEffect(() => {
    if (filter.query === sent.current) return;
    sent.current = filter.query;
    setQuery(filter.query);
  }, [filter.query]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'f' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey)
        return;
      // A second press reaches the search of the browser.
      if (document.activeElement === input.current || !input.current?.offsetParent) return;

      event.preventDefault();
      input.current.focus();
      input.current.select();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const inAll = scope === 'all';
  const levels = LEVELS.filter((level) => inAll || summary.levels[level] || filter.levels.includes(level));
  const events = EVENTS.filter((event) => inAll || summary.events[event] || filter.events.includes(event));
  const players =
    filter.player && !summary.players.includes(filter.player) ? [filter.player, ...summary.players] : summary.players;

  return (
    <div className='lectern-search'>
      <div className='lectern-search-row'>
        <TextInput
          ref={input}
          className='lectern-search-input'
          value={query}
          placeholder={t(inAll ? 'search.placeholderAll' : 'search.placeholder', {})}
          aria-label={t(inAll ? 'search.placeholderAll' : 'search.placeholder', {})}
          error={compileQuery(filter) === undefined && t('search.invalidRegex', {})}
          leftSection={<FontAwesomeIcon icon={faMagnifyingGlass} />}
          rightSectionWidth={72}
          rightSection={
            <div className='lectern-options'>
              <Tooltip label={t('search.caseSensitive', {})}>
                <button
                  type='button'
                  className='lectern-option'
                  aria-pressed={filter.caseSensitive}
                  onClick={() => onFilter({ ...filter, query, caseSensitive: !filter.caseSensitive })}
                  aria-label={t('search.caseSensitive', {})}
                >
                  Aa
                </button>
              </Tooltip>
              <Tooltip label={t('search.regex', {})}>
                <button
                  type='button'
                  className='lectern-option'
                  aria-pressed={filter.regex}
                  onClick={() => onFilter({ ...filter, query, regex: !filter.regex })}
                  aria-label={t('search.regex', {})}
                >
                  .*
                </button>
              </Tooltip>
            </div>
          }
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            send(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !query) return;
            setQuery('');
            send('');
          }}
        />
        <SegmentedControl
          size='sm'
          value={scope}
          onChange={(scope) => onScope(scope === 'all' ? 'all' : 'file')}
          data={[
            { value: 'file', label: t('search.thisLog', {}) },
            { value: 'all', label: t('search.allLogs', {}) },
          ]}
        />
      </div>
      <div className='lectern-chips'>
        {levels.map((level) => (
          <button
            key={level}
            type='button'
            className={classNames('lectern-chip', `lectern-chip-${level}`)}
            aria-pressed={filter.levels.includes(level)}
            onClick={() => onFilter({ ...filter, query, levels: toggle(filter.levels, level) })}
          >
            {t(`level.${level}`, {})}
            {!inAll && <span className='lectern-count'>{(summary.levels[level] ?? 0).toLocaleString()}</span>}
          </button>
        ))}
        {levels.length > 0 && events.length > 0 && <span className='lectern-separator' />}
        {events.map((event) => (
          <button
            key={event}
            type='button'
            className='lectern-chip'
            aria-pressed={filter.events.includes(event)}
            onClick={() => onFilter({ ...filter, query, events: toggle(filter.events, event) })}
          >
            {t(`event.${event}`, {})}
            {!inAll && <span className='lectern-count'>{(summary.events[event] ?? 0).toLocaleString()}</span>}
          </button>
        ))}
        {players.length > 0 && (
          <Select
            className='lectern-player'
            size='xs'
            radius='xl'
            searchable
            clearable
            placeholder={t('search.player', {})}
            aria-label={t('search.player', {})}
            data={players}
            value={filter.player}
            onChange={(player) => onFilter({ ...filter, query, player })}
          />
        )}
        {(isFiltering(filter) || query !== '') && (
          <Button size='compact-xs' variant='subtle' onClick={() => onFilter(EMPTY_FILTER)}>
            {t('search.clear', {})}
          </Button>
        )}
      </div>
    </div>
  );
}
