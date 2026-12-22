import { faBug, faCircle, faFileLines } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import classNames from 'classnames';
import { useState } from 'react';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import type { LogFile } from './lib/types.ts';
import { groupFiles } from './lib/groups.ts';
import { fileLabel, formatTime, groupLabel } from './lib/labels.ts';
import translations from './translations.ts';

interface Props {
  files: LogFile[];
  selected: LogFile | null;
  onSelect: (file: LogFile) => void;
}

export default function FileList({ files, selected, onSelect }: Props) {
  const { t } = translations.useTranslations();
  const crashes = files.filter((file) => file.kind === 'crash');
  const [tab, setTab] = useState<'logs' | 'crashes'>(selected?.kind === 'crash' ? 'crashes' : 'logs');
  const shown = tab === 'crashes' ? crashes : files.filter((file) => file.kind !== 'crash');

  return (
    <div className='lectern-files'>
      <SegmentedControl
        fullWidth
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
      <nav className='lectern-files-list' aria-label={t('files.title', {})}>
        {tab === 'crashes' && crashes.length === 0 && (
          <Text c='dimmed' size='sm' ta='center' py='lg'>
            {t('files.noCrashes', {})}
          </Text>
        )}
        {groupFiles(shown).map((group) => (
          <section key={group.key}>
            <h3 className='lectern-day'>{groupLabel(group.key, t)}</h3>
            {group.files.map((file) => (
              <button
                key={file.path}
                type='button'
                title={file.path}
                className={classNames('lectern-file', file.path === selected?.path && 'lectern-file-selected')}
                aria-current={file.path === selected?.path ? 'page' : undefined}
                onClick={() => onSelect(file)}
              >
                <FontAwesomeIcon
                  fixedWidth
                  size='sm'
                  icon={file.kind === 'crash' ? faBug : file.kind === 'latest' ? faCircle : faFileLines}
                  className={`lectern-file-${file.kind}`}
                />
                <span className='lectern-file-name'>{fileLabel(file, t)}</span>
                <span className='lectern-file-info'>
                  {file.kind === 'archive'
                    ? t('files.ended', { time: formatTime(file.modified) })
                    : file.kind === 'crash'
                      ? formatTime(file.modified)
                      : bytesToString(file.size, 1)}
                </span>
              </button>
            ))}
          </section>
        ))}
      </nav>
    </div>
  );
}
