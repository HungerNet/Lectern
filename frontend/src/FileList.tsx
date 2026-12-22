import { faCalendarDay } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import classNames from 'classnames';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import SelectionArea from '@/elements/dnd/SelectionArea.tsx';
import DatePicker from '@/elements/input/DatePicker.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Popover from '@/elements/overlays/Popover.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { matchesShortcut } from '@/plugins/quick-actions/useKeyboardShortcuts.ts';
import { useSelectionArea } from '@/plugins/selection/useSelectionArea.ts';
import type { LogFile } from './lib/types.ts';
import type { Selection } from './useSelection.ts';
import FileRow from './FileRow.tsx';
import { crashTimeOf, groupFiles } from './lib/groups.ts';
import { groupLabel } from './lib/labels.ts';
import translations from './translations.ts';
import { useEdgeScroll } from './useEdgeScroll.ts';
import { useStarts } from './useStarts.ts';

/** Fewer days than this are found faster by looking at the list. */
const MIN_DAYS_FOR_CALENDAR = 7;

const identify = (path: string) => path;

interface Props {
  server: string;
  files: LogFile[];
  /** The log that is open. */
  current: LogFile | null;
  selection: Selection;
  /** Whether the latest log is being written right now. */
  running: boolean;
  hrefOf: (file: LogFile) => string;
  onOpen: (file: LogFile) => void;
  onMenu: (event: ReactMouseEvent, file: LogFile) => void;
  /** Asks to delete the selection, or this log if nothing is selected. */
  onDelete: (file: LogFile) => void;
}

