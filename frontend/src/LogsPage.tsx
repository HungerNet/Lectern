import {
  faArrowLeft,
  faArrowsRotate,
  faBookOpen,
  faBug,
  faChevronDown,
  faChevronLeft,
  faChevronRight,
  faDownload,
  faEllipsis,
  faEyeSlash,
  faFileCircleXmark,
  faFilter,
  faPause,
  faPlay,
  faTextWidth,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useLocalStorage } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import classNames from 'classnames';
import { type MouseEvent as ReactMouseEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';
import { httpErrorToHuman } from '@/api/axios.ts';
import ActionBar from '@/elements/ActionBar.tsx';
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
import { handleRawCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { downloadBlob } from '@/lib/download/download.ts';
import { formatTimestamp } from '@/lib/format/time.ts';
import { redactConsoleLine } from '@/lib/network/redact.ts';
import { useUserSetting } from '@/lib/userSettings.ts';
import { useRedactAddresses } from '@/plugins/privacy/useRedactAddresses.ts';
import { useKeyboardShortcuts } from '@/plugins/quick-actions/useKeyboardShortcuts.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { runLastUndoEntry } from '@/stores/undoHistory.ts';
import { downloadLogs, filesKey, getFiles, isAvailable, undoScope } from './api.ts';
import CrashSummary from './CrashSummary.tsx';
import DeleteDialog from './DeleteDialog.tsx';
import FileList from './FileList.tsx';
import { timeRange, toText } from './lib/entry.ts';
import { compileQuery, filterEntries, isFiltering, summarize, validFilter } from './lib/filter.ts';
import { isWrittenTo } from './lib/groups.ts';
import { fullLabel } from './lib/labels.ts';
import { findProblems, toQuery } from './lib/problems.ts';
import { EMPTY_FILTER, type Entry, type Filter, type LogFile } from './lib/types.ts';
import { type PageState, readUrl, writeUrl } from './lib/url.ts';
import LineActions from './LineActions.tsx';
import LinesDialog, { type LineChange } from './LinesDialog.tsx';
import LogViewer from './LogViewer.tsx';
import ProblemsView from './ProblemsView.tsx';
import SearchBar from './SearchBar.tsx';
import SearchResults from './SearchResults.tsx';
import SelectionActions from './SelectionActions.tsx';
import translations from './translations.ts';
import { useExpression } from './useExpression.ts';
import { type Change, useLineChanges } from './useLineMenu.ts';
import { useLineSelection } from './useLineSelection.ts';
import { useLog } from './useLog.ts';
import { useLogMenu } from './useLogMenu.ts';
import { useLogSearch } from './useLogSearch.ts';
import { useSelection } from './useSelection.ts';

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
  const { addToast, addPendingToast } = useToast();
  const canSeeAddresses = useServerCan('logs.read-ips');
  const canDownload = useServerCan('logs.download');
  const canDelete = useServerCan('logs.delete');
  const [redact] = useRedactAddresses();
  const serverName = useServerStore((state) => state.server.name);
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
  const focusSearchNext = useRef(false);
  const [downloading, setDownloading] = useState(false);
  // The logs stay in the dialog while it closes.
  const [deleting, setDeleting] = useState<{ files: LogFile[]; opened: boolean }>({ files: [], opened: false });

  const [changing, setChanging] = useState<(LineChange & { id: number; opened: boolean }) | null>(null);

  // Where the user was in each step of the browser history, so that going back continues there.
  const places = useRef(new Map<string, number | null>());
  const currentPlace = useRef<number | null>(null);
  const place = places.current.get(location.key) ?? null;

  const list = useQuery({
    queryKey: filesKey(server),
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
  const selection = useSelection(files, path);
  const search = useLogSearch(server, files, selection.files, filter, scope === 'all');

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
  // A linked expression could hang the page, so it is tried out elsewhere first.
  const searched = useMemo(
    () => (scope === 'all' ? search.results.flatMap((result) => result.matches) : entries),
    [scope, search.results, entries],
  );
  const expression = useExpression(shownFilter.regex && pattern ? pattern : null, searched);
  const patternFor = (entry: Entry) => (shownFilter.regex && expression.matchOf(entry) === undefined ? null : pattern);
  const shown = useMemo(
    () =>
      !shownFilter.regex || !pattern
        ? filterEntries(entries, shownFilter)
        : expression.tooSlow
          ? filterEntries(entries, { ...shownFilter, query: '' })
          : filterEntries(entries, shownFilter, (entry) => expression.matchOf(entry) === true),
    [entries, shownFilter, expression],
  );
  const isChecking = expression.running && shown.length === 0;
  const filtered = isFiltering(expression.tooSlow ? { ...shownFilter, query: '' } : shownFilter);
  const range = useMemo(() => timeRange(entries), [entries]);
  // Line numbers mean something else once the log was loaded again.
  const lines = useLineSelection(shown, [path, log.load, filterKey, scope, view].join('\n'));
  const isPickingLines = lines.picking || lines.entries.length > 0;

  // Only one selection at a time can have the actions at the bottom of the page.
  useEffect(() => {
    if (selection.files.length > 0) lines.clear();
  }, [selection.files.length > 0]);
  useEffect(() => {
    if (isPickingLines) selection.clear();
  }, [isPickingLines]);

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
  const fileParam = (file: LogFile) => (file === defaultFile ? null : file.path);
  const openFile = (file: LogFile) => {
    setChoosing(false);
    selection.clear();
    selection.startAt(file.path);
    update({ file: fileParam(file), line: null, scope: 'file' });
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
    onSearch: (query: string) => setFilter({ ...filter, query, regex: false }),
  };
  const linkOf = (file: string | null, line: number | null = null) => {
    const search = writeUrl({ file, line, scope: 'file', view: 'log', filter: EMPTY_FILTER }).toString();
    return `${window.location.origin}${location.pathname}${search && `?${search}`}`;
  };

  const download = (paths: string[]) => {
    const [first] = paths;
    const name = paths.length === 1 ? first.replace(/^.*\//, '').replace(/\.gz$/, '') : `${serverName} logs.zip`;
    const pending = addPendingToast(t('viewer.preparing', {}));

    setDownloading(true);
    downloadLogs(server, paths)
      .then((blob) => {
        downloadBlob(blob, name);
        pending.settle();
      })
      .catch((error) => pending.settle(httpErrorToHuman(error), 'error'))
      .finally(() => setDownloading(false));
  };
  const downloadFiles = (files: LogFile[]) => download(files.map((file) => file.path));

  const isInUse = (file: LogFile) => !isOffline && isWrittenTo(file);
  const { canEdit, reasonAgainst } = useLineChanges(!!file && isInUse(file));
  const textOfLines = () => {
    const text = lines.entries.map(toText).join('\n');
    return redact ? redactConsoleLine(text) : text;
  };
  const changeLines = (change: Change, entries: Entry[], path: string) => {
    const changed = files.find((file) => file.path === path);
    const name = changed ? fullLabel(changed, t) : path;
    setChanging((last) => ({ id: (last?.id ?? 0) + 1, opened: true, change, file: path, name, entries }));
  };
  const onLinesChanged = (changed: string) => {
    list.refetch();
    search.refresh(changed);
    if (changed !== path) return;

    log.reload();
    // The line that was linked to may have moved.
    if (line !== null) update({ line: null }, { replace: true });
  };

  // Undoing a change may happen much later, when something else is shown.
  const latestOnChanged = useRef(onLinesChanged);
  useEffect(() => {
    latestOnChanged.current = onLinesChanged;
  });

  const askToDelete = (files: LogFile[]) => {
    const inUse = !isOffline && files.every((file) => isWrittenTo(file));
    if (canDelete && files.length > 0 && !inUse) setDeleting({ files, opened: true });
  };
  const onDeleted = (paths: string[]) => {
    selection.clear();
    if (path && paths.includes(path)) update({ file: null, line: null, view: 'log' }, { replace: true });
  };

  const focusSearch = () => document.querySelector<HTMLInputElement>('.lectern-search-input input')?.focus();
  const searchSelected = () => {
    update({ scope: 'all', line: null, view: 'log' });
    // A drawer gives the focus back to its button while it closes.
    focusSearchNext.current = choosing;
    if (choosing) setChoosing(false);
    else focusSearch();
  };

  const openMenu = useLogMenu({
    files,
    current: scope === 'file' ? file : null,
    selection,
    running: !isOffline,
    linkOf: (file) => linkOf(fileParam(file)),
    onOpen: openFile,
    onSearch: searchSelected,
    onDownload: downloadFiles,
    onDelete: askToDelete,
    onSelectLines:
      scope === 'file' && view === 'log'
        ? () => {
            setChoosing(false);
            lines.pick();
          }
        : null,
  });

  useKeyboardShortcuts({
    shortcuts: [
      {
        id: 'files.deselectAll',
        callback: () => {
          // The same key closes a menu, which should be all it does then.
          if (!document.querySelector('[role="menu"]')) selection.clear();
        },
      },
      { id: 'files.delete', callback: () => askToDelete(selection.files) },
    ],
    enabled: selection.files.length > 0 && !deleting.opened,
  });
  useKeyboardShortcuts({
    shortcuts: [
      {
        id: 'files.deselectAll',
        callback: () => {
          if (!document.querySelector('[role="menu"]')) lines.clear();
        },
      },
      {
        id: 'files.delete',
        callback: () => {
          if (!path || !canEdit || lines.entries.length === 0) return;
          const reason = reasonAgainst('delete', lines.entries);
          if (reason) addToast(reason, 'error');
          else changeLines('delete', lines.entries, path);
        },
      },
    ],
    enabled: isPickingLines && !changing?.opened,
  });
  useKeyboardShortcuts({
    shortcuts: [{ id: 'general.undo', callback: () => void runLastUndoEntry(undoScope(server)) }],
  });

  // Copies selected lines like selected text, unless there is text that was selected.
  useEffect(() => {
    if (lines.entries.length === 0) return;
    const onCopy = (event: ClipboardEvent) => {
      const isTyping = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
      if (isTyping || window.getSelection()?.toString()) return;
      event.preventDefault();
      event.clipboardData?.setData('text/plain', textOfLines());
    };
    document.addEventListener('copy', onCopy);

    return () => document.removeEventListener('copy', onCopy);
  }, [lines.entries, redact]);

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
  const name = file ? fullLabel(file, t) : path;
  // Debug logs repeat what the others say, so they are not a part of the story.
  const story = files.filter((other) => (isCrash ? other.kind === 'crash' : !['crash', 'debug'].includes(other.kind)));
  const position = file ? story.indexOf(file) : -1;
  const older = position >= 0 ? story[position + 1] : undefined;
  const newer = position > 0 ? story[position - 1] : undefined;
  const step = (file: LogFile | undefined, icon: IconDefinition, label: 'files.older' | 'files.newer') => {
    const name = file ? t(label, { name: fullLabel(file, t) }) : undefined;

    return (
      <Tooltip label={name} disabled={!file}>
        <ActionIcon
          size='sm'
          variant='subtle'
          color='gray'
          disabled={!file}
          aria-label={name}
          onClick={() => file && openFile(file)}
        >
          <FontAwesomeIcon icon={icon} size='xs' />
        </ActionIcon>
      </Tooltip>
    );
  };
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
      current={scope === 'all' ? null : file}
      selection={selection}
      running={!isOffline}
      hrefOf={(file) =>
        `${location.pathname}?${writeUrl({ ...page, file: fileParam(file), line: null, scope: 'file' })}`
      }
      onOpen={openFile}
      onMenu={openMenu}
      onDelete={(file) => askToDelete(selection.files.length > 0 ? selection.files : [file])}
    />
  );
  const isSelecting = selection.files.length > 0;
  const selectionActions = (
    <SelectionActions
      files={selection.files}
      downloading={downloading}
      onSearch={scope === 'file' ? searchSelected : null}
      onDownload={() => downloadFiles(selection.files)}
      onDelete={() => askToDelete(selection.files)}
      onClear={selection.clear}
    />
  );

  return (
    <div className={classNames('lectern', (isSelecting || isPickingLines) && 'lectern-selecting')}>
      <aside className='lectern-sidebar'>{fileList}</aside>
      <Drawer
        opened={choosing}
        onClose={() => setChoosing(false)}
        onExitTransitionEnd={() => {
          if (focusSearchNext.current) focusSearch();
          focusSearchNext.current = false;
        }}
        title={t('files.title', {})}
        size='xs'
        classNames={{ content: 'lectern-drawer', body: 'lectern-drawer-body' }}
      >
        {fileList}
        {isSelecting && <div className='lectern-drawer-actions'>{selectionActions}</div>}
      </Drawer>
      {/* The list in the drawer covers this one and has the same actions below it. */}
      <ActionBar opened={isSelecting && !choosing}>{selectionActions}</ActionBar>
      <ActionBar opened={isPickingLines && !isSelecting && !choosing}>
        <LineActions
          entries={lines.entries}
          inUse={!!file && isInUse(file)}
          onCopy={() => handleRawCopyToClipboard(textOfLines(), addToast)}
          onChange={(change, entries) => changeLines(change, entries, path)}
          onClear={lines.clear}
        />
      </ActionBar>
      {changing && (
        <LinesDialog
          key={changing.id}
          server={server}
          {...changing}
          onClose={() => setChanging({ ...changing, opened: false })}
          onChanged={(file) => latestOnChanged.current(file)}
        />
      )}
      <DeleteDialog
        {...deleting}
        running={!isOffline}
        onClose={() => setDeleting({ ...deleting, opened: false })}
        onDeleted={onDeleted}
      />

      <div className='lectern-main'>
        <SearchBar
          scope={scope}
          filter={filter}
          selected={selection.files.length}
          summary={isCounted ? summary : null}
          hasChips={scope === 'all' || !isCrash}
          onScope={(scope) => update({ scope, line: null, view: 'log' })}
          onFilter={setFilter}
          tooSlow={expression.tooSlow}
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
              {position >= 0 && story.length > 1 && (
                <span className='lectern-steps lectern-wide'>
                  {step(older, faChevronLeft, 'files.older')}
                  {step(newer, faChevronRight, 'files.newer')}
                </span>
              )}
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
              {filtered && !isChecking && view === 'log' && (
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
                className='lectern-wide'
                size='md'
                variant='default'
                aria-label={t('viewer.download', {})}
                loading={downloading}
                onClick={() => download([path])}
              >
                <FontAwesomeIcon icon={faDownload} size='sm' />
              </ActionIcon>
            </Tooltip>
          )}
          {scope === 'file' && file && (
            <Tooltip label={t('viewer.more', {})}>
              <ActionIcon
                size='md'
                variant='default'
                aria-label={t('files.actions', { name })}
                aria-haspopup='menu'
                onClick={(event: ReactMouseEvent) => openMenu(event, file)}
              >
                <FontAwesomeIcon icon={faEllipsis} size='sm' />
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
            selected={selection.files.length}
            linkOf={linkOf}
            onMenu={openMenu}
            isInUse={isInUse}
            onChange={changeLines}
            patternFor={patternFor}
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
        ) : log.loading || (view === 'problems' && !isCounted) || isChecking ? (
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
                pattern={expression.tooSlow ? null : pattern}
                wrap={wrap}
                filtered={filtered}
                follow={isLive}
                startAtEnd={log.canFollow}
                target={line}
                place={place}
                currentPlace={currentPlace}
                onLine={(line) => openLine(line)}
                linkOf={(line) => linkOf(page.file, line)}
                selection={lines}
                inUse={!!file && isInUse(file)}
                onChange={(change, entries) => changeLines(change, entries, path)}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
