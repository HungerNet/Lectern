import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Switch from '@/elements/input/Switch.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { formatSeconds } from '@/lib/format/time.ts';
import { useUndoableToast } from '@/plugins/toast/useUndoableToast.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import type { LogFile } from './lib/types.ts';
import { deleteLogs, filesKey, restoreLogs, undoScope } from './api.ts';
import { isWrittenTo } from './lib/groups.ts';
import { fullLabel } from './lib/labels.ts';
import translations from './translations.ts';

interface Props {
  files: LogFile[];
  opened: boolean;
  /** Whether the server is running, which keeps the logs it writes to. */
  running: boolean;
  onClose: () => void;
  onDeleted: (paths: string[]) => void;
}

/** Asks before deleting logs, and offers to undo it if they went to the trash. */
export default function DeleteDialog({ files, opened, running, onClose, onDeleted }: Props) {
  const { t, tItem } = translations.useTranslations();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const server = useServerStore((state) => state.server);
  const addUndoableToast = useUndoableToast(undoScope(server.uuid));
  const [permanent, setPermanent] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (opened) setPermanent(false);
  }, [opened]);

  const { retention } = server.trash;
  const trash = retention !== null && !permanent;
  const kept = running ? files.filter(isWrittenTo) : [];
  const deleted = files.filter((file) => !kept.includes(file));
  const refresh = () => queryClient.invalidateQueries({ queryKey: filesKey(server.uuid) });

  const undo = (entries: string[]) =>
    restoreLogs(server.uuid, entries)
      .then((restored) =>
        restored > 0
          ? addToast(t('delete.restored', { logs: tItem('log', restored) }), 'success')
          : addToast(t('delete.notRestored', {}), 'error'),
      )
      .catch((error) => addToast(httpErrorToHuman(error), 'error'))
      .then(refresh);

  const submit = () => {
    const paths = deleted.map((file) => file.path);
    setDeleting(true);
    deleteLogs(server.uuid, paths, !trash)
      .then(({ deleted, entries }) => {
        const logs = tItem('log', deleted);
        if (entries.length > 0) {
          addUndoableToast(t('delete.trashed', { logs }), () => undo(entries));
        } else {
          addToast(t('delete.deleted', { logs }), 'success');
        }
        queryClient.setQueryData<LogFile[]>(filesKey(server.uuid), (files) =>
          files?.filter((file) => !paths.includes(file.path)),
        );
        onDeleted(paths);
        onClose();
      })
      .catch((error) => addToast(httpErrorToHuman(error), 'error'))
      .finally(() => {
        setDeleting(false);
        // Some logs may be gone even if others could not be deleted.
        refresh();
      });
  };

  return (
    <Modal opened={opened} onClose={onClose} title={t('delete.title', { logs: tItem('log', deleted.length) })}>
      <ul className='lectern-deleted'>
        {deleted.map((file) => (
          <li key={file.path} title={file.path}>
            <span>{fullLabel(file, t)}</span>
            <span>{bytesToString(file.size)}</span>
          </li>
        ))}
      </ul>
      {kept.length > 0 && (
        <p className='lectern-note'>{t('delete.kept', { logs: kept.map((file) => fullLabel(file, t)).join(', ') })}</p>
      )}
      <p className='lectern-note'>
        {trash ? t('delete.keptInTrash', { time: formatSeconds(retention) }) : t('delete.forGood', {})}
      </p>
      {retention !== null && (
        <Switch
          mt='md'
          color='red'
          label={t('delete.permanent', {})}
          checked={permanent}
          onChange={(event) => setPermanent(event.currentTarget.checked)}
        />
      )}
      <ModalFooter>
        <Button variant='default' onClick={onClose}>
          {t('delete.cancel', {})}
        </Button>
        <Button
          color={trash ? undefined : 'red'}
          loading={deleting}
          disabled={deleted.length === 0}
          data-autofocus
          onClick={submit}
        >
          {t(trash ? 'delete.toTrash' : 'delete.button', {})}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
