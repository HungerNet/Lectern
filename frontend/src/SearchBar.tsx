import {
  faCircleXmark,
  faMagnifyingGlass,
  faTriangleExclamation,
  faUser,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useDebouncedCallback } from '@mantine/hooks';
import classNames from 'classnames';
import { useEffect, useRef, useState } from 'react';
import Select from '@/elements/input/Select.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import type { Scope } from './lib/url.ts';
import { EVENT_ICONS } from './icons.ts';
import { compileQuery, type Summary } from './lib/filter.ts';
import { type EventKind, type Filter, type Level } from './lib/types.ts';
import translations from './translations.ts';

const PLAYER_NAME = /^[.*]?\w{2,20}$/;

/** Kinds of lines people look for. Joins and leaves belong together to see who was online. */
const EVENT_CHIPS: EventKind[][] = [
  ['chat'],
  ['command'],
  ['join', 'leave'],
  ['death'],
  ['advancement'],
  ['lifecycle'],
];

/** Shorter or wider than the names of the single events. */
const CHIP_LABELS: Partial<Record<EventKind, 'search.joinsAndLeaves' | 'search.restarts'>> = {
  join: 'search.joinsAndLeaves',
  lifecycle: 'search.restarts',
};

interface Props {
  scope: Scope;
  filter: Filter;
  /** How many logs are selected, which limits a search in all logs to them. */
  selected: number;
  /** What the current log contains, or `null` while that is not known. */
  summary: Summary | null;
  /** Crash reports have no kinds of lines to choose from. */
  hasChips: boolean;
  onScope: (scope: Scope) => void;
  onFilter: (filter: Filter) => void;
  /** Whether the regular expression takes too long to be used here. */
  tooSlow: boolean;
}

const toggle = <T,>(values: T[], group: T[]) =>
  group.every((value) => values.includes(value))
    ? values.filter((value) => !group.includes(value))
    : [...new Set([...values, ...group])];

export default function SearchBar({ scope, filter, selected, summary, hasChips, onScope, onFilter, tooSlow }: Props) {
  const { t, tItem } = translations.useTranslations();
  const input = useRef<HTMLInputElement>(null);
  const sent = useRef(filter.query);
  const [query, setQuery] = useState(filter.query);
  const [playerSearch, setPlayerSearch] = useState('');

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

  const clearQuery = () => {
    setQuery('');
    sent.current = '';
    onFilter({ ...filter, query: '' });
    input.current?.focus();
  };

  const inAll = scope === 'all';
  const placeholder = !inAll
    ? t('search.placeholder', {})
    : selected > 0
      ? t('search.placeholderSelected', { logs: tItem('log', selected) })
      : t('search.placeholderAll', {});

  // Info is what remains without problems, which only helps to hide debug output.
  const hasDebug = !inAll && !!summary?.levels.debug;
  const levels: Level[] = [
    'error',
    'warn',
    ...(hasDebug || filter.levels.includes('info') ? (['info'] as const) : []),
    ...(hasDebug || filter.levels.includes('debug') ? (['debug'] as const) : []),
  ];

  // A player who was not in this log can still be typed, to look for them in all logs.
  const wanted = playerSearch.trim();
  const names = new Set([...(filter.player ? [filter.player] : []), ...(summary?.players ?? [])]);
  const isSelected = wanted === filter.player;
  const players = [...names].filter((name) => isSelected || name.toLowerCase().includes(wanted.toLowerCase()));
  if (!isSelected && PLAYER_NAME.test(wanted) && !names.has(wanted)) players.push(wanted);

  const chip = (
    key: string,
    label: string,
    icon: typeof faUser | null,
    count: number | null,
    active: boolean,
    onClick: () => void,
  ) => (
    <button
      key={key}
      type='button'
      className={classNames('lectern-chip', `lectern-chip-${key}`)}
      aria-pressed={active}
      disabled={!active && count === 0}
      onClick={onClick}
    >
      {icon && <FontAwesomeIcon icon={icon} size='xs' />}
      {label}
      {count !== null && <span className='lectern-count'>{count.toLocaleString()}</span>}
    </button>
  );
  const countOf = (count: (summary: Summary) => number | undefined) =>
    inAll || !summary ? null : (count(summary) ?? 0);

  return (
    <div className='lectern-search'>
      <div className='lectern-search-row'>
        <TextInput
          ref={input}
          className='lectern-search-input'
          value={query}
          placeholder={placeholder}
          aria-label={placeholder}
          error={
            compileQuery(filter) === undefined ? t('search.invalidRegex', {}) : tooSlow && t('search.slowRegex', {})
          }
          leftSection={<FontAwesomeIcon icon={faMagnifyingGlass} />}
          rightSectionWidth={query ? 100 : 72}
          rightSection={
            <div className='lectern-options'>
              {query && (
                <button
                  type='button'
                  className='lectern-option'
                  title={t('search.clearQuery', {})}
                  aria-label={t('search.clearQuery', {})}
                  onClick={clearQuery}
                >
                  <FontAwesomeIcon icon={faXmark} />
                </button>
              )}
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
            if (event.key === 'Escape' && query) clearQuery();
          }}
        />
        {hasChips && (
          <Select
            className='lectern-player'
            searchable
            clearable
            leftSection={<FontAwesomeIcon icon={faUser} size='sm' />}
            placeholder={t('search.player', {})}
            aria-label={t('search.player', {})}
            data={players}
            value={filter.player}
            searchValue={playerSearch}
            onSearchChange={setPlayerSearch}
            onChange={(player) => onFilter({ ...filter, query, player })}
          />
        )}
        <SegmentedControl
          className='lectern-scope'
          size='sm'
          value={scope}
          onChange={(scope) => onScope(scope === 'all' ? 'all' : 'file')}
          data={[
            { value: 'file', label: t('search.thisLog', {}) },
            {
              value: 'all',
              label: selected > 0 ? t('search.selectedLogs', { count: selected }) : t('search.allLogs', {}),
            },
          ]}
        />
      </div>
      {hasChips && (
        <div className='lectern-chips'>
          {levels.map((level) =>
            chip(
              level,
              t(`level.${level}`, {}),
              level === 'error' ? faCircleXmark : level === 'warn' ? faTriangleExclamation : null,
              countOf(({ levels }) => levels[level]),
              filter.levels.includes(level),
              () => onFilter({ ...filter, query, levels: toggle(filter.levels, [level]) }),
            ),
          )}
          <span className='lectern-separator' />
          {EVENT_CHIPS.map((group) =>
            chip(
              group[0],
              t(CHIP_LABELS[group[0]] ?? `event.${group[0]}`, {}),
              EVENT_ICONS[group[0]],
              countOf(({ events }) => group.reduce((sum, event) => sum + (events[event] ?? 0), 0)),
              group.every((event) => filter.events.includes(event)),
              () => onFilter({ ...filter, query, events: toggle(filter.events, group) }),
            ),
          )}
        </div>
      )}
    </div>
  );
}
