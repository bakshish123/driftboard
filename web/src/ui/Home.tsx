import { useEffect, useRef, useState } from 'react';
import { Doc, type Shape } from '@driftboard/core';
import { fit } from '../engine/camera.ts';
import { boxOf, union } from '../engine/geometry.ts';
import { drawBoard } from '../engine/render.ts';
import { PALETTES, theme, toggleTheme } from '../engine/theme.ts';
import { useSignal } from '../signal.ts';
import { randomId } from '../sync/identity.ts';
import { recentBoards, type BoardRecord } from '../sync/persistence.ts';
import { sampleEdits } from './samples.ts';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const open = (path: string) => (location.hash = `#/b/${path}`);

export function Home() {
  const [recent, setRecent] = useState<BoardRecord[]>([]);
  const current = useSignal(theme);

  useEffect(() => {
    document.title = 'Driftboard';
    recentBoards().then(
      (boards) => setRecent(boards.filter((b) => !b.id.startsWith('stress-'))),
      () => {}, // Without storage there is simply nothing recent.
    );
  }, []);

  return (
    <div className="home">
      <header>
        <span className="brand">Driftboard</span>
        <button type="button" className="button" onClick={toggleTheme}>
          {current === 'dark' ? 'Light theme' : 'Dark theme'}
        </button>
      </header>
      <main>
        <div className="home-start">
          <h1>A shared whiteboard that doesn’t mind losing the network</h1>
          <p>Draw with other people in real time. If the connection drops, keep going. Everyone’s changes merge when it’s back.</p>
          <div className="actions">
            <button type="button" className="button primary" onClick={() => open(`${randomId(16)}?sample`)}>
              Open the example board
            </button>
            <button type="button" className="button" onClick={() => open(randomId(16))}>
              Start an empty board
            </button>
          </div>
          <p className="aside">
            Curious how it scales? <a href="#/stress/5000">Open a board with 5,000 shapes</a>.
          </p>
          {recent.length > 0 && (
            <section aria-labelledby="recent">
              <h2 id="recent">Boards on this device</h2>
              <ul>
                {recent.map((b) => (
                  <li key={b.id}>
                    <a href={`#/b/${b.id}`}>{b.name || 'Untitled board'}</a>
                    <time dateTime={new Date(b.openedAt).toISOString()}>{date.format(b.openedAt)}</time>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <Preview />
      </main>
    </div>
  );
}

/** The example board, drawn by the real renderer. */
function Preview() {
  const ref = useRef<HTMLCanvasElement>(null);
  const current = useSignal(theme);
  const [shapes] = useState<Shape[]>(() => {
    const doc = new Doc('preview');
    for (const { id, p } of sampleEdits()) doc.write(id, p);
    return doc.sorted();
  });

  useEffect(() => {
    const canvas = ref.current!;
    const draw = () => {
      const { clientWidth: width, clientHeight: height } = canvas;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      const camera = fit(union(shapes.map(boxOf))!, width, height, 28);
      drawBoard({ ctx: canvas.getContext('2d')!, width, height, dpr, camera, palette: PALETTES[current] }, shapes, null);
    };
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    void document.fonts.load('500 20px "Alegreya Sans"').then(draw);
    return () => observer.disconnect();
  }, [shapes, current]);

  return <canvas ref={ref} className="preview" role="img" aria-label="The example board: boxes and arrows showing two people's edits to one box being merged" />;
}
