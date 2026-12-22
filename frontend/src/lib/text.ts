export interface TextStyle {
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
}

export interface Segment {
  text: string;
  style?: TextStyle;
  highlighted?: boolean;
  /** Set for the name of the player the entry is about. */
  player?: boolean;
}

/** Named colors come from CSS, so that they stay readable on light and dark themes. */
const color = (name: string) => `var(--lectern-${name})`;

const MINECRAFT_COLORS: Record<string, string> = {
  '0': 'black',
  '1': 'dark-blue',
  '2': 'dark-green',
  '3': 'dark-aqua',
  '4': 'dark-red',
  '5': 'dark-purple',
  '6': 'gold',
  '7': 'gray',
  '8': 'dark-gray',
  '9': 'blue',
  a: 'green',
  b: 'aqua',
  c: 'red',
  d: 'light-purple',
  e: 'yellow',
  f: 'white',
};
const ANSI_COLORS = ['black', 'dark-red', 'dark-green', 'gold', 'dark-blue', 'dark-purple', 'dark-aqua', 'gray'];
const ANSI_BRIGHT_COLORS = ['dark-gray', 'red', 'green', 'yellow', 'blue', 'light-purple', 'aqua', 'white'];

// oxlint-disable-next-line no-control-regex
const CODE = /\x1b\[([0-9;?]*)([A-Za-z])|§x((?:§[0-9a-f]){6})|§([0-9a-fk-orx])/gi;

const hex = (value: number) => Math.min(255, Math.max(0, value)).toString(16).padStart(2, '0');
const rgb = (r: number, g: number, b: number) => `#${hex(r)}${hex(g)}${hex(b)}`;

function ansi256(index: number): string {
  if (index < 8) return color(ANSI_COLORS[index]);
  if (index < 16) return color(ANSI_BRIGHT_COLORS[index - 8]);
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10;
    return rgb(gray, gray, gray);
  }

  const cube = index - 16;
  const channel = (value: number) => (value === 0 ? 0 : 55 + value * 40);
  return rgb(channel(Math.floor(cube / 36)), channel(Math.floor(cube / 6) % 6), channel(cube % 6));
}

function applyAnsi(style: TextStyle, parameters: string): TextStyle {
  let next = { ...style };
  const codes = parameters.split(';').map(Number);

  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];

    if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 9) next.strike = true;
    else if (code === 22) next.bold = false;
    else if (code === 23) next.italic = false;
    else if (code === 24) next.underline = false;
    else if (code === 29) next.strike = false;
    else if (code === 39) next.color = undefined;
    else if (code >= 30 && code <= 37) next.color = color(ANSI_COLORS[code - 30]);
    else if (code >= 90 && code <= 97) next.color = color(ANSI_BRIGHT_COLORS[code - 90]);
    else if (code === 38 || code === 48) {
      const length = codes[i + 1] === 2 ? 4 : 2;
      if (code === 38 && length === 4) next.color = rgb(codes[i + 2] || 0, codes[i + 3] || 0, codes[i + 4] || 0);
      if (code === 38 && codes[i + 1] === 5) next.color = ansi256(codes[i + 2] || 0);
      i += length;
    }
  }

  return next;
}

function applyMinecraft(style: TextStyle, code: string): TextStyle {
  if (MINECRAFT_COLORS[code]) return { color: color(MINECRAFT_COLORS[code]) };
  if (code === 'l') return { ...style, bold: true };
  if (code === 'm') return { ...style, strike: true };
  if (code === 'n') return { ...style, underline: true };
  if (code === 'o') return { ...style, italic: true };
  return code === 'r' ? {} : style;
}

/** Splits text at its ANSI and `§` codes. */
export function parseColors(text: string): Segment[] {
  const segments: Segment[] = [];
  let style: TextStyle = {};
  let position = 0;

  const push = (end: number) => {
    if (end > position) segments.push({ text: text.slice(position, end), style });
  };

  for (const match of text.matchAll(CODE)) {
    push(match.index);
    position = match.index + match[0].length;

    const [, ansi, ansiType, minecraftHex, minecraft] = match;
    if (ansiType === 'm') style = applyAnsi(style, ansi);
    else if (minecraftHex) style = { color: `#${minecraftHex.replaceAll('§', '')}` };
    else if (minecraft) style = applyMinecraft(style, minecraft.toLowerCase());
  }
  push(text.length);

  return segments;
}

/** Sets the first mention of a player apart from the text around it. */
export function markPlayer(segments: Segment[], player: string | undefined): Segment[] {
  if (!player) return segments;
  const index = segments.findIndex((segment) => segment.text.includes(player));
  if (index === -1) return segments;

  const segment = segments[index];
  const start = segment.text.indexOf(player);
  const end = start + player.length;

  return [
    ...segments.slice(0, index),
    { ...segment, text: segment.text.slice(0, start) },
    { ...segment, text: player, player: true },
    { ...segment, text: segment.text.slice(end) },
    ...segments.slice(index + 1),
  ].filter(({ text }) => text !== '');
}

/** Marks what `pattern` matches, also where a match spans several colors. */
export function highlight(segments: Segment[], pattern: RegExp | null | undefined): Segment[] {
  if (!pattern) return segments;

  const text = segments.map((segment) => segment.text).join('');
  const ranges: [number, number][] = [];
  for (const match of text.matchAll(pattern)) {
    if (match[0]) ranges.push([match.index, match.index + match[0].length]);
  }
  if (ranges.length === 0) return segments;

  const result: Segment[] = [];
  let offset = 0;
  let range = 0;

  for (const segment of segments) {
    const end = offset + segment.text.length;
    let position = offset;

    while (position < end) {
      while (range < ranges.length && ranges[range][1] <= position) range++;
      const [start, stop] = ranges[range] ?? [Infinity, Infinity];
      const highlighted = start <= position;
      const next = Math.min(end, highlighted ? stop : start);

      result.push({ ...segment, text: segment.text.slice(position - offset, next - offset), highlighted });
      position = next;
    }
    offset = end;
  }

  return result;
}
