import { type MouseEvent as ReactMouseEvent, type RefObject, useEffect, useRef } from 'react';

const EDGE = 32;
const MAX_STEP = 14;

/** Scrolls a list while something is dragged to its upper or lower edge. */
export function useEdgeScroll(list: RefObject<HTMLElement | null>) {
  const end = useRef(() => {});
  useEffect(() => () => end.current(), []);

  return {
    start: (event: MouseEvent | ReactMouseEvent) => {
      let y = event.clientY;
      let frame = 0;
      const onMove = (event: MouseEvent) => {
        y = event.clientY;
      };
      const step = () => {
        const element = list.current;
        if (element) {
          const { top, bottom } = element.getBoundingClientRect();
          const distance = Math.min(0, y - top - EDGE) + Math.max(0, y - bottom + EDGE);
          element.scrollTop += Math.max(-MAX_STEP, Math.min(MAX_STEP, distance / 3));
        }
        frame = requestAnimationFrame(step);
      };

      end.current();
      end.current = () => {
        window.removeEventListener('mousemove', onMove);
        cancelAnimationFrame(frame);
      };
      window.addEventListener('mousemove', onMove);
      frame = requestAnimationFrame(step);
    },
    end: () => end.current(),
  };
}
