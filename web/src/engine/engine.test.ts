import { DEFAULT_PROPS, type Shape } from '@driftboard/core';
import { describe, expect, it } from 'vitest';
import { fit, toScreen, toWorld, zoomAt } from './camera.ts';
import { boxOf, fromWorldPoints, hits, intersects, simplify, snap, worldPoints, type Box } from './geometry.ts';
import { Quadtree } from './quadtree.ts';
import { wrap } from './text.ts';

const shape = (p: Partial<Shape>): Shape => ({ ...DEFAULT_PROPS, id: 's', ...p });

describe('Quadtree', () => {
  it('agrees with checking every box, through inserts, moves and deletes', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const box = (): Box => ({ x: (random() - 0.5) * 20_000, y: (random() - 0.5) * 20_000, w: random() ** 4 * 3000, h: random() ** 4 * 3000 });
    const tree = new Quadtree();
    const truth = new Map<string, Box>();
    for (let step = 0; step < 6000; step++) {
      const id = `s${Math.floor(random() * 800)}`;
      if (random() < 0.2) {
        tree.delete(id);
        truth.delete(id);
      } else {
        const b = box();
        tree.set(id, b);
        truth.set(id, b);
      }
      if (step % 20) continue;
      const area = box();
      const expected = [...truth].filter(([, b]) => intersects(b, area)).map(([i]) => i);
      expect(tree.query(area).sort()).toEqual(expected.sort());
    }
    expect(tree.size).toBe(truth.size);
  });

  it('copes with many identical boxes and with distant ones', () => {
    const tree = new Quadtree();
    for (let i = 0; i < 200; i++) tree.set(`p${i}`, { x: 5, y: 5, w: 0, h: 0 });
    tree.set('far', { x: 900_000, y: -900_000, w: 10, h: 10 });
    expect(tree.query({ x: 0, y: 0, w: 10, h: 10 })).toHaveLength(200);
    expect(tree.query({ x: 899_999, y: -900_001, w: 5, h: 5 })).toEqual(['far']);
  });
});

describe('camera', () => {
  it('keeps the point under the pointer still while zooming', () => {
    const before = { x: 10, y: -20, zoom: 0.7 };
    const at = { x: 333, y: 222 };
    const after = zoomAt(before, at, 2.4);
    const [a, b] = [toWorld(before, at), toWorld(after, at)];
    expect(b.x).toBeCloseTo(a.x);
    expect(b.y).toBeCloseTo(a.y);
  });

  it('centers what it fits', () => {
    const c = fit({ x: 100, y: 100, w: 4000, h: 200 }, 800, 600);
    const p = toScreen(c, { x: 2100, y: 200 });
    expect([p.x, p.y]).toEqual([expect.closeTo(400), expect.closeTo(300)]);
  });
});

describe('geometry', () => {
  it('stores points relative to the shape and restores them, also after a resize', () => {
    const points = [10, 20, 30, 60, 50, 20];
    const s = shape({ type: 'pen', ...fromWorldPoints(points) });
    expect(worldPoints(s)).toEqual(points);
    expect(worldPoints({ ...s, size: [80, 40] })).toEqual([10, 20, 50, 60, 90, 20]);
  });

  it('handles a perfectly vertical arrow, whose width is zero', () => {
    const s = shape({ type: 'arrow', ...fromWorldPoints([5, 0, 5, 100]) });
    expect(worldPoints(s)).toEqual([5, 0, 5, 100]);
    expect(hits(s, { x: 8, y: 50 }, 4)).toBe(true);
    expect(hits(s, { x: 20, y: 50 }, 4)).toBe(false);
  });

  it('hits an ellipse by its outline, not its box', () => {
    const s = shape({ type: 'ellipse', size: [100, 100] });
    expect(hits(s, { x: 50, y: 50 }, 0)).toBe(true);
    expect(hits(s, { x: 4, y: 4 }, 0)).toBe(false);
  });

  it('simplifies a straight stroke to its ends but keeps corners', () => {
    expect(simplify([0, 0, 10, 0.1, 20, 0, 30, 0], 1)).toEqual([0, 0, 30, 0]);
    expect(simplify([0, 0, 50, 0, 50, 50], 1)).toEqual([0, 0, 50, 0, 50, 50]);
  });

  it('snaps to the nearest edge or center and reports the guide', () => {
    const other = boxOf(shape({ pos: [100, 0], size: [50, 50] }));
    expect(snap({ x: 97, y: 200, w: 20, h: 20 }, [other], 6)).toEqual({ dx: 3, dy: 0, xs: [100], ys: [] });
    expect(snap({ x: 60, y: 200, w: 20, h: 20 }, [other], 6)).toEqual({ dx: 0, dy: 0, xs: [], ys: [] });
  });
});

describe('wrap', () => {
  const width = (s: string) => s.length;
  it('breaks at spaces, keeps blank lines, and splits words that cannot fit', () => {
    expect(wrap('the quick brown fox', 10, width)).toEqual(['the quick', 'brown fox']);
    expect(wrap('a\n\nb', 10, width)).toEqual(['a', '', 'b']);
    expect(wrap('abcdefghijkl', 5, width)).toEqual(['abcde', 'fghij', 'kl']);
  });
});
