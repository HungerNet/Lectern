import { type CSSProperties, memo } from 'react';
import { highlight, parseColors, type Segment, type TextStyle } from './lib/text.ts';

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
}

function LogText({ text, styled, pattern }: Props) {
  const plain: Segment[] = styled ? parseColors(styled) : [{ text }];

  return highlight(plain, pattern).map((segment, index) =>
    segment.highlighted ? (
      <mark key={index} className='lectern-mark' style={toCss({ ...segment.style, color: undefined })}>
        {segment.text}
      </mark>
    ) : segment.style ? (
      <span key={index} style={toCss(segment.style)}>
        {segment.text}
      </span>
    ) : (
      segment.text
    ),
  );
}

export default memo(LogText);