export default function FileList({
  server,
  files,
  current,
  selection,
  running,
  hrefOf,
  onOpen,
  onMenu,
  onDelete,
}: Props) {
  const { t, tItem } = translations.useTranslations();
  const list = useRef<HTMLElement>(null);
  const dragged = useRef(false);
  const [picking, setPicking] = useState(false);
  const crashes = files.filter((file) => file.kind === 'crash');
  const [tab, setTab] = useState<'logs' | 'crashes'>(current?.kind === 'crash' ? 'crashes' : 'logs');
  const shown = tab === 'crashes' ? crashes : files.filter((file) => file.kind !== 'crash');
  const groups = groupFiles(shown);
  const paths = groups.flatMap((group) => group.files.map((file) => file.path));
  const startOf = useStarts(server, shown, list);
  const edgeScroll = useEdgeScroll(list);
  const { onSelectedStart, onSelected } = useSelectionArea<string>({
    identify,
    getSelected: () => selection.files.map((file) => file.path),
    setSelected: selection.set,
  });

  const days = new Map(groups.filter(({ key }) => /^\d/.test(key)).map(({ key, files }) => [key, files]));
  const newestDay = days.keys().next().value;
  const isSelecting = selection.files.length > 0;

  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [current?.path, tab]);

  const infoOf = (file: LogFile) => {
    const time = crashTimeOf(file) ?? startOf(file);
    if (!time) return null;

    return file.kind === 'crash' ? time : t('files.from', { time });
  };

  const fileAt = (event: { target: EventTarget }) => {
    const path = (event.target as HTMLElement).closest<HTMLElement>('[data-path]')?.dataset.path;
    return shown.find((file) => file.path === path);
  };

  const onClick = (event: ReactMouseEvent) => {
    const file = fileAt(event);
    const target = event.target as HTMLElement;
    if (!file) return;
    if (target.closest('.lectern-file-more')) return onMenu(event, file);

    const isMark = target.closest('.lectern-file-mark') !== null;
    if (!isMark) event.preventDefault();
    // The end of a drag is a click as well, if it ends on the log where it began.
    if (dragged.current) return;

    if (event.shiftKey) selection.extendTo(file.path, paths);
    else if (isMark || event.ctrlKey || event.metaKey) selection.toggle(file.path);
    else onOpen(file);
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const file = fileAt(event);

    if (matchesShortcut(event.nativeEvent, 'files.selectAll')) selection.set(paths);
    else if (!file) return;
    else if (event.key === ' ' && event.target instanceof HTMLAnchorElement) selection.toggle(file.path);
    else if (matchesShortcut(event.nativeEvent, 'files.delete')) onDelete(file);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const next = paths[paths.indexOf(file.path) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next === undefined) return;

      if (event.shiftKey) {
        if (!isSelecting) selection.startAt(file.path);
        selection.extendTo(next, paths);
      }
      list.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(next)}"] a`)?.focus();
    } else return;

    event.preventDefault();
    // Otherwise the shortcuts for the whole page would act on the same key.
    event.nativeEvent.stopImmediatePropagation();
  };

  return (
    <div className='lectern-files'>
      <div className='lectern-files-top'>
        <SegmentedControl
          className='lectern-files-tabs'
          size='xs'
          value={tab}
          onChange={(tab) => {
            // What is selected should be visible.
            selection.clear();
            setTab(tab === 'crashes' ? 'crashes' : 'logs');
          }}
          data={[
            { value: 'logs', label: t('files.logs', {}) },
            {
              value: 'crashes',
              label: crashes.length > 0 ? `${t('files.crashes', {})} (${crashes.length})` : t('files.crashes', {}),
            },
          ]}
        />
        {days.size >= MIN_DAYS_FOR_CALENDAR && (
          <Popover opened={picking} onChange={setPicking} position='bottom-end' withinPortal={false} trapFocus>
            <Popover.Target>
              <ActionIcon
                size='md'
                variant='default'
                aria-label={t('files.pickDay', {})}
                title={t('files.pickDay', {})}
                onClick={() => setPicking(!picking)}
              >
                <FontAwesomeIcon icon={faCalendarDay} size='sm' />
              </ActionIcon>
            </Popover.Target>
            <Popover.Dropdown>
              <DatePicker
                size='xs'
                defaultDate={(current?.date && days.has(current.date) ? current.date : null) ?? newestDay}
                value={current?.date ?? null}
                minDate={[...days.keys()].at(-1)}
                maxDate={newestDay}
                excludeDate={(date) => !days.has(date)}
                onChange={(date) => {
                  const file = date ? days.get(date)?.[0] : undefined;
                  if (!file) return;
                  setPicking(false);
                  onOpen(file);
                }}
              />
            </Popover.Dropdown>
          </Popover>
        )}
      </div>
      <nav
        ref={list}
        className={classNames('lectern-files-list', isSelecting && 'lectern-files-selecting')}
        aria-label={t('files.title', {})}
        onClick={onClick}
        onContextMenu={(event) => {
          const file = fileAt(event);
          if (file) onMenu(event, file);
        }}
        onKeyDown={onKeyDown}
      >
        <SelectionArea<string>
          className='lectern-files-area'
          deferSelection
          fireEvents={false}
          onSelectedStart={(event) => {
            dragged.current = true;
            edgeScroll.start(event);
            onSelectedStart(event);
          }}
          onSelected={onSelected}
          onSelectedEnd={() => {
            edgeScroll.end();
            setTimeout(() => {
              dragged.current = false;
            });
          }}
        >
          {shown.length === 0 && (
            <Text c='dimmed' size='sm' ta='center' py='lg'>
              {t(tab === 'crashes' ? 'files.noCrashes' : 'empty.noLogs', {})}
            </Text>
          )}
          {groups.map((group) => {
            const groupPaths = group.files.map((file) => file.path);

            return (
              <section key={group.key}>
                <h3 className='lectern-day'>
                  {groupLabel(group.key, t)}
                  {group.files.length > 1 && (
                    <button type='button' onClick={() => selection.toggleGroup(groupPaths)}>
                      {t(groupPaths.every(selection.has) ? 'selection.dayClear' : 'selection.day', {})}
                    </button>
                  )}
                </h3>
                {group.files.map((file) => (
                  <FileRow
                    key={file.path}
                    file={file}
                    href={hrefOf(file)}
                    info={infoOf(file)}
                    isCurrent={file.path === current?.path}
                    isSelected={selection.has(file.path)}
                    isRunning={running && file.kind === 'latest'}
                  />
                ))}
              </section>
            );
          })}
        </SelectionArea>
      </nav>
      {shown.length > 0 && (
        <p className='lectern-files-total'>
          {t('files.total', {
            logs: tItem('log', shown.length),
            size: bytesToString(shown.reduce((sum, file) => sum + file.size, 0)),
          })}
        </p>
      )}
    </div>
  );
}
