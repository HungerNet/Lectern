import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  faArrowRight,
  faChevronDown,
  faChevronRight,
  faCopy,
  faLayerGroup,
  faLink,
  faListCheck,
  faMagnifyingGlass,
  faPen,
  faSquareCheck,
  faTrash,
  faUser,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { type ContextMenuItem, useContextMenu } from '@/elements/overlays/ContextMenu.tsx';
import { handleRawCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import type { Entry } from './lib/types.ts';
import type { RowActions } from './LogRow.tsx';
import { toText } from './lib/entry.ts';
import { countLines, isBlock, isTooMuch } from './lib/lines.ts';
import translations from './translations.ts';
import { menuPosition } from './useLogMenu.ts';

/** Text that is longer than this is not worth searching for as a whole. */
const MAX_SEARCHED_TEXT = 100;
const MAX_MENU_TEXT = 24;
/** Stands in for an address that this user may not see. */
const HIDDEN_ADDRESS = '[IP hidden]';

export type Change = 'edit' | 'delete';

/** Whether lines can be changed, and otherwise why not. */
export function useLineChanges(inUse: boolean) {
  const { t } = translations.useTranslations();
  const canEdit = useServerCan('logs.edit');
  const canSeeAddresses = useServerCan('logs.read-ips');

  return {
    canEdit,
    /** What to tell about lines that cannot be changed like this. */
    reasonAgainst: (change: Change, entries: Entry[]): string | undefined => {
      if (inUse) return t('lines.inUse', {});
      if (isTooMuch(entries)) return t('lines.tooMany', {});
      if (change === 'delete') return undefined;
      if (!isBlock(entries)) return t('lines.apart', {});

      const isHidden = !canSeeAddresses && entries.some((entry) => toText(entry).includes(HIDDEN_ADDRESS));
      return isHidden ? t('lines.hiddenAddress', {}) : undefined;
    },
  };
}

interface Options extends RowActions {
  entry: Entry;
  expanded: boolean;
  filtered: boolean;
  /** Hides addresses, if the user chose so. */
  visible: (text: string) => string;
  onToggle: (line: number) => void;
}

/** Opens the menu of a line, or of all selected lines if it is one of them. */
export function useLineMenu({ entry, expanded, filtered, visible, onToggle, ...actions }: Options) {
  const { t, tItem } = translations.useTranslations();
  const { addToast } = useToast();
  const { showMenu } = useContextMenu();
  const { canEdit, reasonAgainst } = useLineChanges(actions.inUse);
  const { player, source } = entry;
  const hasTrace = !!entry.trace?.length;
  const copy = (text: string) => handleRawCopyToClipboard(text, addToast);

  const changeItem = (change: Change, label: string, entries: Entry[]): ContextMenuItem => {
    const reason = canEdit ? reasonAgainst(change, entries) : undefined;

    return {
      type: 'action',
      icon: change === 'edit' ? faPen : faTrash,
      label,
      color: change === 'delete' ? 'red' : undefined,
      canAccess: canEdit,
      disabled: reason !== undefined,
      tooltip: reason,
      onClick: () => actions.onChange(change, entries),
    };
  };

  const itemsOfMany = (entries: Entry[], isPicked: boolean): ContextMenuItem[] => {
    const lines = tItem('line', countLines(entries));

    return [
      {
        type: 'action',
        icon: faCopy,
        label: t('lines.copy', { lines }),
        onClick: () => copy(visible(entries.map(toText).join('\n'))),
      },
      {
        type: 'action',
        icon: faXmark,
        label: t('selection.clear', {}),
        hidden: !isPicked,
        onClick: () => actions.selection?.clear(),
      },
      { type: 'divider', hidden: !canEdit },
      changeItem('edit', t('lines.edit', { lines }), entries),
      changeItem('delete', t('lines.delete', { lines }), entries),
    ];
  };

  const items = (): ContextMenuItem[] => [
    {
      type: 'action',
      icon: faArrowRight,
      label: t('viewer.showInLog', {}),
      hidden: !filtered,
      onClick: () => actions.onLine(entry.line),
    },
    {
      type: 'action',
      icon: faCopy,
      label: t('menu.copyLine', {}),
      onClick: () => copy(visible(toText({ ...entry, trace: undefined }))),
    },
    {
      type: 'action',
      icon: faLayerGroup,
      label: t('menu.copyTrace', {}),
      hidden: !hasTrace,
      onClick: () => copy(visible(toText(entry))),
    },
    {
      type: 'action',
      icon: faLink,
      label: t('menu.copyLineLink', {}),
      onClick: () => copy(actions.linkOf(entry.line)),
    },
    { type: 'divider', hidden: !player && !source && !hasTrace },
    {
      type: 'action',
      icon: faUser,
      label: t('menu.player', { name: player ?? '' }),
      hidden: !player,
      onClick: () => player && actions.onPlayer(player),
    },
    {
      type: 'action',
      icon: faMagnifyingGlass,
      label: t('menu.source', { name: visible(source ?? '') }),
      hidden: !source,
      onClick: () => source && actions.onSource(source),
    },
    {
      type: 'action',
      icon: expanded ? faChevronDown : faChevronRight,
      label: t(expanded ? 'menu.hideTrace' : 'menu.showTrace', {}),
      hidden: !hasTrace,
      onClick: () => onToggle(entry.line),
    },
    { type: 'divider', hidden: !actions.selection },
    {
      type: 'action',
      icon: actions.selection?.has(entry.line) ? faXmark : faSquareCheck,
      label: t(actions.selection?.has(entry.line) ? 'selection.clear' : 'lines.select', {}),
      hidden: !actions.selection,
      onClick: () => actions.selection?.toggle(entry.line),
    },
    {
      type: 'action',
      icon: faListCheck,
      label: t('lines.selectMatches', {}),
      hidden: !actions.selection || !filtered,
      onClick: () => actions.selection?.selectAll(),
    },
    { type: 'divider', hidden: !canEdit },
    changeItem('edit', t(hasTrace ? 'lines.editTrace' : 'lines.editOne', {}), [entry]),
    changeItem('delete', t(hasTrace ? 'lines.deleteTrace' : 'lines.deleteOne', {}), [entry]),
  ];

  return (event: ReactMouseEvent<HTMLElement>, marked: Entry[] = []) => {
    if (event.type === 'contextmenu') {
      // Holding a finger on a line selects text, and holding shift opens the menu of the browser.
      if (event.shiftKey || (event.nativeEvent as PointerEvent).pointerType === 'touch') return;
      event.preventDefault();
    }

    const row = event.currentTarget.closest('.lectern-row') ?? event.currentTarget;
    const selection = window.getSelection();
    const isMarked = selection?.rangeCount && selection.getRangeAt(0).intersectsNode(row);
    const text = isMarked ? selection.toString().trim() : '';
    const canSearch = text !== '' && text.length <= MAX_SEARCHED_TEXT && !text.includes('\n');
    const isPicked = !!actions.selection && actions.selection.entries.length > 1 && actions.selection.has(entry.line);
    const many = isPicked ? actions.selection!.entries : marked;

    showMenu(...menuPosition(event), [
      {
        type: 'action',
        icon: faCopy,
        label: t('menu.copySelected', {}),
        hidden: !text,
        onClick: () => copy(text),
      },
      {
        type: 'action',
        icon: faMagnifyingGlass,
        label: t('menu.searchSelected', {
          text: text.length > MAX_MENU_TEXT ? `${text.slice(0, MAX_MENU_TEXT)}…` : text,
        }),
        hidden: !canSearch,
        onClick: () => actions.onSearch(text),
      },
      { type: 'divider', hidden: !text },
      ...(many.length > 1 ? itemsOfMany(many, isPicked) : items()),
    ]);
  };
}
