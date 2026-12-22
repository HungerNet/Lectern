import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  faArrowRight,
  faChevronDown,
  faChevronRight,
  faCopy,
  faLayerGroup,
  faLink,
  faMagnifyingGlass,
  faUser,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import classNames from 'classnames';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import { type ContextMenuItem, useContextMenu } from '@/elements/overlays/ContextMenu.tsx';
import { handleRawCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { redactConsoleLine } from '@/lib/network/redact.ts';
import { useRedactAddresses } from '@/plugins/privacy/useRedactAddresses.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import type { Entry } from './lib/types.ts';
import { EVENT_ICONS } from './icons.ts';
import { CRASH_SECTION } from './lib/crash.ts';
import { toText } from './lib/entry.ts';
import { findInTrace } from './lib/filter.ts';
import LogText from './LogText.tsx';
import translations from './translations.ts';
import { menuPosition } from './useLogMenu.ts';

const STACK_FRAME = /^\s+(?:at |\.\.\. \d+ more)/;

/** Text that is longer than this is not worth searching for as a whole. */
const MAX_SEARCHED_TEXT = 100;
const MAX_MENU_TEXT = 24;

/** What a click in a row does, the same in a log and in search results. */
export interface RowActions {
  /** Links to a line, or shows it in its log when only a selection of lines is visible. */
  onLine: (line: number) => void;
  onPlayer: (player: string) => void;
  /** Searches for the plugin or logger that wrote a line. */
  onSource: (source: string) => void;
  onSearch: (text: string) => void;
  /** A complete link to a line. */
  linkOf: (line: number) => string;
}

interface Props extends RowActions {
  entry: Entry;
  pattern?: RegExp | null;
  wrap: boolean;
  expanded: boolean;
  selected?: boolean;
  /** Whether the lines around this one are not visible. */
  filtered: boolean;
  onToggle: (line: number) => void;
}

export default function LogRow({
  entry,
  pattern,
  wrap,
  expanded,
  selected = false,
  filtered,
  onLine,
  onPlayer,
  onSource,
  onSearch,
  linkOf,
  onToggle,
}: Props) {
  const { t, tItem } = translations.useTranslations();
  const { addToast } = useToast();
  const { showMenu } = useContextMenu();
  // Hides addresses because the user chose so, not because of missing permissions.
  const [redact] = useRedactAddresses();
  const visible = (text: string) => (redact ? redactConsoleLine(text) : text);

  const message = visible(entry.message);
  // Color codes could split an address, so a redacted message loses its colors.
  const styled = message === entry.message ? entry.styled : undefined;
  const { source, player } = entry;
  const snippet = expanded ? undefined : findInTrace(entry, pattern);
  const copy = (text: string) => handleRawCopyToClipboard(text, addToast);

  const onContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    // Holding a finger on a line selects text, and holding shift opens the menu of the browser.
    if (event.shiftKey || (event.nativeEvent as PointerEvent).pointerType === 'touch') return;
    event.preventDefault();

    const selection = window.getSelection();
    const isSelected = selection?.rangeCount && selection.getRangeAt(0).intersectsNode(event.currentTarget);
    const text = isSelected ? selection.toString().trim() : '';
    const canSearch = text !== '' && text.length <= MAX_SEARCHED_TEXT && !text.includes('\n');
    const items: ContextMenuItem[] = [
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
        onClick: () => onSearch(text),
      },
      { type: 'divider', hidden: !text },
      {
        type: 'action',
        icon: faArrowRight,
        label: t('viewer.showInLog', {}),
        hidden: !filtered,
        onClick: () => onLine(entry.line),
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
        hidden: !entry.trace?.length,
        onClick: () => copy(visible(toText(entry))),
      },
      {
        type: 'action',
        icon: faLink,
        label: t('menu.copyLineLink', {}),
        onClick: () => copy(linkOf(entry.line)),
      },
      { type: 'divider', hidden: !player && !source && !entry.trace?.length },
      {
        type: 'action',
        icon: faUser,
        label: t('menu.player', { name: player ?? '' }),
        hidden: !player,
        onClick: () => player && onPlayer(player),
      },
      {
        type: 'action',
        icon: faMagnifyingGlass,
        label: t('menu.source', { name: visible(source ?? '') }),
        hidden: !source,
        onClick: () => source && onSource(source),
      },
      {
        type: 'action',
        icon: expanded ? faChevronDown : faChevronRight,
        label: t(expanded ? 'menu.hideTrace' : 'menu.showTrace', {}),
        hidden: !entry.trace?.length,
        onClick: () => onToggle(entry.line),
      },
    ];
    showMenu(...menuPosition(event), items);
  };

  return (
    <div
      className={classNames(
        'lectern-row',
        entry.level && `lectern-row-${entry.level}`,
        entry.event && `lectern-row-${entry.event}`,
        !entry.level && CRASH_SECTION.test(entry.message) && 'lectern-row-section',
        wrap && 'lectern-row-wrap',
        filtered && 'lectern-row-filtered',
        selected && 'lectern-row-selected',
      )}
      onContextMenu={onContextMenu}
    >
      <button
        type='button'
        className='lectern-line'
        title={t(filtered ? 'viewer.showLine' : 'viewer.selectLine', { line: entry.line })}
        onClick={() => onLine(entry.line)}
      >
        {entry.line}
      </button>
      {entry.time && (
        <span className='lectern-time' title={entry.thread}>
          {entry.time}
        </span>
      )}
      <div className='lectern-body'>
        {entry.event && (
          <FontAwesomeIcon
            icon={EVENT_ICONS[entry.event]}
            className='lectern-event'
            title={t(`event.${entry.event}`, {})}
          />
        )}
        {source && (
          <button
            type='button'
            className='lectern-link lectern-source'
            title={t('viewer.searchSource', { name: source })}
            onClick={() => onSource(source)}
          >
            <LogText text={visible(source)} pattern={pattern} />
          </button>
        )}
        <span className={classNames('lectern-message', STACK_FRAME.test(entry.message) && 'lectern-frame')}>
          <LogText
            text={message}
            styled={styled}
            pattern={pattern}
            player={player}
            playerLabel={player && t('viewer.filterPlayer', { name: player })}
            onPlayer={onPlayer}
          />
        </span>
        {!!entry.trace?.length && (
          <button
            type='button'
            className='lectern-toggle'
            aria-expanded={expanded}
            onClick={() => onToggle(entry.line)}
          >
            <FontAwesomeIcon icon={expanded ? faChevronDown : faChevronRight} size='xs' />{' '}
            {expanded ? t('viewer.hide', {}) : tItem('more', entry.trace.length)}
          </button>
        )}
        {snippet && (
          <div className='lectern-trace lectern-snippet'>
            <LogText text={visible(snippet.trim())} pattern={pattern} />
          </div>
        )}
        {expanded && entry.trace && (
          <div className='lectern-trace'>
            {entry.trace.map((line, index) => (
              <div key={index} className={STACK_FRAME.test(line) ? 'lectern-frame' : undefined}>
                <LogText text={visible(line) || ' '} pattern={pattern} />
              </div>
            ))}
          </div>
        )}
      </div>
      <div className='lectern-actions'>
        {filtered && (
          <Button size='compact-xs' variant='default' onClick={() => onLine(entry.line)}>
            {t('viewer.showInLog', {})}
          </Button>
        )}
        <ActionIcon
          variant='default'
          size='sm'
          aria-label={t('viewer.copy', {})}
          title={t('viewer.copy', {})}
          onClick={() => copy(visible(toText(entry)))}
        >
          <FontAwesomeIcon icon={faCopy} size='xs' />
        </ActionIcon>
      </div>
    </div>
  );
}
