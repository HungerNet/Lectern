import {
  faArrowLeft,
  faArrowsRotate,
  faBookOpen,
  faBug,
  faChevronDown,
  faDownload,
  faEyeSlash,
  faFileCircleXmark,
  faFilter,
  faPause,
  faPlay,
  faTextWidth,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useLocalStorage } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';
import { httpErrorToHuman } from '@/api/axios.ts';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import CloseButton from '@/elements/buttons/CloseButton.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Drawer from '@/elements/overlays/Drawer.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import { downloadBlob } from '@/lib/download/download.ts';
import { formatTimestamp } from '@/lib/format/time.ts';
import { useUserSetting } from '@/lib/userSettings.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { downloadLog, getFiles, isAvailable } from './api.ts';
import CrashSummary from './CrashSummary.tsx';
import FileList from './FileList.tsx';
import { timeRange } from './lib/entry.ts';
import { compileQuery, filterEntries, isFiltering, summarize, validFilter } from './lib/filter.ts';
import { dateOf } from './lib/groups.ts';
import { fileLabel, groupLabel } from './lib/labels.ts';
import { findProblems, toQuery } from './lib/problems.ts';
import { EMPTY_FILTER, type Entry, type Filter, type LogFile } from './lib/types.ts';
import { type PageState, readUrl, writeUrl } from './lib/url.ts';
import LogViewer from './LogViewer.tsx';
import ProblemsView from './ProblemsView.tsx';
import SearchBar from './SearchBar.tsx';
import SearchResults from './SearchResults.tsx';
import translations from './translations.ts';
import { useLog } from './useLog.ts';
import { useLogSearch } from './useLogSearch.ts';

const FILES_REFRESH_INTERVAL = 60_000;
/** How long a crash is worth pointing out. */
const RECENT_CRASH = 24 * 60 * 60 * 1000;
const NO_FILES: LogFile[] = [];
const NO_ENTRIES: Entry[] = [];

/** Kept with a step in the browser history that was taken from a list, to offer the way back. */
interface Origin {
  lecternOrigin?: 'results' | 'problems';
}

export default function LogsPage() {
  const { t } = translations.useTranslations();
  const server = useServerStore((state) => state.server);

  return (
    <ServerContentContainer title={t('title', {})}>
      {isAvailable(server) ? (
        <Logs key={server.uuid} server={server.uuid} />
      ) : (
        <EmptyState
          icon={faBookOpen}
          title={t('empty.unavailable', {})}
          description={t('empty.unavailableDescription', {})}
        />
      )}
    </ServerContentContainer>
  );
}

