import { faDownload, faMagnifyingGlass, faTrash, faXmark } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import type { LogFile } from './lib/types.ts';
import translations from './translations.ts';

interface Props {
  files: LogFile[];
  downloading: boolean;
  /** `null` while the selected logs are searched already. */
  onSearch: (() => void) | null;
  onDownload: () => void;
  onDelete: () => void;
  onClear: () => void;
}

/** What can be done with all selected logs at once. */
export default function SelectionActions({ files, downloading, onSearch, onDownload, onDelete, onClear }: Props) {
  const { t } = translations.useTranslations();
  const canDownload = useServerCan('logs.download');
  const canDelete = useServerCan('logs.delete');

  return (
    <>
      <Tooltip label={t('selection.clear', {})}>
        <ActionIcon size='md' variant='subtle' color='gray' aria-label={t('selection.clear', {})} onClick={onClear}>
          <FontAwesomeIcon icon={faXmark} />
        </ActionIcon>
      </Tooltip>
      <span className='lectern-selection-count' role='status'>
        <strong>{t('selection.count', { count: files.length })}</strong>
        <span>{bytesToString(files.reduce((sum, file) => sum + file.size, 0))}</span>
      </span>
      {onSearch && (
        <Button
          size='xs'
          variant='default'
          leftSection={<FontAwesomeIcon icon={faMagnifyingGlass} />}
          onClick={onSearch}
        >
          {t('selection.search', {})}
        </Button>
      )}
      {canDownload && (
        <Button
          size='xs'
          variant='default'
          loading={downloading}
          leftSection={<FontAwesomeIcon icon={faDownload} />}
          onClick={onDownload}
        >
          {t('viewer.download', {})}
        </Button>
      )}
      {canDelete && (
        <Button
          size='xs'
          color='red'
          variant='light'
          leftSection={<FontAwesomeIcon icon={faTrash} />}
          onClick={onDelete}
        >
          {t('delete.button', {})}
        </Button>
      )}
    </>
  );
}
