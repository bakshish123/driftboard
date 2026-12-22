import type { Shape } from '@driftboard/core';

export const FONT = '"Alegreya Sans", sans-serif';
export const PADDING = 12;

export interface TextStyle {
  size: number;
  weight: number;
  line: number;
}

export const textStyle = (s: Pick<Shape, 'type'>): TextStyle =>
  s.type === 'text' ? { size: 26, weight: 500, line: 32 } : { size: 20, weight: 500, line: 25 };

let measurer: CanvasRenderingContext2D | null = null;

function measure(text: string, style: TextStyle): number {
  measurer ??= document.createElement('canvas').getContext('2d');
  if (!measurer) return text.length * style.size * 0.5;
  measurer.font = `${style.weight} ${style.size}px ${FONT}`;
  return measurer.measureText(text).width;
}

/** Breaks at spaces, and inside words only when a single word is wider than the line. */
export function wrap(text: string, width: number, widthOf: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (let word of paragraph.split(/(?<=\s)/)) {
      if (line && widthOf((line + word).trimEnd()) > width) {
        lines.push(line.trimEnd());
        line = '';
      }
      while (word.length > 1 && widthOf(word.trimEnd()) > width) {
        let n = word.length - 1;
        while (n > 1 && widthOf(word.slice(0, n)) > width) n--;
        lines.push(word.slice(0, n));
        word = word.slice(n);
      }
      line += word;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** Keyed by the shape object: Doc hands out a new one only when something changed. */
const cache = new WeakMap<Shape, string[]>();

export function linesOf(s: Shape): string[] {
  let lines = cache.get(s);
  if (!lines) {
    const style = textStyle(s);
    const width = Math.max(20, s.size[0] - (s.type === 'text' ? 0 : PADDING * 2));
    cache.set(s, (lines = wrap(s.text, width, (t) => measure(t, style))));
  }
  return lines;
}

/** Size a free text shape needs for its content. */
export function naturalTextSize(text: string): [number, number] {
  const style = textStyle({ type: 'text' });
  const lines = text.split('\n');
  const width = Math.max(24, ...lines.map((l) => measure(l, style)));
  if (width <= 600) return [Math.ceil(width) + 2, lines.length * style.line];
  return [600, wrap(text, 600, (t) => measure(t, style)).length * style.line];
}
