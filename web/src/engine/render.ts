import type { Peer, Shape } from '@driftboard/core';
import { toScreen, type Camera } from './camera.ts';
import { boxOf, worldPoints, type Box, type Point } from './geometry.ts';
import { FONT, linesOf, textStyle, PADDING } from './text.ts';
import type { Palette } from './theme.ts';

const LINE = 2.5;

/** Below this many screen pixels a line of text is noise, so it isn't drawn. */
const MIN_TEXT_PX = 4;

const paths = new WeakMap<Shape, Path2D>();

function penPath(s: Shape): Path2D {
  let path = paths.get(s);
  if (path) return path;
  path = new Path2D();
  const p = worldPoints(s);
  path.moveTo(p[0]!, p[1]!);
  if (p.length === 2) path.lineTo(p[0]! + 0.01, p[1]!);
  // Curves through the midpoints turn a polyline into a smooth stroke.
  for (let i = 2; i + 3 < p.length; i += 2) {
    path.quadraticCurveTo(p[i]!, p[i + 1]!, (p[i]! + p[i + 2]!) / 2, (p[i + 1]! + p[i + 3]!) / 2);
  }
  if (p.length > 2) path.lineTo(p.at(-2)!, p.at(-1)!);
  paths.set(s, path);
  return path;
}

export interface Scene {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  camera: Camera;
  palette: Palette;
}

export function drawBoard(scene: Scene, shapes: readonly Shape[], editing: string | null): void {
  const { ctx, width, height, dpr, camera, palette } = scene;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = palette.board;
  ctx.fillRect(0, 0, width, height);
  drawDots(scene);
  const scale = camera.zoom * dpr;
  ctx.setTransform(scale, 0, 0, scale, -camera.x * scale, -camera.y * scale);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const s of shapes) drawShape(ctx, s, palette, camera.zoom, s.id === editing);
}

function drawDots({ ctx, width, height, camera, palette }: Scene): void {
  // Doubles the spacing as you zoom out, so density on screen stays about the same.
  let gap = 32 * camera.zoom;
  while (gap < 20) gap *= 2;
  while (gap > 60) gap /= 2;
  const offset = (v: number) => ((((-v * camera.zoom) % gap) + gap) % gap);
  ctx.fillStyle = palette.dots;
  for (let x = offset(camera.x); x < width; x += gap) {
    for (let y = offset(camera.y); y < height; y += gap) ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
  }
}

export function drawShape(ctx: CanvasRenderingContext2D, s: Shape, palette: Palette, zoom: number, editing = false): void {
  const { x, y, w, h } = boxOf(s);
  ctx.strokeStyle = palette.stroke[s.color];
  ctx.fillStyle = palette.fill[s.color];
  ctx.lineWidth = LINE;
  switch (s.type) {
    case 'rect':
      if (s.filled) ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      break;
    case 'ellipse':
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      if (s.filled) ctx.fill();
      ctx.stroke();
      break;
    case 'note':
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = palette.stroke[s.color];
      ctx.fillRect(x, y, w, 5);
      break;
    case 'pen':
      if (s.pts.length) ctx.stroke(penPath(s));
      return;
    case 'arrow':
      drawArrow(ctx, worldPoints(s));
      return;
  }
  if (s.text && !editing) drawText(ctx, s, palette, zoom);
}

function drawArrow(ctx: CanvasRenderingContext2D, p: number[]): void {
  if (p.length < 4) return;
  const [x1, y1, x2, y2] = p as [number, number, number, number];
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const head = Math.min(18, Math.hypot(x2 - x1, y2 - y1) / 2);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  for (const side of [-0.45, 0.45]) {
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(angle + side), y2 - head * Math.sin(angle + side));
  }
  ctx.stroke();
}

