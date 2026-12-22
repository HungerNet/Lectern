import type { MouseEvent as ReactMouseEvent, RefObject } from 'react';
import { faArrowDown } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useVirtualizer } from '@tanstack/react-virtual';
import classNames from 'classnames';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Button from '@/elements/buttons/Button.tsx';
import { matchesShortcut } from '@/plugins/quick-actions/useKeyboardShortcuts.ts';
import type { Entry } from './lib/types.ts';
import type { LineSelection } from './useLineSelection.ts';
import LogRow, { type RowActions } from './LogRow.tsx';
import translations from './translations.ts';
import { useEdgeScroll } from './useEdgeScroll.ts';

const AT_END_DISTANCE = 40;

/** Whether a part of the marked text is in this element, not only the start or the end of it. */
function isMarked(range: Range, element: Element): boolean {
  if (!range.intersectsNode(element)) return false;
  const part = document.createRange();
  part.selectNodeContents(element);
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
    part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);

  return part.toString().trim() !== '';
}

interface Props extends RowActions {
  selection: LineSelection;
  entries: Entry[];
  pattern?: RegExp | null;
  wrap: boolean;
  /** Whether the entries are a selection, so a click on a line shows it in the full log. */
  filtered: boolean;
  /** Keeps the newest entry in view until the user scrolls up. */
  follow: boolean;
  startAtEnd: boolean;
  target: number | null;
  /** The first visible line when the user left this view, to return to it. */
  place: number | null;
  /** Kept up to date with the first visible line, or `null` at the start or the end. */
  currentPlace: RefObject<number | null>;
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
  place,
  currentPlace,
  selection,
  ...actions
}: Props) {
  'use no memo';

  const { t, tItem } = translations.useTranslations();
  const viewport = useRef<HTMLDivElement>(null);
  const atEnd = useRef(startAtEnd && target === null && place === null);
  const lastTop = useRef(0);
  const clicked = useRef<number | null>(null);
  const isHeld = useRef(false);
  const dragged = useRef(false);
  const edgeScroll = useEdgeScroll(viewport);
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

  /** Keeps new lines from scrolling the log while its menu is open, which would close the menu. */
  const hold = () => {
    if (isHeld.current) return;
    isHeld.current = true;

    const release = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key.startsWith('Arrow')) return;
      isHeld.current = false;
      window.removeEventListener('click', release, true);
      window.removeEventListener('keydown', release, true);
      if (atEnd.current) scrollToEnd();
    };
    window.addEventListener('click', release, true);
    window.addEventListener('keydown', release, true);
  };

  const isNearEnd = ({ scrollHeight, scrollTop, clientHeight }: HTMLElement) =>
    scrollHeight - scrollTop - clientHeight < AT_END_DISTANCE;

  const onScroll = () => {
    const element = viewport.current;
    if (!element) return;

    // New rows move the end away as well, but only the user scrolls up.
    const next = isNearEnd(element) || (atEnd.current && element.scrollTop >= lastTop.current);
    lastTop.current = element.scrollTop;
    atEnd.current = next;
    if (next !== isAtEnd) setIsAtEnd(next);

    const first = virtualizer.getVirtualItemForOffset(element.scrollTop);
    currentPlace.current = next || !first || first.index === 0 ? null : (entries[first.index]?.line ?? null);
  };

  const scrollToLine = (line: number, align: 'start' | 'center') =>
    virtualizer.scrollToIndex(
      Math.max(
        0,
        // The line may belong to a stack trace, which starts at an earlier line.
        entries.findLastIndex((entry) => entry.line <= line),
      ),
      { align },
    );

  useLayoutEffect(() => {
    currentPlace.current = place;
    if (place !== null) scrollToLine(place, 'start');
  }, []);

  useLayoutEffect(() => {
    if (target === null || place !== null || entries.length === 0) return;

    atEnd.current = false;
    setIsAtEnd(false);
    // A line that was just clicked is in view already, and should not jump away from the pointer.
    if (clicked.current === target) return;

    scrollToLine(target, 'center');
  }, [target, filtered]);

  useLayoutEffect(() => {
    // A log that is complete opens at its start, even if all of it seemed to fit at first.
    if (follow && target === null && viewport.current && isNearEnd(viewport.current)) atEnd.current = true;
    if (atEnd.current && !isHeld.current) scrollToEnd();
    else if (viewport.current && !isHeld.current) setIsAtEnd(isNearEnd(viewport.current));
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

  const toggle = (line: number) => {
    // Opening the last entry should not push its first line out of view.
    atEnd.current = false;
    setToggled((toggled) => {
      const next = new Set(toggled);
      if (!next.delete(line)) next.add(line);
      return next;
    });
  };

  const lineAt = (target: EventTarget) =>
    Number((target as Element).closest<HTMLElement>('[data-line]')?.dataset.line ?? 0);

  /** Selects lines by dragging over them from a line number, or with the keys that select files. */
  const onMouseDown = (event: ReactMouseEvent) => {
    dragged.current = false;
    if (event.button !== 0 || !(event.target as Element).closest('.lectern-line')) return;
    const start = lineAt(event.target);
    const hasKey = event.shiftKey || event.ctrlKey || event.metaKey;

    // Keeps the browser from marking text, but not the shortcuts from reaching the log.
    event.preventDefault();
    viewport.current?.focus({ preventScroll: true });

    const onOver = ({ target }: MouseEvent) => {
      const line = lineAt(target as Element);
      if (!line || (line === start && !dragged.current)) return;
      if (!dragged.current) {
        dragged.current = true;
        if (hasKey) selection.toggle(start);
        else selection.startAt(start);
        edgeScroll.start(event);
      }
      selection.extendTo(line);
    };
    const onUp = () => {
      edgeScroll.end();
      viewport.current?.removeEventListener('mouseover', onOver);
      window.removeEventListener('mouseup', onUp);
    };
    viewport.current?.addEventListener('mouseover', onOver);
    window.addEventListener('mouseup', onUp);
  };

  const onClickCapture = (event: ReactMouseEvent) => {
    const line = lineAt(event.target);
    const isNumber = (event.target as Element).closest('.lectern-line') !== null;
    if (!line || !(isNumber || selection.picking)) return;
    const isToggling = event.ctrlKey || event.metaKey || selection.picking;
    if (!dragged.current && !event.shiftKey && !isToggling) return selection.startAt(line);

    event.preventDefault();
    event.stopPropagation();
    // A drag that ends where it began is a click as well.
    if (dragged.current) return;
    if (event.shiftKey) selection.extendTo(line);
    else selection.toggle(line);
  };

  const markedEntries = () => {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return [];
    const range = selection.getRangeAt(0);
    const rows = [...(viewport.current?.querySelectorAll<HTMLElement>('[data-line]') ?? [])];
    // Marking a whole line ends in front of the next one, where only its number and time would count.
    const marked = rows.filter((row) => isMarked(range, row.querySelector('.lectern-body') ?? row));
    const lines = new Set(marked.map((row) => Number(row.dataset.line)));

    return entries.filter((entry) => lines.has(entry.line));
  };

  const items = virtualizer.getVirtualItems();
  const lineDigits = String(lastLine).length;

  return (
    <div className='lectern-viewer'>
      <div
        ref={viewport}
        className={classNames('lectern-scroll', selection.picking && 'lectern-picking')}
        onScroll={onScroll}
        onMouseDown={onMouseDown}
        onClickCapture={onClickCapture}
        onKeyDown={(event) => {
          if (!matchesShortcut(event.nativeEvent, 'files.selectAll')) return;
          event.preventDefault();
          event.nativeEvent.stopImmediatePropagation();
          selection.selectAll();
        }}
        onContextMenu={(event) => event.defaultPrevented && hold()}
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

              return (
                <div key={item.key} data-index={item.index} ref={virtualizer.measureElement}>
                  <LogRow
                    {...actions}
                    selection={selection}
                    markedEntries={markedEntries}
                    entry={entry}
                    pattern={pattern}
                    wrap={wrap}
                    filtered={filtered}
                    expanded={toggled.has(entry.line)}
                    selected={
                      // Would look like one more selected line.
                      selection.entries.length === 0 &&
                      target !== null &&
                      entry.line <= target &&
                      (entries[item.index + 1]?.line ?? Infinity) > target &&
                      target <= entry.line + (entry.trace?.length ?? 0)
                    }
                    onLine={(line) => {
                      clicked.current = line;
                      actions.onLine(line);
                    }}
                    onToggle={toggle}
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
