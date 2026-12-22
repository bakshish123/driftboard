import { useEffect, useState } from 'react';
import { COLORS, type ShapeType } from '@driftboard/core';
import { TOOL_KEYS, type Editor, type Tool } from '../engine/editor.ts';
import { PALETTES, theme } from '../engine/theme.ts';
import { useSignal } from '../signal.ts';
import { REDO_ICON, TOOL_ICONS, UNDO_ICON } from './icons.tsx';

const LABELS: Record<Tool, string> = {
  select: 'Select',
  hand: 'Move around',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  note: 'Note',
  text: 'Text',
  arrow: 'Arrow',
  pen: 'Pen',
};

export function Toolbar({ editor }: { editor: Editor }) {
  const tool = useSignal(editor.tool);
  const { undo, redo } = useSignal(editor.session.undoable);
  return (
    <div className="toolbar panel" role="toolbar" aria-label="Tools">
      {Object.entries(TOOL_KEYS).map(([key, value]) => (
        <button
          key={value}
          type="button"
          className="tool"
          aria-pressed={tool === value}
          aria-keyshortcuts={key}
          aria-label={LABELS[value]}
          data-tip={`${LABELS[value]} (${key.toUpperCase()})`}
          onClick={(e) => {
            editor.setTool(value);
            // A keyboard press on the button (detail 0) can't aim, so add the shape right away.
            if (e.detail === 0 && value !== 'select' && value !== 'hand') editor.addAtCenter(value as ShapeType);
          }}
        >
          {TOOL_ICONS[value]}
        </button>
      ))}
      <span className="divider" />
      <button type="button" className="tool" aria-label="Undo" data-tip="Undo (Ctrl+Z)" disabled={!undo} onClick={() => editor.undo()}>
        {UNDO_ICON}
      </button>
      <button type="button" className="tool" aria-label="Redo" data-tip="Redo (Ctrl+Shift+Z)" disabled={!redo} onClick={() => editor.redo()}>
        {REDO_ICON}
      </button>
    </div>
  );
}

/** Shown when it can do something: with a selection, or with a drawing tool in hand. */
export function StylePanel({ editor }: { editor: Editor }) {
  const selection = useSignal(editor.selection);
  const tool = useSignal(editor.tool);
  const nextColor = useSignal(editor.color);
  const nextFilled = useSignal(editor.filled);
  const palette = PALETTES[useSignal(theme)];
  useSignal(editor.version);
  const shapes = editor.selected;
  if (!shapes.length && (tool === 'select' || tool === 'hand')) return null;

  const same = <T,>(values: T[], fallback: T): T | null =>
    !values.length ? fallback : values.every((v) => v === values[0]) ? values[0]! : null;
  const color = same(shapes.map((s) => s.color), nextColor);
  const filled = same(shapes.map((s) => s.filled), nextFilled);
  const canFill = shapes.length ? shapes.some((s) => s.type === 'rect' || s.type === 'ellipse') : tool === 'rect' || tool === 'ellipse';

  return (
    <section className="style-panel panel" aria-label="Style">
      <fieldset>
        <legend className="hidden">Color</legend>
        {COLORS.map((c) => (
          <label key={c} className="color" title={c[0]!.toUpperCase() + c.slice(1)}>
            <input type="radio" name="color" aria-label={c} checked={c === color} onChange={() => editor.setStyle({ color: c })} />
            <span style={{ background: palette.fill[c], borderColor: palette.stroke[c] }} />
          </label>
        ))}
      </fieldset>
      {canFill && (
        <label className="check">
          <input type="checkbox" checked={filled ?? false} onChange={(e) => editor.setStyle({ filled: e.target.checked })} />
          Filled
        </label>
      )}
      {selection.size > 0 && (
        <div className="style-actions">
          <button type="button" className="text-button" onClick={() => editor.restack('front')}>
            To front
          </button>
          <button type="button" className="text-button" onClick={() => editor.restack('back')}>
            To back
          </button>
          <button type="button" className="text-button" onClick={() => editor.duplicate()}>
            Duplicate
          </button>
          <button type="button" className="text-button" onClick={() => editor.remove()}>
            Delete
          </button>
        </div>
      )}
    </section>
  );
}

export function ZoomControls({ editor, stress }: { editor: Editor; stress: boolean }) {
  const { zoom } = useSignal(editor.camera);
  return (
    <div className="zoom panel" role="group" aria-label="Zoom">
      {stress && <DrawTime editor={editor} />}
      <button type="button" className="text-button" aria-label="Zoom out" onClick={() => editor.zoomBy(0.8)}>
        −
      </button>
      <button type="button" className="text-button zoom-level" aria-label={`Zoom is ${Math.round(zoom * 100)}%. Reset to 100%`} onClick={() => editor.resetZoom()}>
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" className="text-button" aria-label="Zoom in" onClick={() => editor.zoomBy(1.25)}>
        +
      </button>
      <button type="button" className="text-button" onClick={() => editor.zoomToFit()}>
        Fit
      </button>
    </div>
  );
}

function DrawTime({ editor }: { editor: Editor }) {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMs(editor.lastDrawMs), 250);
    return () => clearInterval(timer);
  }, [editor]);
  return <output className="draw-time">Last draw {ms.toFixed(1)} ms</output>;
}
