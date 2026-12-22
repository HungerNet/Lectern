import { faBug, faCircle, faEllipsis, faFileLines } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import classNames from 'classnames';
import { memo } from 'react';
import SelectionArea from '@/elements/dnd/SelectionArea.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import type { LogFile } from './lib/types.ts';
import { fileLabel, fullLabel } from './lib/labels.ts';
import translations from './translations.ts';

interface Props {
  file: LogFile;
  href: string;
  /** When the log begins, if that is known. */
  info: string | null;
  isCurrent: boolean;
  isSelected: boolean;
  isRunning: boolean;
}

/**
 * A log in the list, which handles everything that happens to it. There can be a thousand of them,
 * so a change of the selection must only render those it is about.
 */
function FileRow({ file, href, info, isCurrent, isSelected, isRunning }: Props) {
  const { t } = translations.useTranslations();
  const name = fullLabel(file, t);

  return (
    <SelectionArea.Selectable item={file.path}>
      {(ref) => (
        <div
          ref={ref as React.Ref<HTMLDivElement>}
          data-path={file.path}
          className={classNames(
            'lectern-file',
            isCurrent && 'lectern-file-current',
            isSelected && 'lectern-file-selected',
          )}
        >
          <span className='lectern-file-mark'>
            <FontAwesomeIcon
              fixedWidth
              size='sm'
              icon={file.kind === 'crash' ? faBug : file.kind === 'latest' ? faCircle : faFileLines}
              className={classNames(`lectern-file-${file.kind}`, isRunning && 'lectern-file-running')}
            />
            <Checkbox
              size='xs'
              readOnly
              tabIndex={-1}
              checked={isSelected}
              aria-label={t('selection.select', { name })}
            />
          </span>
          <a
            href={href}
            className='lectern-file-link'
            title={`${file.path} · ${bytesToString(file.size)}`}
            draggable={false}
            aria-current={isCurrent ? 'page' : undefined}
          >
            <span className='lectern-file-name'>{fileLabel(file, t)}</span>
            <span className='lectern-file-info'>{info}</span>
          </a>
          <button
            type='button'
            className='lectern-file-more'
            tabIndex={-1}
            aria-label={t('files.actions', { name })}
            aria-haspopup='menu'
          >
            <FontAwesomeIcon icon={faEllipsis} size='sm' />
          </button>
        </div>
      )}
    </SelectionArea.Selectable>
  );
}

export default memo(FileRow);
