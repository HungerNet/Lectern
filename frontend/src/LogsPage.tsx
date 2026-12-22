import {
  faArrowsRotate,
  faBookOpen,
  faChevronDown,
  faDownload,
  faEyeSlash,
  faFilter,
  faPause,
  faPlay,
  faTextWidth,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { z } from 'zod';
import { httpErrorToHuman } from '@/api/axios.ts';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Drawer from '@/elements/overlays/Drawer.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import { downloadBlob } from '@/lib/download/download.ts';
import { useUserSetting } from '@/lib/userSettings.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { downloadLog, getFiles, isAvailable } from './api.ts';
import CrashSummary from './CrashSummary.tsx';
import FileList from './FileList.tsx';
import { compileQuery, filterEntries, isFiltering, summarize } from './lib/filter.ts';
import { dateOf } from './lib/groups.ts';
import { fileLabel, groupLabel } from './lib/labels.ts';
import { findProblems } from './lib/problems.ts';
import { EMPTY_FILTER, type Entry, type LogFile } from './lib/types.ts';
import { type PageState, readUrl, writeUrl } from './lib/url.ts';
import LogViewer from './LogViewer.tsx';
import ProblemsView from './ProblemsView.tsx';
import SearchBar from './SearchBar.tsx';
import SearchResults from './SearchResults.tsx';
import translations from './translations.ts';
import { useLog } from './useLog.ts';

const FILES_REFRESH_INTERVAL = 60_000;
const NO_FILES: LogFile[] = [];
const NO_ENTRIES: Entry[] = [];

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
  const { t } = translations.useTranslations();
  const { addToast } = useToast();
  const canSeeAddresses = useServerCan('logs.read-ips');
  const canDownload = useServerCan('logs.download');

  const [params, setParams] = useSearchParams();
  const page = readUrl(params);
  const { scope, view, filter, line } = page;
  const [wrap, setWrap] = useUserSetting('dev_hungernet_lectern::wrap', z.boolean(), true);
  const [live, setLive] = useState(true);
  const [choosing, setChoosing] = useState(false);
  const [downloading, setDownloading] = useState(false);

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

  // A start of the server moves the latest log to the archive.
  useEffect(() => {
    if (log.load > 1) list.refetch();
  }, [log.load]);

  // Counting and filtering may lag behind on a big log, but typing and scrolling must not.
  const deferredEntries = useDeferredValue(entries);
  const filterKey = useDeferredValue(JSON.stringify(filter));
  const summary = useMemo(() => summarize(deferredEntries), [deferredEntries]);
  const problems = useMemo(() => findProblems(deferredEntries), [deferredEntries]);
  const pattern = useMemo(() => compileQuery(JSON.parse(filterKey)), [filterKey]);
  const shown = useMemo(() => filterEntries(entries, JSON.parse(filterKey)), [entries, filterKey]);
  const filtered = isFiltering(filter);

  /** `replace` is for changes that are not worth a step of the back button. */
  const update = (change: Partial<PageState>, replace = false) =>
    setParams((params) => writeUrl({ ...readUrl(params), ...change }), { replace });

  const openFile = (file: LogFile) => {
    setChoosing(false);
    update({ file: file === defaultFile ? null : file.path, line: null, scope: 'file' });
  };
  const openLine = (line: number, file = page.file) =>
    update({ file, line, scope: 'file', view: 'log', filter: EMPTY_FILTER });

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

  const name = file
    ? file.kind === 'latest' || file.kind === 'debug'
      ? fileLabel(file, t)
      : `${groupLabel(dateOf(file), t)} · ${fileLabel(file, t)}`
    : path;
  const fileList = (
    <FileList key={file?.kind} files={files} selected={scope === 'all' ? null : file} onSelect={openFile} />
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
          summary={summary}
          onScope={(scope) => update({ scope, line: null })}
          onFilter={(filter) => update({ filter, line: null }, true)}
        />

        <div className='lectern-bar'>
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
              {file?.kind !== 'crash' && (
                <SegmentedControl
                  size='xs'
                  value={view}
                  onChange={(view) => update({ view: view === 'problems' ? 'problems' : 'log', line: null })}
                  data={[
                    { value: 'log', label: t('viewer.log', {}) },
                    {
                      value: 'problems',
                      label:
                        problems.length > 0
                          ? `${t('viewer.problems', {})} (${problems.length})`
                          : t('viewer.problems', {}),
                    },
                  ]}
                />
              )}
            </>
          )}
          <span className='lectern-spacer' />
          {!canSeeAddresses && (
            <Tooltip label={t('viewer.ipsHiddenDescription', {})} multiline w={260}>
              <Badge
                variant='light'
                color='gray'
                tt='none'
                leftSection={<FontAwesomeIcon icon={faEyeSlash} size='xs' />}
              >
                {t('viewer.ipsHidden', {})}
              </Badge>
            </Tooltip>
          )}
          {scope === 'file' && log.canFollow && (
            <Tooltip label={t(live ? 'viewer.pause' : 'viewer.resume', {})}>
              <Button
                size='xs'
                variant='default'
                aria-label={t(live ? 'viewer.pause' : 'viewer.resume', {})}
                leftSection={live ? <span className='lectern-live' /> : <FontAwesomeIcon icon={faPause} size='xs' />}
                rightSection={<FontAwesomeIcon icon={live ? faPause : faPlay} size='xs' />}
                onClick={() => setLive(!live)}
              >
                {t(live ? 'viewer.live' : 'viewer.paused', {})}
              </Button>
            </Tooltip>
          )}
          <Tooltip label={t('viewer.wrap', {})}>
            <ActionIcon
              size='md'
              variant={wrap ? 'light' : 'default'}
              aria-pressed={wrap}
              aria-label={t('viewer.wrap', {})}
              onClick={() => setWrap(!wrap)}
            >
              <FontAwesomeIcon icon={faTextWidth} size='sm' />
            </ActionIcon>
          </Tooltip>
          {scope === 'file' && (
            <>
              <Tooltip label={t('viewer.refresh', {})}>
                <ActionIcon size='md' variant='default' aria-label={t('viewer.refresh', {})} onClick={log.reload}>
                  <FontAwesomeIcon icon={faArrowsRotate} size='sm' />
                </ActionIcon>
              </Tooltip>
              {canDownload && (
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
            </>
          )}
        </div>

        {scope === 'all' ? (
          <SearchResults
            server={server}
            files={files}
            filter={filter}
            wrap={wrap}
            onOpen={(file, line) => openLine(line, file)}
          />
        ) : log.error ? (
          <div className='lectern-notice'>
            <ErrorState error={log.error} onRetry={log.reload} />
          </div>
        ) : log.loading ? (
          <div className='lectern-notice'>
            <Spinner.Centered />
          </div>
        ) : view === 'problems' && file?.kind !== 'crash' ? (
          <ProblemsView problems={problems} onShow={(line) => openLine(line)} />
        ) : (
          <>
            {file?.kind === 'crash' && <CrashSummary entries={entries} />}
            {(log.content?.cut_start || log.content?.cut_end) && (
              <p className='lectern-hint'>{t(log.content.cut_end ? 'viewer.cutEnd' : 'viewer.cutStart', {})}</p>
            )}
            {shown.length === 0 ? (
              <div className='lectern-notice'>
                <EmptyState
                  flush
                  icon={filtered ? faFilter : faBookOpen}
                  title={t(filtered ? 'empty.noMatches' : 'empty.emptyLog', {})}
                  description={filtered ? t('empty.noMatchesDescription', {}) : ''}
                />
              </div>
            ) : (
              <LogViewer
                key={`${path}\n${filtered}`}
                entries={shown}
                pattern={pattern}
                wrap={wrap}
                filtered={filtered}
                follow={live && log.canFollow}
                startAtEnd={log.canFollow}
                target={line}
                onSelectLine={(line) => openLine(line)}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
