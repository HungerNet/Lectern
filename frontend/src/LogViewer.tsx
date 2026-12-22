import { faArrowDown, faCopy } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import { handleCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { useRedactAddresses } from '@/plugins/privacy/useRedactAddresses.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import type { Entry } from './lib/types.ts';
import { isOnlyInTrace } from './lib/filter.ts';
import LogRow from './LogRow.tsx';
import translations from './translations.ts';

const AT_END_DISTANCE = 40;

function toText(entry: Entry): string {
  const head = [entry.time && `[${entry.time}]`, entry.level && `[${entry.level.toUpperCase()}]`]
    .filter(Boolean)
    .join(' ');
  const source = entry.source ? `[${entry.source}] ` : '';

  return [`${head && `${head} `}${source}${entry.message}`, ...(entry.trace ?? [])].join('\n');
}

interface Props {
  entries: Entry[];
  pattern?: RegExp | null;
  wrap: boolean;
  /** Whether the entries are a selection, so a click on a line shows it in the full log. */
  filtered: boolean;
  /** Keeps the newest entry in view until the user scrolls up. */
  follow: boolean;
  startAtEnd: boolean;
  target: number | null;
  onSelectLine: (line: number) => void;
}

/** Remounted for each log, so scroll position and expanded entries start fresh. */
export default function LogViewer({
  entries,
  pattern,
  wrap,
  filtered,
  follow,
  startAtEnd,
  target,
  onSelectLine,
}: Props) {
  'use no memo';

  const { t, tItem } = translations.useTranslations();
  const { addToast } = useToast();
  const [redact] = useRedactAddresses();
  const viewport = useRef<HTMLDivElement>(null);
  const atEnd = useRef(startAtEnd && target === null);
  const lastTop = useRef(0);
  const clicked = useRef<number | null>(null);
  const [isAtEnd, setIsAtEnd] = useState(atEnd.current);
  const [seenLine, setSeenLine] = useState(entries.at(-1)?.line ?? 0);
  const [toggled, setToggled] = useState<ReadonlySet<number>>(new Set());

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => 22,
    getItemKey: (index) => entries[index].line,
    overscan: 20,
  });

  const lastLine = entries.at(-1)?.line ?? 0;
  const unseen = isAtEnd ? 0 : entries.length - 1 - entries.findLastIndex((entry) => entry.line <= seenLine);

  const totalSize = virtualizer.getTotalSize();

  const scrollToEnd = () => {
    atEnd.current = true;
    setIsAtEnd(true);
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  };

  useLayoutEffect(() => {
    if (target === null || entries.length === 0) return;

    atEnd.current = false;
    setIsAtEnd(false);
    // A line that was just clicked is in view already, and should not jump away from the pointer.
    if (clicked.current === target) return;

    // The requested line may belong to a stack trace, which starts at an earlier line.
    const index = Math.max(
      0,
      entries.findLastIndex((entry) => entry.line <= target),
    );
    virtualizer.scrollToIndex(index, { align: 'center' });
  }, [target, filtered]);

  useLayoutEffect(() => {
    if (atEnd.current) scrollToEnd();
    // The size also changes when rows turn out to be taller than estimated.
  }, [totalSize]);

  // The space for the log changes with the filters above it and the size of the window.
  useEffect(() => {
    if (!viewport.current) return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) scrollToEnd();
    });
    observer.observe(viewport.current);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isAtEnd) setSeenLine(lastLine);
  }, [isAtEnd, lastLine]);

  const onScroll = () => {
    const element = viewport.current;
    if (!element) return;

    const isNear = element.scrollHeight - element.scrollTop - element.clientHeight < AT_END_DISTANCE;
    // New rows move the end away as well, but only the user scrolls up.
    const next = isNear || (atEnd.current && element.scrollTop >= lastTop.current);
    lastTop.current = element.scrollTop;
    atEnd.current = next;
    if (next !== isAtEnd) setIsAtEnd(next);
  };

  const toggle = (line: number) =>
    setToggled((toggled) => {
      const next = new Set(toggled);
      if (!next.delete(line)) next.add(line);
      return next;
    });

  const items = virtualizer.getVirtualItems();
  const lineDigits = String(lastLine).length;

  return (
    <div className='lectern-viewer'>
      <div
        ref={viewport}
        className='lectern-scroll'
        onScroll={onScroll}
        tabIndex={0}
        role='log'
        aria-live='off'
        aria-label={t('title', {})}
        style={{ '--lectern-line-width': `${lineDigits}ch` } as React.CSSProperties}
      >
        <div style={{ height: totalSize, position: 'relative' }}>
          <div className='lectern-rows' style={{ transform: `translateY(${items[0]?.start ?? 0}px)` }}>
            {items.map((item) => {
              const entry = entries[item.index];
              // Searching opens a stack trace when the match is inside it, and a click closes it.
              const expanded = isOnlyInTrace(entry, pattern) !== toggled.has(entry.line);

              return (
                <div key={item.key} data-index={item.index} ref={virtualizer.measureElement}>
                  <LogRow
                    entry={entry}
                    pattern={pattern}
                    wrap={wrap}
                    redact={redact}
                    expanded={expanded}
                    selected={
                      target !== null &&
                      entry.line <= target &&
                      (entries[item.index + 1]?.line ?? Infinity) > target &&
                      target <= entry.line + (entry.trace?.length ?? 0)
                    }
                    lineLabel={t(filtered ? 'viewer.showInLog' : 'viewer.selectLine', { line: entry.line })}
                    onLine={(line) => {
                      clicked.current = line;
                      onSelectLine(line);
                    }}
                    onToggle={toggle}
                    actions={
                      <ActionIcon
                        className='lectern-copy'
                        variant='default'
                        size='xs'
                        aria-label={t('viewer.copy', {})}
                        title={t('viewer.copy', {})}
                        onClick={handleCopyToClipboard(toText(entry), addToast)}
                      >
                        <FontAwesomeIcon icon={faCopy} size='xs' />
                      </ActionIcon>
                    }
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {!isAtEnd && (
        <Button
          className='lectern-jump'
          size='xs'
          radius='xl'
          variant={follow && unseen > 0 ? 'filled' : 'default'}
          leftSection={<FontAwesomeIcon icon={faArrowDown} />}
          onClick={scrollToEnd}
        >
          {follow && unseen > 0 ? tItem('new', unseen) : t('viewer.jumpToEnd', {})}
        </Button>
      )}
    </div>
  );
}
