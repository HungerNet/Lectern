import { faCopy, faPen, faTrash, faXmark } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import type { Entry } from './lib/types.ts';
import { countLines } from './lib/lines.ts';
import translations from './translations.ts';
import { type Change, useLineChanges } from './useLineMenu.ts';

interface Props {
  entries: Entry[];
  /** Whether the server is writing to the log, which must not change then. */
  inUse: boolean;
  onCopy: () => void;
  onChange: (change: Change, entries: Entry[]) => void;
  onClear: () => void;
}

/** What can be done with all selected lines at once. */
export default function LineActions({ entries, inUse, onCopy, onChange, onClear }: Props) {
  const { t, tItem } = translations.useTranslations();
  const { canEdit, reasonAgainst } = useLineChanges(inUse);
  const isEmpty = entries.length === 0;

  const changeButton = (change: Change) => {
    const reason = isEmpty ? undefined : reasonAgainst(change, entries);

    return (
      <Tooltip label={reason} disabled={!reason} multiline w={260}>
        <Button
          size='xs'
          color={change === 'delete' ? 'red' : undefined}
          variant={change === 'delete' ? 'light' : 'default'}
          leftSection={<FontAwesomeIcon icon={change === 'delete' ? faTrash : faPen} />}
          disabled={isEmpty || reason !== undefined}
          onClick={() => onChange(change, entries)}
        >
          {t(change === 'delete' ? 'delete.button' : 'lines.editButton', {})}
        </Button>
      </Tooltip>
    );
  };

  return (
    <>
      <Tooltip label={t('selection.clear', {})}>
        <ActionIcon size='md' variant='subtle' color='gray' aria-label={t('selection.clear', {})} onClick={onClear}>
          <FontAwesomeIcon icon={faXmark} />
        </ActionIcon>
      </Tooltip>
      <span className='lectern-selection-count' role='status'>
        <strong>
          {isEmpty ? t('lines.pick', {}) : t('lines.selected', { lines: tItem('line', countLines(entries)) })}
        </strong>
      </span>
      <Button
        size='xs'
        variant='default'
        leftSection={<FontAwesomeIcon icon={faCopy} />}
        disabled={isEmpty}
        onClick={onCopy}
      >
        {t('viewer.copy', {})}
      </Button>
      {canEdit && changeButton('edit')}
      {canEdit && changeButton('delete')}
    </>
  );
}
