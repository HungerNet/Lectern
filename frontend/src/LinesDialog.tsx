import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import TextArea from '@/elements/input/TextArea.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import { redactConsoleLine } from '@/lib/network/redact.ts';
import { useRedactAddresses } from '@/plugins/privacy/useRedactAddresses.ts';
import { useUndoableToast } from '@/plugins/toast/useUndoableToast.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import type { Entry } from './lib/types.ts';
import type { Change } from './useLineMenu.ts';
import { changeLines, getLines, type RawLines, undoChange, undoScope } from './api.ts';
import { countLines, hideEscapes, showEscapes, toRefs } from './lib/lines.ts';
import translations from './translations.ts';

export interface LineChange {
  change: Change;
  /** The log the lines are in. */
  file: string;
  /** Its name, as shown on the page. */
  name: string;
  entries: Entry[];
}

interface Props extends LineChange {
  server: string;
  opened: boolean;
  onClose: () => void;
  /** Called whenever the log is different from what is shown, also after undoing a change. */
  onChanged: (file: string) => void;
}

/** Changes or deletes lines of a log, after showing exactly what is in them. */
export default function LinesDialog({ server, change, file, name, entries, opened, onClose, onChanged }: Props) {
  const { t, tItem } = translations.useTranslations();
  const { addToast } = useToast();
  const addUndoableToast = useUndoableToast(undoScope(server));
  const [redact, setRedact] = useState(useRedactAddresses()[0]);
  const [raw, setRaw] = useState<RawLines | null>(null);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);

  const original = raw ? showEscapes(raw.text) : '';
  const isEditing = change === 'edit';
  const isChanged = isEditing && text !== original;
  // Nothing is left of the lines then, not even an empty one.
  const isDeleting = !isEditing || text === '';
  const lines = tItem('line', countLines(entries));
  const refs = toRefs(entries);

  const fail = (error: unknown) => {
    addToast(httpErrorToHuman(error), 'error');
    onChanged(file);
    // What the user wrote would be lost.
    if (!isChanged) onClose();
  };

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    getLines(server, file, refs, controller.signal)
      .then((raw) => {
        setRaw(raw);
        setText(showEscapes(raw.text));
      })
      .catch((error) => !controller.signal.aborted && fail(error));

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (raw && !isEditing) confirm.current?.focus();
  }, [raw]);

  const undo = (token: string) =>
    undoChange(server, token)
      .then(() => addToast(t('lines.undone', {}), 'success'))
      .catch((error) => addToast(httpErrorToHuman(error), 'error'))
      .then(() => onChanged(file));

  const submit = () => {
    if (!raw) return;
    setSaving(true);
    const ranges = refs.map(({ line, count }) => ({ line, count }));

    changeLines(server, file, ranges, raw.check, isDeleting ? null : hideEscapes(text, raw.text))
      .then((token) => {
        addUndoableToast(
          t(isDeleting ? 'lines.deleted' : 'lines.changed', { lines }),
          token ? () => undo(token) : null,
        );
        onChanged(file);
        onClose();
      })
      .catch(fail)
      .finally(() => setSaving(false));
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && isChanged && !saving) submit();
  };

  // Addresses can only be edited while they are visible, which has to be the choice of the user.
  const isCovered = redact && isEditing && redactConsoleLine(original) !== original;
  const canChange = raw !== null && !isCovered && !(isEditing && raw.hidden);
  const note = isCovered
    ? 'lines.covered'
    : isEditing && raw?.hidden
      ? 'lines.hiddenAddress'
      : isEditing
        ? 'lines.editNote'
        : 'lines.undoNote';

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size={isEditing ? 'xl' : 'lg'}
      title={t(isEditing ? 'lines.editTitle' : 'lines.deleteTitle', { lines, name })}
      closeOnClickOutside={!isChanged}
      closeOnEscape={!isChanged}
    >
      {!raw ? (
        <Spinner.Centered />
      ) : isEditing && canChange ? (
        <TextArea
          autosize
          autoFocus
          minRows={3}
          maxRows={18}
          spellCheck={false}
          aria-label={t('lines.text', {})}
          classNames={{ input: 'lectern-editor' }}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
      ) : (
        <pre className='lectern-preview' tabIndex={0}>
          {redact ? redactConsoleLine(original) : original}
        </pre>
      )}
      <p className='lectern-note'>{t(note, {})}</p>
      <ModalFooter>
        <Button variant='default' onClick={onClose}>
          {t('delete.cancel', {})}
        </Button>
        {isCovered ? (
          <Button onClick={() => setRedact(false)}>{t('lines.uncover', {})}</Button>
        ) : (
          canChange && (
            <Button
              color={isDeleting ? 'red' : undefined}
              loading={saving}
              disabled={isEditing && !isChanged}
              ref={confirm}
              onClick={submit}
            >
              {t(isDeleting ? 'delete.button' : 'lines.save', {})}
            </Button>
          )
        )}
      </ModalFooter>
    </Modal>
  );
}
