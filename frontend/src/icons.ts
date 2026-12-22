import {
  faArrowRightFromBracket,
  faArrowRightToBracket,
  faComment,
  faPowerOff,
  faSkull,
  faTerminal,
  faTrophy,
} from '@fortawesome/free-solid-svg-icons';
import type { EventKind } from './lib/types.ts';

export const EVENT_ICONS: Record<EventKind, typeof faComment> = {
  chat: faComment,
  command: faTerminal,
  join: faArrowRightToBracket,
  leave: faArrowRightFromBracket,
  death: faSkull,
  advancement: faTrophy,
  lifecycle: faPowerOff,
};
