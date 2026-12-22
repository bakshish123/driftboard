import type { Color } from '@driftboard/core';
import { Signal } from '../signal.ts';

export interface Palette {
  board: string;
  dots: string;
  ink: string;
  mark: string;
  stroke: Record<Color, string>;
  fill: Record<Color, string>;
}

/** Colors come from printed sea charts: buff land, pale shallows, and magenta for anything the reader should notice. */
export const PALETTES: Record<'light' | 'dark', Palette> = {
  light: {
    board: '#fafcfd',
    dots: '#c3d3dc',
    ink: '#1a2b36',
    mark: '#b01e74',
    stroke: { ink: '#1a2b36', blue: '#1b6a9c', magenta: '#b01e74', green: '#2b7550', orange: '#b8501a', yellow: '#8f6b00' },
    fill: { ink: '#dde5ea', blue: '#cbe4f0', magenta: '#f3d3e5', green: '#cfe8da', orange: '#f8dcc8', yellow: '#f5e4a9' },
  },
  dark: {
    board: '#132430',
    dots: '#35505f',
    ink: '#e9f0f3',
    mark: '#ff7cbf',
    stroke: { ink: '#e9f0f3', blue: '#7cc4ea', magenta: '#ff8cc6', green: '#83d3a7', orange: '#f7a77a', yellow: '#eacb62' },
    fill: { ink: '#34495a', blue: '#1c4a66', magenta: '#5c2847', green: '#1f4d38', orange: '#623621', yellow: '#574a1c' },
  },
};

export type Theme = keyof typeof PALETTES;
const KEY = 'driftboard-theme';

function initial(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Fall through to the system setting.
  }
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export const theme = new Signal<Theme>(initial());
document.documentElement.dataset.theme = theme.get();

export function toggleTheme(): void {
  const next = theme.get() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  theme.set(next);
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Applies to this visit only.
  }
}
