import type { Box, Point } from './geometry.ts';

/** `x`, `y` is the board point at the top left of the screen. */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 8;

export const toWorld = (c: Camera, p: Point): Point => ({ x: c.x + p.x / c.zoom, y: c.y + p.y / c.zoom });
export const toScreen = (c: Camera, p: Point): Point => ({ x: (p.x - c.x) * c.zoom, y: (p.y - c.y) * c.zoom });
export const viewOf = (c: Camera, w: number, h: number): Box => ({ x: c.x, y: c.y, w: w / c.zoom, h: h / c.zoom });

/** Zooms so that the board point under `at` stays under it. */
export function zoomAt(c: Camera, at: Point, zoom: number): Camera {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  const fixed = toWorld(c, at);
  return { x: fixed.x - at.x / next, y: fixed.y - at.y / next, zoom: next };
}

/** Frames a box, leaving room for the controls along the top and bottom. */
export function fit(box: Box, w: number, h: number, margin?: number): Camera {
  const mx = margin ?? Math.min(80, w * 0.07);
  const my = margin ?? Math.min(110, h * 0.17);
  const zoom = Math.min(1.5, Math.max(MIN_ZOOM, Math.min((w - mx * 2) / Math.max(box.w, 1), (h - my * 2) / Math.max(box.h, 1))));
  return { x: box.x + box.w / 2 - w / 2 / zoom, y: box.y + box.h / 2 - h / 2 / zoom, zoom };
}
