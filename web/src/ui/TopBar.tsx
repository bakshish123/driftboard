import { useEffect, useRef, useState } from 'react';
import type { Editor } from '../engine/editor.ts';
import { peerColor } from '../engine/render.ts';
import { theme, toggleTheme } from '../engine/theme.ts';
import { useSignal } from '../signal.ts';
import type { Session, SyncState } from '../sync/session.ts';

const changes = (n: number) => (n === 1 ? '1 change' : `${n} changes`);

export function describeSync(state: SyncState): string {
  switch (state.kind) {
    case 'local':
      return 'Saved on this device';
    case 'syncing':
      return 'Saving';
    case 'synced':
      return 'Saved and shared';
    case 'connecting':
      return state.unsent ? `Connecting. ${changes(state.unsent)} kept on this device` : 'Connecting';
    case 'offline':
      return state.unsent ? `Offline. ${changes(state.unsent)} will be shared when you’re back` : 'Offline. Keep going';
  }
}

export function TopBar({ session, editor, stress }: { session: Session; editor: Editor; stress: boolean }) {
  const name = useSignal(session.name);
  const sync = useSignal(session.sync);
  const problem = useSignal(session.problem);
  const current = useSignal(theme);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    document.title = `${name || 'Untitled board'} | Driftboard`;
  }, [name]);

  const share = async () => {
    await navigator.clipboard.writeText(location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <header className="topbar">
      <div className="panel title">
        <a href="#/" className="brand">
          Driftboard
        </a>
        {stress ? (
          <span>{editor.shapes.length.toLocaleString()} shapes</span>
        ) : (
          <input
            aria-label="Board name"
            value={name}
            maxLength={80}
            placeholder="Untitled board"
            onChange={(e) => session.rename(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
        )}
        <span className="sync" role="status" data-kind={sync.kind}>
          {stress ? 'Not saved, for testing' : (problem ?? describeSync(sync))}
        </span>
      </div>
      <div className="panel people">
        <Peers session={session} />
        {!stress && (
          <button type="button" className="button primary" onClick={() => void share()}>
            {copied ? 'Link copied' : 'Copy link'}
          </button>
        )}
        <button type="button" className="text-button" onClick={toggleTheme}>
          {current === 'dark' ? 'Light theme' : 'Dark theme'}
        </button>
        <Shortcuts />
      </div>
    </header>
  );
}

function Peers({ session }: { session: Session }) {
  const peers = [...useSignal(session.peers).values()];
  const dark = useSignal(theme) === 'dark';
  if (!peers.length) return null;
  return (
    <ul className="peers" aria-label="Also here">
      {peers.slice(0, 5).map((p) => (
        <li key={p.id} style={{ background: peerColor(p.hue, dark) }}>
          {p.name}
        </li>
      ))}
      {peers.length > 5 && <li className="more">{peers.length - 5} more</li>}
    </ul>
  );
}

const SHORTCUTS: [string, string][] = [
  ['V H R O N T A P', 'Pick a tool'],
  ['Enter', 'Add a shape in the middle, or edit the selected one’s text'],
  ['Page Down, Page Up', 'Next or previous shape'],
  ['Arrow keys', 'Move the selection, or the view if nothing is selected'],
  ['Shift + arrow keys', 'Move ten times as far'],
  ['Ctrl + Z, Ctrl + Shift + Z', 'Undo, redo'],
  ['Ctrl + D', 'Duplicate'],
  ['[ and ]', 'Send to back, bring to front'],
  ['+, −, 0, 1', 'Zoom in, out, to 100%, to fit'],
  ['Space + drag', 'Move around'],
  ['Alt while dragging', 'Don’t snap'],
];

function Shortcuts() {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className="text-button" onClick={() => dialog.current!.showModal()}>
        Shortcuts
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="shortcuts-title"
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        <div>
          <h2 id="shortcuts-title">Keyboard shortcuts</h2>
          <dl>
            {SHORTCUTS.map(([keys, action]) => (
              <div key={keys}>
                <dt>{keys}</dt>
                <dd>{action}</dd>
              </div>
            ))}
          </dl>
          <button type="button" className="button" onClick={() => dialog.current!.close()}>
            Close
          </button>
        </div>
      </dialog>
    </>
  );
}
