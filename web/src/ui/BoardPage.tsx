import { useEffect, useRef, useState } from 'react';
import { Editor } from '../engine/editor.ts';
import { toScreen } from '../engine/camera.ts';
import { textStyle } from '../engine/text.ts';
import { PALETTES, theme } from '../engine/theme.ts';
import { useSignal } from '../signal.ts';
import { createIdentity } from '../sync/identity.ts';
import { Session } from '../sync/session.ts';
import { StylePanel, Toolbar, ZoomControls } from './Controls.tsx';
import { sampleEdits, stressEdits } from './samples.ts';
import { TopBar } from './TopBar.tsx';

/** Unset: the server that served this page. "none": no server, boards stay on this device. */
const SERVER = (import.meta.env.VITE_SERVER_URL as string | undefined) || location.origin;

interface Props {
  board: string;
  sample?: boolean;
  stress?: number;
}

export function BoardPage({ board, sample = false, stress = 0 }: Props) {
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    let current = true;
    let opened: Session | null = null;
    void Session.open({
      board,
      identity: createIdentity(),
      server: stress || SERVER === 'none' ? null : SERVER.replace(/^http/, 'ws'),
      persist: !stress,
    }).then((s) => {
      if (!current) return s.close();
      opened = s;
      if (stress) s.edit(stressEdits(stress));
      else if (sample) {
        // The flag has done its job; without this, a shared link would add the example again.
        history.replaceState(null, '', `#/b/${board}`);
        if (!s.doc.size) {
          s.edit(sampleEdits());
          s.rename('Example board');
        }
      }
      s.history.clear();
      s.commit();
      setSession(s);
    });
    return () => {
      current = false;
      opened?.close();
      setSession(null);
    };
    // `sample` only matters when the board first opens.
  }, [board, stress]);

  return session ? <Board session={session} stress={stress > 0} /> : <p className="loading">Opening the board</p>;
}

function Board({ session, stress }: { session: Session; stress: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const boardCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);

  useEffect(() => {
    const next = new Editor(session, host.current!, boardCanvas.current!, overlayCanvas.current!);
    setEditor(next);
    host.current!.focus();
    return () => next.destroy();
  }, [session]);

  return (
    <div className="board">
      {editor && <TopBar session={session} editor={editor} stress={stress} />}
      <main>
        <h1 className="hidden">Whiteboard</h1>
        <div
          ref={host}
          className="canvas"
          role="application"
          tabIndex={0}
          aria-label="Drawing area"
          aria-describedby="canvas-help"
        >
          <canvas ref={boardCanvas} aria-hidden="true" />
          <canvas ref={overlayCanvas} aria-hidden="true" />
          {editor && <TextEditor editor={editor} />}
        </div>
        <p id="canvas-help" className="hidden">
          Page Down and Page Up step through the shapes. Arrow keys move the selected shape. Press a tool’s letter, then Enter, to add a shape in
          the middle.
        </p>
        {editor && (
          <>
            <EmptyHint editor={editor} />
            <StylePanel editor={editor} />
            <Toolbar editor={editor} />
            <ZoomControls editor={editor} stress={stress} />
            <Announcer editor={editor} />
          </>
        )}
      </main>
    </div>
  );
}

function Announcer({ editor }: { editor: Editor }) {
  const text = useSignal(editor.announcement);
  return (
    <p className="hidden" role="status">
      {text}
    </p>
  );
}

function EmptyHint({ editor }: { editor: Editor }) {
  const empty = useSignal(editor.isEmpty);
  const tool = useSignal(editor.tool);
  if (!empty || tool !== 'select') return null;
  return (
    <p className="empty-hint">
      Pick a tool below, then drag on the board. Or press <kbd>N</kbd> and click to add a note.
    </p>
  );
}

/** A real text field laid over the shape, so typing, IME, spellcheck and screen readers all just work. */
function TextEditor({ editor }: { editor: Editor }) {
  const id = useSignal(editor.editing);
  return id ? <TextField key={id} editor={editor} id={id} /> : null;
}

function TextField({ editor, id }: { editor: Editor; id: string }) {
  const camera = useSignal(editor.camera);
  const field = useRef<HTMLTextAreaElement>(null);
  const palette = PALETTES[useSignal(theme)];
  useSignal(editor.version);
  const shape = editor.session.doc.get(id);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  if (!shape) return null;
  const free = shape.type === 'text';
  const style = textStyle(shape);
  const at = toScreen(camera, { x: shape.pos[0], y: shape.pos[1] });
  return (
    <div
      className="text-editor"
      data-free={free || undefined}
      style={{
        width: free ? shape.size[0] + 40 : shape.size[0],
        height: free ? shape.size[1] : Math.max(shape.size[1], 40),
        transform: `translate(${at.x}px, ${at.y}px) scale(${camera.zoom})`,
        font: `${style.weight} ${style.size}px/${style.line}px "Alegreya Sans", sans-serif`,
        color: free ? palette.stroke[shape.color] : palette.ink,
      }}
    >
      <textarea
        ref={field}
        aria-label="Shape text"
        value={shape.text}
        rows={1}
        onChange={(e) => editor.editText(e.target.value)}
        onBlur={() => editor.finishEditing()}
        onKeyDown={(e) => {
          if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
            e.preventDefault();
            (e.currentTarget.closest('.canvas') as HTMLElement).focus();
          }
        }}
      />
    </div>
  );
}