function drawText(ctx: CanvasRenderingContext2D, s: Shape, palette: Palette, zoom: number): void {
  const style = textStyle(s);
  if (style.size * zoom < MIN_TEXT_PX) return;
  const { x, y, w, h } = boxOf(s);
  const lines = linesOf(s);
  ctx.font = `${style.weight} ${style.size}px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = s.type === 'text' ? palette.stroke[s.color] : palette.ink;
  const free = s.type === 'text';
  ctx.textAlign = free ? 'left' : 'center';
  const top = free ? y : y + Math.max(PADDING, (h - lines.length * style.line) / 2);
  lines.forEach((line, i) => ctx.fillText(line, free ? x : x + w / 2, top + (i + 0.5) * style.line));
}

export const HANDLE = 9;
export type Handle = 'nw' | 'ne' | 'se' | 'sw' | 'start' | 'end';

/** Handle positions on screen. A single arrow gets its two ends instead of a box. */
export function handlesOf(selected: readonly Shape[], box: Box | null, camera: Camera): [Handle, Point][] {
  if (!box) return [];
  const only = selected.length === 1 ? selected[0]! : null;
  if (only?.type === 'arrow') {
    const p = worldPoints(only);
    return [
      ['start', toScreen(camera, { x: p[0]!, y: p[1]! })],
      ['end', toScreen(camera, { x: p[2]!, y: p[3]! })],
    ];
  }
  const a = toScreen(camera, box);
  const b = toScreen(camera, { x: box.x + box.w, y: box.y + box.h });
  return [
    ['nw', a],
    ['ne', { x: b.x, y: a.y }],
    ['se', b],
    ['sw', { x: a.x, y: b.y }],
  ];
}

export interface Overlay {
  selected: readonly Shape[];
  selectionBox: Box | null;
  marquee: Box | null;
  guides: { xs: readonly number[]; ys: readonly number[] };
  peers: readonly { peer: Peer; at: Point | null; boxes: readonly Box[] }[];
}

export const peerColor = (hue: number, dark: boolean): string => `hsl(${hue} ${dark ? '75% 72%' : '70% 36%'})`;

/** Selection, guides and other people's cursors: everything that isn't part of the board itself. */
export function drawOverlay(scene: Scene, overlay: Overlay, dark: boolean): void {
  const { ctx, width, height, dpr, camera, palette } = scene;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const frame = (box: Box, pad = 0) => {
    const p = toScreen(camera, box);
    ctx.strokeRect(p.x - pad, p.y - pad, box.w * camera.zoom + pad * 2, box.h * camera.zoom + pad * 2);
  };

  for (const { peer, boxes } of overlay.peers) {
    ctx.strokeStyle = peerColor(peer.hue, dark);
    ctx.lineWidth = 2;
    for (const box of boxes) frame(box, 4);
  }

  ctx.strokeStyle = palette.mark;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const x of overlay.guides.xs) {
    const sx = Math.round(toScreen(camera, { x, y: 0 }).x) + 0.5;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, height);
  }
  for (const y of overlay.guides.ys) {
    const sy = Math.round(toScreen(camera, { x: 0, y }).y) + 0.5;
    ctx.moveTo(0, sy);
    ctx.lineTo(width, sy);
  }
  ctx.stroke();

  ctx.lineWidth = 1.5;
  if (overlay.selected.length > 1) for (const s of overlay.selected) frame(boxOf(s));
  if (overlay.selectionBox && !(overlay.selected.length === 1 && overlay.selected[0]!.type === 'arrow')) frame(overlay.selectionBox);
  for (const [, p] of handlesOf(overlay.selected, overlay.selectionBox, camera)) {
    ctx.fillStyle = palette.board;
    ctx.fillRect(p.x - HANDLE / 2, p.y - HANDLE / 2, HANDLE, HANDLE);
    ctx.strokeRect(p.x - HANDLE / 2, p.y - HANDLE / 2, HANDLE, HANDLE);
  }

  if (overlay.marquee) {
    const p = toScreen(camera, overlay.marquee);
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = palette.mark;
    ctx.fillRect(p.x, p.y, overlay.marquee.w * camera.zoom, overlay.marquee.h * camera.zoom);
    ctx.globalAlpha = 1;
    frame(overlay.marquee);
  }

  for (const { peer, at } of overlay.peers) if (at) drawCursor(ctx, toScreen(camera, at), peer, palette, dark);
}

function drawCursor(ctx: CanvasRenderingContext2D, p: Point, peer: Peer, palette: Palette, dark: boolean): void {
  ctx.fillStyle = peerColor(peer.hue, dark);
  ctx.strokeStyle = palette.board;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(p.x, p.y);
  ctx.lineTo(p.x + 5, p.y + 17);
  ctx.lineTo(p.x + 9, p.y + 9);
  ctx.lineTo(p.x + 17, p.y + 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.font = `700 14px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const w = ctx.measureText(peer.name).width + 12;
  ctx.fillRect(p.x + 12, p.y + 16, w, 21);
  ctx.fillStyle = palette.board;
  ctx.fillText(peer.name, p.x + 18, p.y + 27);
}