function Logs({ server }: { server: string }) {
  const { t, tItem } = translations.useTranslations();
  const { addToast } = useToast();
  const canSeeAddresses = useServerCan('logs.read-ips');
  const canDownload = useServerCan('logs.download');
  const isOffline = useServerStore((state) => state.socketConnected && state.state === 'offline');

  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const origin = (location.state as Origin | null)?.lecternOrigin;
  const page = readUrl(params);
  const { scope, view, filter, line } = page;
  const [wrap, setWrap] = useUserSetting('dev_hungernet_lectern::wrap', z.boolean(), true);
  const [dismissedCrash, setDismissedCrash] = useLocalStorage({ key: `lectern-crash-${server}`, defaultValue: '' });
  const [live, setLive] = useState(true);
  const [choosing, setChoosing] = useState(false);
  const [downloading, setDownloading] = useState(false);

  // Where the user was in each step of the browser history, so that going back continues there.
  const places = useRef(new Map<string, number | null>());
  const currentPlace = useRef<number | null>(null);
  const place = places.current.get(location.key) ?? null;

  const list = useQuery({
    queryKey: ['server', server, 'lectern', 'files'],
    queryFn: () => getFiles(server),
    refetchInterval: FILES_REFRESH_INTERVAL,
  });
  const files = list.data ?? NO_FILES;
  const defaultFile =
    files.find((file) => file.kind === 'latest') ?? files.find((file) => file.kind !== 'debug') ?? null;
  const file = page.file ? (files.find((file) => file.path === page.file) ?? null) : defaultFile;
  // A linked log is opened even when it is not listed, which explains what is wrong with it.
  const path = page.file ?? defaultFile?.path ?? null;

  const log = useLog(server, path, line, live);
  const entries = log.content?.entries ?? NO_ENTRIES;
  const search = useLogSearch(server, files, filter, scope === 'all');

  // A start of the server moves the latest log to the archive.
  useEffect(() => {
    if (log.load > 1) list.refetch();
  }, [log.load]);

  // Counting and filtering may lag behind on a big log, but typing and scrolling must not.
  const loaded = useMemo(() => ({ path, entries }), [path, entries]);
  const counted = useDeferredValue(loaded);
  const isCounted = counted.path === path && (counted.entries.length > 0 || (!!log.content && entries.length === 0));
  const filterKey = useDeferredValue(JSON.stringify(validFilter(filter)));
  const summary = useMemo(() => summarize(counted.entries), [counted]);
  const problems = useMemo(() => findProblems(counted.entries), [counted]);
  const shownFilter: Filter = useMemo(() => JSON.parse(filterKey), [filterKey]);
  const pattern = useMemo(() => compileQuery(shownFilter), [shownFilter]);
  const shown = useMemo(() => filterEntries(entries, shownFilter), [entries, shownFilter]);
  const filtered = isFiltering(shownFilter);
  const range = useMemo(() => timeRange(entries), [entries]);

  /** Takes a step in the browser history, or changes the current one with `replace`. */
  const update = (change: Partial<PageState>, { replace = false, from }: { replace?: boolean; from?: Origin } = {}) => {
    if (!replace) places.current.set(location.key, currentPlace.current);
    setParams((params) => writeUrl({ ...readUrl(params), ...change }), {
      replace,
      state: replace ? location.state : from,
    });
  };

  const setFilter = (filter: Filter) =>
    // Filters apply to the log, so using one leaves the list of problems.
    update({ filter, line: null, view: 'log' }, { replace: view === 'log' });
  const openFile = (file: LogFile) => {
    setChoosing(false);
    update({ file: file === defaultFile ? null : file.path, line: null, scope: 'file' });
  };
  const openLine = (line: number, file = page.file) => {
    // Pointing at lines of a log is not a step to go back from.
    if (scope === 'file' && view === 'log' && !filtered) return update({ line }, { replace: true });

    update(
      { file, line, scope: 'file', view: 'log', filter: EMPTY_FILTER },
      { from: { lecternOrigin: view === 'problems' ? 'problems' : 'results' } },
    );
  };
  const rowActions = {
    onPlayer: (player: string) => setFilter({ ...filter, player }),
    onSource: (source: string) => setFilter({ ...filter, query: source, regex: false }),
  };

  const download = () => {
    if (!path) return;
    setDownloading(true);
    downloadLog(server, path)
      .then((blob) => downloadBlob(blob, path.replace(/^.*\//, '').replace(/\.gz$/, '')))
      .catch((error) => addToast(httpErrorToHuman(error), 'error'))
      .finally(() => setDownloading(false));
  };

  if (list.isPending) return <Spinner.Centered />;
  if (list.isError) {
    return <ErrorState error={httpErrorToHuman(list.error)} onRetry={list.refetch} retrying={list.isFetching} />;
  }
  if (!path) {
    return (
      <EmptyState icon={faBookOpen} title={t('empty.noLogs', {})} description={t('empty.noLogsDescription', {})} />
    );
  }

  const isCrash = file?.kind === 'crash';
  const isLive = live && log.canFollow;
  const name = !file
    ? path
    : file.kind === 'latest' || file.kind === 'debug'
      ? fileLabel(file, t)
      : `${groupLabel(dateOf(file), t)} · ${fileLabel(file, t)}`;
  const newestCrash = files.find((file) => file.kind === 'crash');
  const recentCrash =
    scope === 'file' &&
    view === 'log' &&
    !isFiltering(filter) &&
    file?.kind === 'latest' &&
    newestCrash &&
    newestCrash.path !== dismissedCrash &&
    Date.now() - new Date(newestCrash.modified).getTime() < RECENT_CRASH
      ? newestCrash
      : null;

  const fileList = (
    <FileList
      key={file?.kind === 'crash' ? 'crashes' : 'logs'}
      server={server}
      files={files}
      selected={scope === 'all' ? null : file}
      running={!isOffline}
      onSelect={openFile}
    />
  );

  return (
    <div className='lectern'>
      <aside className='lectern-sidebar'>{fileList}</aside>
      <Drawer opened={choosing} onClose={() => setChoosing(false)} title={t('files.title', {})} size='xs'>
        {fileList}
      </Drawer>

      <div className='lectern-main'>
        <SearchBar
          scope={scope}
          filter={filter}
          summary={isCounted ? summary : null}
          hasChips={scope === 'all' || !isCrash}
          onScope={(scope) => update({ scope, line: null, view: 'log' })}
          onFilter={setFilter}
        />

        <div className='lectern-bar'>
          {origin && scope === 'file' && (
            <Button
              size='xs'
              variant='light'
              leftSection={<FontAwesomeIcon icon={faArrowLeft} />}
              onClick={() => {
                places.current.set(location.key, currentPlace.current);
                navigate(-1);
              }}
            >
              {t(origin === 'problems' ? 'viewer.backToProblems' : 'viewer.backToResults', {})}
            </Button>
          )}
          <Button
            className='lectern-choose'
            size='xs'
            variant='default'
            rightSection={<FontAwesomeIcon icon={faChevronDown} size='xs' />}
            onClick={() => setChoosing(true)}
          >
            {scope === 'all' ? t('files.title', {}) : name}
          </Button>
          {scope === 'file' && (
            <>
              <strong className='lectern-name' title={path}>
                {name}
              </strong>
              {range && !log.content?.cut_start && !log.content?.cut_end && (
                <span className='lectern-range'>
                  {log.canFollow ? t('viewer.since', { time: range.start }) : t('viewer.range', range)}
                </span>
              )}
              {!isCrash && (
                <SegmentedControl
                  size='xs'
                  value={view}
                  onChange={(view) =>
                    update({ view: view === 'problems' ? 'problems' : 'log', line: null, filter: EMPTY_FILTER })
                  }
                  data={[
                    { value: 'log', label: t('viewer.log', {}) },
                    {
                      value: 'problems',
                      label:
                        isCounted && problems.length > 0
                          ? `${t('viewer.problems', {})} (${problems.length})`
                          : t('viewer.problems', {}),
                    },
                  ]}
                />
              )}
              {filtered && view === 'log' && (
                <span className='lectern-found' role='status'>
                  {tItem('match', shown.length)}
                </span>
              )}
            </>
          )}
          {scope === 'all' && search.active && (
            <span className='lectern-found' role='status'>
              {tItem(
                'match',
                search.results.reduce((sum, { total }) => sum + total, 0),
              )}
              <span className='lectern-range'>
                {' · '}
                {t('search.progress', { done: search.done, total: search.total })}
              </span>
            </span>
          )}
          {scope === 'all' && search.running && (
            <Button size='compact-xs' variant='default' onClick={search.stop}>
              {t('search.stop', {})}
            </Button>
          )}
          {isFiltering(filter) && (
            <Button size='compact-xs' variant='subtle' onClick={() => setFilter(EMPTY_FILTER)}>
              {t('search.clear', {})}
            </Button>
          )}
          <span className='lectern-spacer' />
          {!canSeeAddresses && (
            <Tooltip label={t('viewer.ipsHiddenDescription', {})} multiline w={260}>
              <Badge
                variant='light'
                color='gray'
                aria-label={t('viewer.ipsHidden', {})}
                tt='none'
                leftSection={<FontAwesomeIcon icon={faEyeSlash} size='xs' />}
              >
                <span className='lectern-wide'>{t('viewer.ipsHidden', {})}</span>
              </Badge>
            </Tooltip>
          )}
          {scope === 'file' && log.canFollow && (
            <Tooltip
              multiline
              label={isLive && isOffline ? t('viewer.offline', {}) : t(live ? 'viewer.pause' : 'viewer.resume', {})}
            >
              <Button
                size='xs'
                variant='default'
                aria-label={t(live ? 'viewer.pause' : 'viewer.resume', {})}
                leftSection={<span className={`lectern-live ${isLive && !isOffline ? 'lectern-live-on' : ''}`} />}
                rightSection={<FontAwesomeIcon icon={live ? faPause : faPlay} size='xs' className='lectern-wide' />}
                onClick={() => setLive(!live)}
              >
                {t(live ? 'viewer.live' : 'viewer.paused', {})}
              </Button>
            </Tooltip>
          )}
          {scope === 'file' && (file?.kind === 'latest' || file?.kind === 'debug') && log.content && !log.canFollow && (
            <Tooltip label={t('viewer.refresh', {})}>
              <ActionIcon size='md' variant='default' aria-label={t('viewer.refresh', {})} onClick={log.reload}>
                <FontAwesomeIcon icon={faArrowsRotate} size='sm' />
              </ActionIcon>
            </Tooltip>
          )}
          {(scope === 'all' || view === 'log') && (
            <Tooltip label={t('viewer.wrap', {})}>
              <ActionIcon
                className='lectern-wide'
                size='md'
                variant={wrap ? 'light' : 'default'}
                aria-pressed={wrap}
                aria-label={t('viewer.wrap', {})}
                onClick={() => setWrap(!wrap)}
              >
                <FontAwesomeIcon icon={faTextWidth} size='sm' />
              </ActionIcon>
            </Tooltip>
          )}
          {scope === 'file' && canDownload && !log.error && (
            <Tooltip label={t('viewer.download', {})}>
              <ActionIcon
                size='md'
                variant='default'
                aria-label={t('viewer.download', {})}
                loading={downloading}
                onClick={download}
              >
                <FontAwesomeIcon icon={faDownload} size='sm' />
              </ActionIcon>
            </Tooltip>
          )}
        </div>

        {recentCrash && (
          <div className='lectern-banner'>
            <FontAwesomeIcon icon={faBug} />
            <span>{t('crash.recent', { time: formatTimestamp(recentCrash.modified) })}</span>
            <Button size='compact-xs' variant='light' color='red' onClick={() => openFile(recentCrash)}>
              {t('crash.view', {})}
            </Button>
            <CloseButton
              size='sm'
              aria-label={t('crash.dismiss', {})}
              onClick={() => setDismissedCrash(recentCrash.path)}
            />
          </div>
        )}

        {scope === 'all' ? (
          <SearchResults
            {...rowActions}
            search={search}
            files={files}
            pattern={pattern}
            wrap={wrap}
            place={place}
            currentPlace={currentPlace}
            onOpen={(path, line) =>
              line === undefined ? update({ file: path, line: null, scope: 'file' }) : openLine(line, path)
            }
            onClear={() => setFilter(EMPTY_FILTER)}
          />
        ) : log.error && page.file && !file ? (
          <div className='lectern-notice'>
            <EmptyState
              flush
              icon={faFileCircleXmark}
              title={t('empty.missing', {})}
              description={t('empty.missingDescription', {})}
            >
              <Button size='xs' variant='default' onClick={() => update({ file: null, line: null })}>
                {t('empty.openLatest', {})}
              </Button>
            </EmptyState>
          </div>
        ) : log.error ? (
          <div className='lectern-notice'>
            <ErrorState error={log.error} onRetry={log.reload} />
          </div>
        ) : log.loading || (view === 'problems' && !isCounted) ? (
          <div className='lectern-notice'>
            <Spinner.Centered />
          </div>
        ) : view === 'problems' && !isCrash ? (
          <ProblemsView
            problems={problems}
            onShow={(line) => openLine(line)}
            onShowAll={(problem) =>
              setFilter({ ...EMPTY_FILTER, query: toQuery(problem), caseSensitive: true, levels: [problem.level] })
            }
          />
        ) : (
          <>
            {isCrash && <CrashSummary entries={entries} />}
            {(log.content?.cut_start || log.content?.cut_end) && (
              <p className='lectern-hint'>{t(log.content.cut_end ? 'viewer.cutEnd' : 'viewer.cutStart', {})}</p>
            )}
            {shown.length === 0 ? (
              <div className='lectern-notice'>
                {filtered ? (
                  <EmptyState
                    flush
                    icon={faFilter}
                    title={t('empty.noMatches', {})}
                    description={t('empty.noMatchesInLog', {})}
                  >
                    <div className='lectern-choices'>
                      <Button size='xs' onClick={() => update({ scope: 'all', line: null })}>
                        {t('search.searchAll', {})}
                      </Button>
                      <Button size='xs' variant='default' onClick={() => setFilter(EMPTY_FILTER)}>
                        {t('search.clear', {})}
                      </Button>
                    </div>
                  </EmptyState>
                ) : (
                  <EmptyState flush icon={faBookOpen} title={t('empty.emptyLog', {})} description='' />
                )}
              </div>
            ) : (
              <LogViewer
                key={`${path}\n${filtered}`}
                {...rowActions}
                entries={shown}
                pattern={pattern}
                wrap={wrap}
                filtered={filtered}
                follow={isLive}
                startAtEnd={log.canFollow}
                target={line}
                place={place}
                currentPlace={currentPlace}
                onLine={(line) => openLine(line)}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
