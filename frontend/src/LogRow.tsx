import type { ReactNode } from 'react';
import {
  faArrowRightFromBracket,
  faArrowRightToBracket,
  faChevronDown,
  faChevronRight,
  faComment,
  faPowerOff,
  faSkull,
  faTerminal,
  faTrophy,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import classNames from 'classnames';
import { redactConsoleLine } from '@/lib/network/redact.ts';
import type { Entry, EventKind } from './lib/types.ts';
import { CRASH_SECTION } from './lib/crash.ts';
import LogText from './LogText.tsx';
import translations from './translations.ts';

const STACK_FRAME = /^\s+(?:at |\.\.\. \d+ more)/;

const EVENT_ICONS: Record<EventKind, typeof faComment> = {
  chat: faComment,
  command: faTerminal,
  join: faArrowRightToBracket,
  leave: faArrowRightFromBracket,
  death: faSkull,
  advancement: faTrophy,
  lifecycle: faPowerOff,
};

interface Props {
  entry: Entry;
  pattern?: RegExp | null;
  wrap: boolean;
  expanded: boolean;
  selected?: boolean;
  /** Hides addresses because the user chose so, not because of missing permissions. */
  redact: boolean;
  lineLabel: string;
  onLine: (line: number) => void;
  onToggle: (line: number) => void;
  actions?: ReactNode;
}

export default function LogRow({
  entry,
  pattern,
  wrap,
  expanded,
  selected = false,
  redact,
  lineLabel,
  onLine,
  onToggle,
  actions,
}: Props) {
  const { t, tItem } = translations.useTranslations();
  const visible = (text: string) => (redact ? redactConsoleLine(text) : text);
  const message = visible(entry.message);
  // Color codes could split an address, so a redacted message loses its colors.
  const styled = message === entry.message ? entry.styled : undefined;

  return (
    <div
      className={classNames(
        'lectern-row',
        entry.level && `lectern-row-${entry.level}`,
        entry.event && `lectern-row-${entry.event}`,
        !entry.level && CRASH_SECTION.test(entry.message) && 'lectern-row-section',
        wrap && 'lectern-row-wrap',
        selected && 'lectern-row-selected',
      )}
    >
      <button type='button' className='lectern-line' title={lineLabel} onClick={() => onLine(entry.line)}>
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
        {entry.source && (
          <span className='lectern-source'>
            <LogText text={visible(entry.source)} pattern={pattern} />
          </span>
        )}
        <span className={classNames('lectern-message', STACK_FRAME.test(entry.message) && 'lectern-frame')}>
          <LogText text={message} styled={styled} pattern={pattern} />
        </span>
        {!!entry.trace?.length && (
          <>
            <button
              type='button'
              className='lectern-toggle'
              aria-expanded={expanded}
              onClick={() => onToggle(entry.line)}
            >
              <FontAwesomeIcon icon={expanded ? faChevronDown : faChevronRight} size='xs' />{' '}
              {expanded ? t('viewer.hide', {}) : tItem('more', entry.trace.length)}
            </button>
            {expanded && (
              <div className='lectern-trace'>
                {entry.trace.map((line, index) => (
                  <div key={index} className={STACK_FRAME.test(line) ? 'lectern-frame' : undefined}>
                    <LogText text={visible(line) || ' '} pattern={pattern} />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      {actions}
    </div>
  );
}
