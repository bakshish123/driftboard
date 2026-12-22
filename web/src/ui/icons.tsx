import type { ReactNode } from 'react';
import type { Tool } from '../engine/editor.ts';

const icon = (children: ReactNode) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    {children}
  </svg>
);

export const TOOL_ICONS: Record<Tool, ReactNode> = {
  select: icon(<path d="M5 3l5 16 3-7 7-3z" />),
  hand: icon(<path d="M7 12V6.5a1.5 1.5 0 013 0V11V4.500a1.500 1.500 0 013 0V11V5.500a1.500 1.500 0 013 0V12V8.500a1.500 1.500 0 013 0V15a6 6 0 01-6 6h-1.500a6 6 0 01-4.500-2L4 14.500a1.500 1.500 0 012.200-2z" />),
  rect: icon(<rect x="3.500" y="5.500" width="17" height="13" />),
  ellipse: icon(<ellipse cx="12" cy="12" rx="9" ry="7" />),
  note: icon(<path d="M4 4h16v11l-5 5H4zM20 15h-5v5" />),
  text: icon(<path d="M5 7V4.500h14V7M12 4.500v15M9 19.500h6" />),
  arrow: icon(<path d="M4 20L20 4M10 4h10v10" />),
  pen: icon(<path d="M3 17c4-9 7-11 8-9s-4 8-1 9 5-7 7-6-1 5 4 4" />),
};

export const UNDO_ICON = icon(<path d="M8 5L4 9l4 4M4 9h10a5.500 5.500 0 010 11h-4" />);
export const REDO_ICON = icon(<path d="M16 5l4 4-4 4M20 9H10a5.500 5.500 0 000 11h4" />);
