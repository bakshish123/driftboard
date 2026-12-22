import { between, COLORS, type ShapeProps, type ShapeType } from '@driftboard/core';
import { fromWorldPoints } from '../engine/geometry.ts';
import { naturalTextSize } from '../engine/text.ts';
import type { Edit } from '../sync/history.ts';
import { randomId } from '../sync/identity.ts';

/** Shapes for a first visit: a small plan that also explains how the board behaves. */
export function sampleEdits(): Edit[] {
  let z: string | null = null;
  const edits: Edit[] = [];
  const add = (type: ShapeType, p: Partial<ShapeProps>) => {
    edits.push({ id: randomId(), p: { type, z: (z = between(z, null)), ...p } });
  };
  const text = (value: string, x: number, y: number, color: ShapeProps['color'] = 'ink') =>
    add('text', { text: value, pos: [x, y], size: naturalTextSize(value), color });
  const arrow = (...points: number[]) => add('arrow', { ...fromWorldPoints(points), color: 'ink' });

  text('What happens when two people edit at once?', 0, -90);
  add('rect', { pos: [0, 0], size: [210, 120], color: 'blue', filled: true, text: 'Ana moves the box, offline' });
  add('rect', { pos: [0, 190], size: [210, 120], color: 'orange', filled: true, text: 'Ben turns it green' });
  arrow(220, 60, 350, 130);
  arrow(220, 250, 350, 180);
  add('ellipse', { pos: [360, 80], size: [210, 150], color: 'magenta', filled: true, text: 'Ana reconnects' });
  arrow(582, 155, 700, 155);
  add('rect', { pos: [712, 95], size: [220, 120], color: 'green', filled: true, text: 'Moved and green, for both' });
  add('note', { pos: [0, 380], size: [210, 170], color: 'yellow', text: 'Open this board in a second tab and drag things around' });
  add('note', { pos: [240, 380], size: [210, 170], color: 'blue', text: 'Go offline, keep drawing, come back' });
  add('note', { pos: [480, 380], size: [210, 170], color: 'magenta', text: 'Undo only takes back your own changes' });
  const wave: number[] = [];
  for (let i = 0; i <= 60; i++) wave.push(740 + i * 3.4, 465 + Math.sin(i / 5) * 26);
  add('pen', { ...fromWorldPoints(wave), color: 'blue' });
  return edits;
}

/** Many shapes in a grid, for measuring drawing and hit testing. */
export function stressEdits(count: number): Edit[] {
  let z: string | null = null;
  const columns = Math.ceil(Math.sqrt(count * 1.6));
  const types: ShapeType[] = ['rect', 'ellipse', 'note', 'pen', 'rect'];
  return Array.from({ length: count }, (_, i) => {
    const type = types[i % types.length]!;
    const x = (i % columns) * 170;
    const y = Math.floor(i / columns) * 130;
    const base = { type, z: (z = between(z, null)), color: COLORS[i % COLORS.length]!, filled: i % 2 === 0 };
    if (type !== 'pen') return { id: `s${i}`, p: { ...base, pos: [x, y], size: [130, 90], text: `Shape ${i + 1}` } };
    const points: number[] = [];
    for (let k = 0; k < 24; k++) points.push(x + k * 5.5, y + 45 + Math.sin(k / 2 + i) * 30);
    return { id: `s${i}`, p: { ...base, ...fromWorldPoints(points) } };
  });
}
