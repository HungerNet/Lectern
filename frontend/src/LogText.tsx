import { type CSSProperties, memo } from 'react';
import { highlight, markPlayer, parseColors, type Segment, type TextStyle } from './lib/text.ts';

function toCss(style: TextStyle | undefined): CSSProperties | undefined {
  if (!style) return undefined;

  return {
    color: style.color,
    fontWeight: style.bold ? 700 : undefined,
    fontStyle: style.italic ? 'italic' : undefined,
    textDecoration:
      [style.underline && 'underline', style.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
  };
}

interface Props {
  text: string;
  /** The same text with its color codes. */
  styled?: string;
  pattern?: RegExp | null;
  player?: string;
  playerLabel?: string;
  onPlayer?: (player: string) => void;
}

function LogText({ text, styled, pattern, player, playerLabel, onPlayer }: Props) {
  const plain: Segment[] = styled ? parseColors(styled) : [{ text }];

  return highlight(markPlayer(plain, player), pattern).map((segment, index) => {
    const content = segment.highlighted ? (
      <mark key={index} className='lectern-mark' style={toCss({ ...segment.style, color: undefined })}>
        {segment.text}
      </mark>
    ) : segment.style ? (
      <span key={index} style={toCss(segment.style)}>
        {segment.text}
      </span>
    ) : (
      segment.text
    );

    return segment.player && player && onPlayer ? (
      <button key={index} type='button' className='lectern-link' title={playerLabel} onClick={() => onPlayer(player)}>
        {content}
      </button>
    ) : (
      content
    );
  });
}

export default memo(LogText);
