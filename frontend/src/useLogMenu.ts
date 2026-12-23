import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  faArrowUpRightFromSquare,
  faBookOpen,
  faDownload,
  faLink,
  faListCheck,
  faListUl,
  faMagnifyingGlass,
  faSquareCheck,
  faTrash,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { type ContextMenuItem, useContextMenu } from '@/elements/overlays/ContextMenu.tsx';
import { handleRawCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import type { LogFile } from './lib/types.ts';
import type { Selection } from './useSelection.ts';
import { isWrittenTo } from './lib/groups.ts';
import translations from './translations.ts';

interface Options {
  files: LogFile[];
  /** The log that is open. */
  current: LogFile | null;
  selection: Selection;
  running: boolean;
  /** A complete link to a log. */
  linkOf: (file: LogFile) => string;
  onOpen: (file: LogFile) => void;
  onSearch: (files: LogFile[]) => void;
  onDownload: (files: LogFile[]) => void;
  onDelete: (files: LogFile[]) => void;
  /** Lets the user tap lines to select them, or `null` while no lines are shown. */
  onSelectLines: (() => void) | null;
}

/** Where a menu belongs: at the pointer, or below the button that a key was pressed on. */
export function menuPosition(event: ReactMouseEvent): [number, number] {
  if (event.clientX || event.clientY) return [event.clientX, event.clientY];
  const { left, bottom } = (event.target as Element).getBoundingClientRect();

  return [left, bottom];
}

/** Opens the menu of a log, or of all selected logs if it is one of them. */
export function useLogMenu({
  files,
  current,
  selection,
  running,
  linkOf,
  onOpen,
  onSearch,
  onDownload,
  onDelete,
  onSelectLines,
}: Options) {
  const { t, tItem } = translations.useTranslations();
  const { addToast } = useToast();
  const { showMenu } = useContextMenu();
  const canDownload = useServerCan('logs.download');
  const canDelete = useServerCan('logs.delete');

  const deleteItem = (label: string, files: LogFile[]): ContextMenuItem => {
    const inUse = running && files.every((file) => isWrittenTo(file));

    return {
      type: 'action',
      icon: faTrash,
      label,
      color: 'red',
      canAccess: canDelete,
      disabled: inUse,
      tooltip: inUse ? t('menu.inUse', {}) : undefined,
      onClick: () => onDelete(files),
    };
  };

  const itemsOf = (file: LogFile): ContextMenuItem[] => {
    const isSelected = selection.has(file.path);
    // Menus of crash reports stay among crash reports, as the list does.
    const alike = files.filter(
      (other) => (other.kind === 'crash') === (file.kind === 'crash') && other.kind !== 'debug',
    );
    const older = file.kind === 'debug' ? [] : alike.slice(alike.indexOf(file));

    return [
      {
        type: 'action',
        icon: faBookOpen,
        label: t('menu.open', {}),
        onClick: () => onOpen(file),
        hidden: file === current,
      },
      {
        type: 'action',
        icon: faArrowUpRightFromSquare,
        label: t('menu.newTab', {}),
        onClick: () => void window.open(linkOf(file), '_blank', 'noopener'),
      },
      {
        type: 'action',
        icon: faLink,
        label: t('menu.copyLink', {}),
        onClick: () => handleRawCopyToClipboard(linkOf(file), addToast),
      },
      { type: 'divider' },
      {
        type: 'action',
        icon: faSquareCheck,
        label: t(isSelected ? 'menu.deselect' : 'menu.select', {}),
        onClick: () => selection.toggle(file.path),
      },
      {
        type: 'action',
        icon: faListUl,
        label: t('lines.selectSome', {}),
        hidden: !onSelectLines || file !== current,
        onClick: () => onSelectLines?.(),
      },
      {
        type: 'action',
        icon: faListCheck,
        label: t('menu.selectOlder', {}),
        hidden: older.length < 2,
        onClick: () => selection.set(older.map((file) => file.path)),
      },
      { type: 'divider', hidden: !canDownload && !canDelete },
      {
        type: 'action',
        icon: faDownload,
        label: t('viewer.download', {}),
        canAccess: canDownload,
        onClick: () => onDownload([file]),
      },
      deleteItem(t('delete.button', {}), [file]),
    ];
  };

  const selectionItems = (selected: LogFile[]): ContextMenuItem[] => {
    const logs = tItem('log', selected.length);

    return [
      {
        type: 'action',
        icon: faMagnifyingGlass,
        label: t('menu.searchIn', { logs }),
        onClick: () => onSearch(selected),
      },
      {
        type: 'action',
        icon: faDownload,
        label: t('menu.download', { logs }),
        canAccess: canDownload,
        onClick: () => onDownload(selected),
      },
      { type: 'action', icon: faXmark, label: t('selection.clear', {}), onClick: selection.clear },
      { type: 'divider', hidden: !canDelete },
      deleteItem(t('menu.delete', { logs }), selected),
    ];
  };

  return (event: ReactMouseEvent, file: LogFile) => {
    // Holding shift still opens the menu of the browser, like Firefox does everywhere.
    if (event.type === 'contextmenu' && event.shiftKey) return;
    event.preventDefault();

    const isMany = selection.files.length > 1 && selection.has(file.path);
    showMenu(...menuPosition(event), isMany ? selectionItems(selection.files) : itemsOf(file));
  };
}
