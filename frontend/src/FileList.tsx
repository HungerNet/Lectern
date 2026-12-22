import { faBug, faCalendarDay, faCircle, faFileLines } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import classNames from 'classnames';
import { useEffect, useRef, useState } from 'react';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import DatePicker from '@/elements/input/DatePicker.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Popover from '@/elements/overlays/Popover.tsx';
import Text from '@/elements/typography/Text.tsx';
import type { LogFile } from './lib/types.ts';
import { crashTimeOf, groupFiles } from './lib/groups.ts';
import { fileLabel, groupLabel } from './lib/labels.ts';
import translations from './translations.ts';
import { useStarts } from './useStarts.ts';

/** Fewer days than this are found faster by looking at the list. */
const MIN_DAYS_FOR_CALENDAR = 7;

interface Props {
  server: string;
  files: LogFile[];
  selected: LogFile | null;
  /** Whether the latest log is being written right now. */
  running: boolean;
  onSelect: (file: LogFile) => void;
}

export default function FileList({ server, files, selected, running, onSelect }: Props) {
  const { t } = translations.useTranslations();
  const list = useRef<HTMLElement>(null);
  const [picking, setPicking] = useState(false);
  const crashes = files.filter((file) => file.kind === 'crash');
  const [tab, setTab] = useState<'logs' | 'crashes'>(selected?.kind === 'crash' ? 'crashes' : 'logs');
  const shown = tab === 'crashes' ? crashes : files.filter((file) => file.kind !== 'crash');
  const groups = groupFiles(shown);
  const startOf = useStarts(server, shown, list);

  const days = new Map(groups.filter(({ key }) => /^\d/.test(key)).map(({ key, files }) => [key, files]));
  const newestDay = days.keys().next().value;

  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [selected?.path, tab]);

  const infoOf = (file: LogFile) => {
    const time = crashTimeOf(file) ?? startOf(file);
    if (!time) return null;

    return file.kind === 'crash' ? time : t('files.from', { time });
  };

  return (
    <div className='lectern-files'>
      <div className='lectern-files-top'>
        <SegmentedControl
          className='lectern-files-tabs'
          size='xs'
          value={tab}
          onChange={(tab) => setTab(tab === 'crashes' ? 'crashes' : 'logs')}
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
                defaultDate={(selected?.date && days.has(selected.date) ? selected.date : null) ?? newestDay}
                value={selected?.date ?? null}
                minDate={[...days.keys()].at(-1)}
                maxDate={newestDay}
                excludeDate={(date) => !days.has(date)}
                onChange={(date) => {
                  const file = date ? days.get(date)?.[0] : undefined;
                  if (!file) return;
                  setPicking(false);
                  onSelect(file);
                }}
              />
            </Popover.Dropdown>
          </Popover>
        )}
      </div>
      <nav ref={list} className='lectern-files-list' aria-label={t('files.title', {})}>
        {tab === 'crashes' && crashes.length === 0 && (
          <Text c='dimmed' size='sm' ta='center' py='lg'>
            {t('files.noCrashes', {})}
          </Text>
        )}
        {groups.map((group) => (
          <section key={group.key}>
            <h3 className='lectern-day'>{groupLabel(group.key, t)}</h3>
            {group.files.map((file) => (
              <button
                key={file.path}
                type='button'
                title={file.path}
                data-path={file.path}
                className={classNames('lectern-file', file.path === selected?.path && 'lectern-file-selected')}
                aria-current={file.path === selected?.path ? 'page' : undefined}
                onClick={() => onSelect(file)}
              >
                <FontAwesomeIcon
                  fixedWidth
                  size='sm'
                  icon={file.kind === 'crash' ? faBug : file.kind === 'latest' ? faCircle : faFileLines}
                  className={classNames(
                    `lectern-file-${file.kind}`,
                    file.kind === 'latest' && running && 'lectern-file-running',
                  )}
                />
                <span className='lectern-file-name'>{fileLabel(file, t)}</span>
                <span className='lectern-file-info'>{infoOf(file)}</span>
              </button>
            ))}
          </section>
        ))}
      </nav>
    </div>
  );
}
