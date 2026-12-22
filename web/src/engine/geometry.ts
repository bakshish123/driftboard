import type { Shape } from '@driftboard/core';

export interface Point {
  x: number;
  y: number;
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const boxOf = (s: Shape): Box => ({ x: s.pos[0], y: s.pos[1], w: s.size[0], h: s.size[1] });
export const centerOf = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const grow = (b: Box, by: number): Box => ({ x: b.x - by, y: b.y - by, w: b.w + by * 2, h: b.h + by * 2 });
export const intersects = (a: Box, b: Box): boolean =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
export const contains = (outer: Box, inner: Box): boolean =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

export function boxFrom(a: Point, b: Point): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

export function union(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Pen and arrow points in board coordinates, stretched from the size they were drawn at to the current one. */
export function worldPoints(s: Shape): number[] {
  let w = 0;
  let h = 0;
  for (let i = 0; i < s.pts.length; i += 2) {
    w = Math.max(w, s.pts[i]!);
    h = Math.max(h, s.pts[i + 1]!);
  }
  const sx = w ? s.size[0] / w : 1;
  const sy = h ? s.size[1] / h : 1;
  return s.pts.map((v, i) => (i % 2 ? s.pos[1] + v * sy : s.pos[0] + v * sx));
}

/** The reverse: splits absolute points into the position, size and relative points a shape stores. */
export function fromWorldPoints(points: readonly number[]): Pick<Shape, 'pos' | 'size' | 'pts'> {
  const corners: Point[] = [];
  for (let i = 0; i < points.length; i += 2) corners.push({ x: points[i]!, y: points[i + 1]! });
  const box = union(corners.map((p) => ({ ...p, w: 0, h: 0 }))) ?? { x: 0, y: 0, w: 0, h: 0 };
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    pos: [round(box.x), round(box.y)],
    size: [round(box.w), round(box.h)],
    pts: points.map((v, i) => round(v - (i % 2 ? box.y : box.x))),
  };
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Whether a point is on a shape, allowing `slack` around thin lines. */
export function hits(s: Shape, p: Point, slack: number): boolean {
  const b = boxOf(s);
  if (s.type === 'pen' || s.type === 'arrow') {
    const pts = worldPoints(s);
    if (pts.length === 2) return Math.hypot(p.x - pts[0]!, p.y - pts[1]!) <= slack + 2;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      if (distanceToSegment(p.x, p.y, pts[i]!, pts[i + 1]!, pts[i + 2]!, pts[i + 3]!) <= slack + 2) return true;
    }
    return false;
  }
  if (s.type === 'ellipse') {
    const c = centerOf(b);
    const rx = b.w / 2 + slack;
    const ry = b.h / 2 + slack;
    return ((p.x - c.x) / rx) ** 2 + ((p.y - c.y) / ry) ** 2 <= 1;
  }
  return intersects(grow(b, slack), { ...p, w: 0, h: 0 });
}

/** Ramer-Douglas-Peucker: drops points that lie within `tolerance` of the line they'd leave behind. */
export function simplify(points: readonly number[], tolerance: number): number[] {
  const n = points.length / 2;
  if (n < 3) return [...points];
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distanceToSegment(
        points[i * 2]!, points[i * 2 + 1]!,
        points[a * 2]!, points[a * 2 + 1]!,
        points[b * 2]!, points[b * 2 + 1]!,
      );
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at < 0) continue;
    keep[at] = 1;
    stack.push([a, at], [at, b]);
  }
  return points.filter((_, i) => keep[i >> 1]);
}

export interface Snap {
  dx: number;
  dy: number;
  /** Lines to draw: an x for vertical ones, a y for horizontal ones. */
  xs: number[];
  ys: number[];
}

/** Nudges a moving box so its edges or center line up with a nearby box. */
export function snap(moving: Box, others: readonly Box[], reach: number): Snap {
  const lines = (start: number, length: number) => [start, start + length / 2, start + length];
  const best = (own: number[], targets: number[]) => {
    let offset = 0;
    let distance = reach;
    for (const t of targets) {
      for (const o of own) {
        if (Math.abs(t - o) < distance) {
          distance = Math.abs(t - o);
          offset = t - o;
        }
      }
    }
    const matched = distance < reach ? targets.filter((t) => own.some((o) => Math.abs(t - o - offset) < 0.01)) : [];
    return { offset, lines: [...new Set(matched)] };
  };
  const x = best(lines(moving.x, moving.w), others.flatMap((b) => lines(b.x, b.w)));
  const y = best(lines(moving.y, moving.h), others.flatMap((b) => lines(b.y, b.h)));
  return { dx: x.offset, dy: y.offset, xs: x.lines, ys: y.lines };
}
