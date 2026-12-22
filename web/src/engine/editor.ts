import {
  between,
  BOARD_ID,
  LIMITS,
  type Color,
  type Shape,
  type ShapeProps,
  type ShapeType,
} from '@driftboard/core';
import { Signal } from '../signal.ts';
import type { Edit } from '../sync/history.ts';
import { randomId } from '../sync/identity.ts';
import type { Session } from '../sync/session.ts';
import { fit, toWorld, viewOf, zoomAt, type Camera } from './camera.ts';
import {
  boxFrom,
  boxOf,
  centerOf,
  contains,
  fromWorldPoints,
  grow,
  hits,
  simplify,
  snap,
  union,
  worldPoints,
  type Box,
  type Point,
} from './geometry.ts';
import { Quadtree } from './quadtree.ts';
import { drawBoard, drawOverlay, handlesOf, HANDLE, type Handle, type Overlay } from './render.ts';
import { naturalTextSize } from './text.ts';
import { PALETTES, theme } from './theme.ts';

export type Tool = 'select' | 'hand' | ShapeType;

export const TOOL_KEYS: Record<string, Tool> = {
  v: 'select',
  h: 'hand',
  r: 'rect',
  o: 'ellipse',
  n: 'note',
  t: 'text',
  a: 'arrow',
  p: 'pen',
};

const NAMES: Record<ShapeType, string> = {
  rect: 'rectangle',
  ellipse: 'ellipse',
  note: 'note',
  text: 'text',
  arrow: 'arrow',
  pen: 'drawing',
};

const DEFAULT_SIZE: Partial<Record<ShapeType, [number, number]>> = { rect: [180, 110], ellipse: [150, 110], note: [180, 180] };
const CLIPBOARD = 'application/x-driftboard';
/** Pointer travel, in screen pixels, that turns a click into a drag. */
const SLOP = 4;

/** What a pointer drag is currently doing. */
type Gesture =
  | { kind: 'pan'; from: Point; camera: Camera }
  | { kind: 'press'; from: Point; id: string | null; additive: boolean }
  | { kind: 'move'; from: Point; start: Shape[]; box: Box; others: Box[] }
  | { kind: 'resize'; handle: Handle; start: Shape[]; box: Box }
  | { kind: 'marquee'; from: Point; base: ReadonlySet<string> }
  | { kind: 'create'; type: ShapeType; from: Point; id: string | null }
  | { kind: 'draw'; id: string; points: number[] };

/**
 * The canvas editor, with no framework in it. React renders the controls around it and
 * talks to it through signals and methods.
 */
export class Editor {
  readonly tool = new Signal<Tool>('select');
  readonly selection = new Signal<ReadonlySet<string>>(new Set());
  readonly camera = new Signal<Camera>({ x: -400, y: -300, zoom: 1 });
  readonly color = new Signal<Color>('ink');
  readonly filled = new Signal(false);
  readonly editing = new Signal<string | null>(null);
  /** Read out by screen readers. */
  readonly announcement = new Signal('');
  readonly isEmpty = new Signal(true);
  /** Changes with every document change, for UI that shows shape details. */
  readonly version = new Signal(0);
  /** Main-thread milliseconds of the last board draw. */
  lastDrawMs = 0;

  private readonly index = new Quadtree();
  private order: Shape[] | null = null;
  private rank = new Map<string, number>();
  private width = 0;
  private height = 0;
  private gesture: Gesture | null = null;
  private marquee: Box | null = null;
  private guides: { xs: number[]; ys: number[] } = { xs: [], ys: [] };
  private readonly pointers = new Map<number, Point>();
  private pinch: { distance: number; center: Point; camera: Camera } | null = null;
  private spaceHeld = false;
  private frame = 0;
  private boardStale = true;
  /** Until the person does something, keep the whole board in view as it arrives from the server. */
  private following = true;
  private readonly cursors = new Map<string, Point>();
  private readonly cleanup: (() => void)[] = [];
  private readonly boardCtx: CanvasRenderingContext2D;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  constructor(
    readonly session: Session,
    private readonly host: HTMLElement,
    private readonly boardCanvas: HTMLCanvasElement,
    private readonly overlayCanvas: HTMLCanvasElement,
  ) {
    this.boardCtx = boardCanvas.getContext('2d', { alpha: false })!;
    this.overlayCtx = overlayCanvas.getContext('2d')!;
    this.reindex(new Set(session.doc.ids()));
    this.listen();
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    for (const off of this.cleanup) off();
  }

  // Document

  get shapes(): Shape[] {
    if (!this.order) {
      this.order = this.session.doc.sorted().filter((s) => s.id !== BOARD_ID);
      this.rank = new Map(this.order.map((s, i) => [s.id, i]));
    }
    return this.order;
  }

  get selected(): Shape[] {
    return [...this.selection.get()].flatMap((id) => this.session.doc.get(id) ?? []);
  }

  select(ids: Iterable<string>): void {
    const next = new Set(ids);
    this.selection.set(next);
    this.session.setPresence({ selection: [...next].slice(0, 200) });
    this.invalidate(false);
    const [first] = next;
    if (next.size === 1) this.announcement.set(`${this.describe(this.session.doc.get(first!)!)} selected`);
    else if (next.size) this.announcement.set(`${next.size} shapes selected`);
  }

  describe(s: Shape): string {
    return s.text ? `${NAMES[s.type]} “${s.text.slice(0, 60)}”` : `${s.color} ${NAMES[s.type]}`;
  }

  setTool(tool: Tool): void {
    this.following = false;
    this.tool.set(tool);
    if (tool !== 'select' && tool !== 'hand') this.select([]);
    this.updateCursor();
  }

  /** Applies to the selection, and to whatever is drawn next. */
  setStyle(style: { color?: Color; filled?: boolean }): void {
    if (style.color) this.color.set(style.color);
    if (style.filled !== undefined) this.filled.set(style.filled);
    this.session.edit(this.selected.map((s) => ({ id: s.id, p: style })));
  }

  remove(): void {
    const shapes = this.selected;
    if (!shapes.length) return;
    this.select([]);
    this.session.edit(shapes.map((s) => ({ id: s.id, p: { deleted: true } })));
    this.announcement.set(shapes.length === 1 ? `${this.describe(shapes[0]!)} deleted` : `${shapes.length} shapes deleted`);
  }

  undo(): void {
    this.finishEditing();
    this.after(this.session.undo(), 'Undone');
  }

  redo(): void {
    this.finishEditing();
    this.after(this.session.redo(), 'Redone');
  }

  duplicate(): void {
    this.insert(this.selected, 24);
  }

  selectAll(): void {
    this.select(this.shapes.map((s) => s.id));
  }

  /** Moves the selection to the top or bottom of the stack, keeping its own order. */
  restack(to: 'front' | 'back'): void {
    const chosen = this.selection.get();
    const moving = this.shapes.filter((s) => chosen.has(s.id));
    const rest = this.shapes.filter((s) => !chosen.has(s.id));
    if (!moving.length || !rest.length) return;
    const edits: Edit[] = [];
    if (to === 'front') {
      let z = rest.at(-1)!.z;
      for (const s of moving) edits.push({ id: s.id, p: { z: (z = between(z, null)) } });
    } else {
      let z = rest[0]!.z;
      for (const s of moving.reverse()) edits.push({ id: s.id, p: { z: (z = between(null, z)) } });
    }
    this.session.edit(edits);
  }

  /** Steps through shapes in reading order, so the board can be explored without a pointer. */
  cycle(by: 1 | -1): void {
    const inOrder = [...this.shapes].sort((a, b) => a.pos[1] - b.pos[1] || a.pos[0] - b.pos[0]);
    if (!inOrder.length) return;
    const [current] = this.selection.get();
    const at = inOrder.findIndex((s) => s.id === current);
    const next = inOrder[at < 0 ? (by > 0 ? 0 : inOrder.length - 1) : (at + by + inOrder.length) % inOrder.length]!;
    this.select([next.id]);
    this.announcement.set(`${this.describe(next)}, ${inOrder.indexOf(next) + 1} of ${inOrder.length}`);
    this.reveal(boxOf(next));
  }

  /** Adds a shape in the middle of the view. The keyboard's way to draw. */
  addAtCenter(type: ShapeType): void {
    const c = centerOf(viewOf(this.camera.get(), this.width, this.height));
    if (type === 'arrow' || type === 'pen') {
      this.create('arrow', fromWorldPoints([c.x - 80, c.y, c.x + 80, c.y]));
    } else {
      const size = DEFAULT_SIZE[type] ?? naturalTextSize('');
      this.create(type, { pos: [c.x - size[0] / 2, c.y - size[1] / 2], size });
    }
    this.afterCreate(type);
  }

  // Text

  startEditing(id: string): void {
    const shape = this.session.doc.get(id);
    if (!shape || shape.type === 'pen' || shape.type === 'arrow') return;
    this.select([id]);
    this.session.begin();
    this.editing.set(id);
    this.invalidate();
  }

  editText(text: string): void {
    const shape = this.session.doc.get(this.editing.get() ?? '');
    if (!shape) return;
    const value = text.slice(0, LIMITS.text);
    const p: Partial<ShapeProps> = shape.type === 'text' ? { text: value, size: naturalTextSize(value) } : { text: value };
    this.session.edit([{ id: shape.id, p }]);
  }

  finishEditing(): void {
    const id = this.editing.get();
    if (!id) return;
    this.editing.set(null);
    const shape = this.session.doc.get(id);
    if (shape?.type === 'text' && !shape.text.trim()) {
      this.select([]);
      this.session.edit([{ id, p: { deleted: true } }]);
    }
    this.session.commit();
    this.invalidate();
  }

  // View

  setCamera(camera: Camera): void {
    this.camera.set(camera);
    this.invalidate();
  }

  zoomBy(factor: number, at: Point = { x: this.width / 2, y: this.height / 2 }): void {
    const c = this.camera.get();
    this.setCamera(zoomAt(c, at, c.zoom * factor));
  }

  resetZoom(): void {
    this.setCamera(zoomAt(this.camera.get(), { x: this.width / 2, y: this.height / 2 }, 1));
  }

  zoomToFit(): void {
    const all = union(this.shapes.map(boxOf));
    this.setCamera(all ? fit(all, this.width, this.height) : { x: -this.width / 2, y: -this.height / 2, zoom: 1 });
  }

  private reveal(box: Box): void {
    const c = this.camera.get();
    if (contains(viewOf(c, this.width, this.height), box)) return;
    const center = centerOf(box);
    this.setCamera({ ...c, x: center.x - this.width / 2 / c.zoom, y: center.y - this.height / 2 / c.zoom });
  }

  // Creating

  private create(type: ShapeType, geometry: Partial<ShapeProps>): string {
    const id = randomId();
    const z = between(this.shapes.at(-1)?.z ?? null, null);
    const color = type === 'note' && this.color.get() === 'ink' ? 'yellow' : this.color.get();
    this.session.edit([{ id, p: { type, z, color, filled: this.filled.get(), ...geometry } }]);
    return id;
  }

  private afterCreate(type: ShapeType): void {
    const shape = this.shapes.at(-1)!;
    this.tool.set('select');
    this.updateCursor();
    this.select([shape.id]);
    this.announcement.set(`${this.describe(shape)} added`);
    if (type === 'text' || type === 'note') this.startEditing(shape.id);
  }

  private insert(shapes: readonly Omit<Shape, 'id'>[], offset: number): void {
    if (!shapes.length) return;
    let z = this.shapes.at(-1)?.z ?? null;
    const edits = shapes.map(({ type, pos, size, pts, text, color, filled }) => ({
      id: randomId(),
      p: { type, size, pts, text, color, filled, pos: [pos[0] + offset, pos[1] + offset] as const, z: (z = between(z, null)) },
    }));
    this.session.edit(edits);
    this.select(edits.map((e) => e.id));
  }

  // Pointer

  private point(e: { clientX: number; clientY: number }): Point {
    const box = this.host.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  private shapeAt(p: Point): Shape | null {
    const slack = 6 / this.camera.get().zoom;
    void this.shapes; // Makes sure ranks are current.
    const candidates = this.index
      .query(grow({ ...p, w: 0, h: 0 }, slack))
      .sort((a, b) => this.rank.get(b)! - this.rank.get(a)!);
    for (const id of candidates) {
      const shape = this.session.doc.get(id)!;
      if (hits(shape, p, slack)) return shape;
    }
    return null;
  }

  private handleAt(screen: Point): Handle | null {
    const handles = handlesOf(this.selected, this.selectionBox(), this.camera.get());
    const reach = HANDLE;
    return handles.find(([, p]) => Math.abs(p.x - screen.x) <= reach && Math.abs(p.y - screen.y) <= reach)?.[0] ?? null;
  }

  private selectionBox(): Box | null {
    return union(this.selected.map(boxOf));
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.target instanceof HTMLTextAreaElement) return;
    this.following = false;
    this.finishEditing();
    const screen = this.point(e);
    this.pointers.set(e.pointerId, screen);
    this.host.setPointerCapture(e.pointerId);
    if (this.pointers.size === 2) return this.startPinch();
    if (this.pointers.size > 2) return;

    const camera = this.camera.get();
    const world = toWorld(camera, screen);
    const tool = this.tool.get();
    if (e.button === 1 || tool === 'hand' || this.spaceHeld) {
      e.preventDefault();
      this.gesture = { kind: 'pan', from: screen, camera };
    } else if (e.button !== 0) {
      return;
    } else if (tool === 'select') {
      const handle = this.handleAt(screen);
      if (handle) {
        this.session.begin();
        this.gesture = { kind: 'resize', handle, start: this.selected, box: this.selectionBox()! };
      } else {
        this.gesture = { kind: 'press', from: screen, id: this.shapeAt(world)?.id ?? null, additive: e.shiftKey };
      }
    } else if (tool === 'pen') {
      this.session.begin();
      const id = this.create('pen', fromWorldPoints([world.x, world.y]));
      this.gesture = { kind: 'draw', id, points: [world.x, world.y] };
    } else {
      this.session.begin();
      this.gesture = { kind: 'create', type: tool, from: screen, id: null };
    }
    this.updateCursor();
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const screen = this.point(e);
    const world = toWorld(this.camera.get(), screen);
    if (e.pointerType !== 'touch') this.session.setPresence({ cursor: [Math.round(world.x), Math.round(world.y)] });
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, screen);
    if (this.pinch) return this.movePinch();
    const g = this.gesture;
    if (!g) return this.updateCursor(screen);

    switch (g.kind) {
      case 'pan':
        this.setCamera({
          ...g.camera,
          x: g.camera.x - (screen.x - g.from.x) / g.camera.zoom,
          y: g.camera.y - (screen.y - g.from.y) / g.camera.zoom,
        });
        break;
      case 'press':
        if (Math.hypot(screen.x - g.from.x, screen.y - g.from.y) > SLOP) {
          this.startDrag(g);
          this.onPointerMove(e);
        }
        break;
      case 'move':
        this.move(g, world, e.altKey);
        break;
      case 'resize':
        this.resize(g, world, e.shiftKey);
        break;
      case 'marquee': {
        this.marquee = boxFrom(g.from, world);
        const inside = this.index.query(this.marquee).filter((id) => contains(this.marquee!, boxOf(this.session.doc.get(id)!)));
        this.selection.set(new Set([...g.base, ...inside]));
        this.invalidate(false);
        break;
      }
      case 'create':
        this.stretch(g, screen, e.shiftKey);
        break;
      case 'draw':
        // Coalesced events carry the points the browser skipped between frames.
        for (const event of e.getCoalescedEvents?.() ?? [e]) {
          const p = toWorld(this.camera.get(), this.point(event));
          if (g.points.length < LIMITS.points) g.points.push(p.x, p.y);
        }
        this.session.edit([{ id: g.id, p: fromWorldPoints(g.points) }]);
        break;
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      return;
    }
    const g = this.gesture;
    this.gesture = null;
    this.marquee = null;
    this.guides = { xs: [], ys: [] };
    switch (g?.kind) {
      case 'press':
        this.click(g);
        break;
      case 'marquee':
        this.select(this.selection.get());
        break;
      case 'draw':
        this.session.edit([{ id: g.id, p: fromWorldPoints(simplify(g.points, 0.6 / this.camera.get().zoom)) }]);
        this.session.commit();
        break;
      case 'create': {
        if (!g.id) this.stamp(g);
        this.afterCreateInGesture(g.type);
        break;
      }
      case 'move':
      case 'resize':
        this.session.commit();
        break;
    }
    this.updateCursor();
    this.invalidate(false);
  };

  private afterCreateInGesture(type: ShapeType): void {
    this.session.commit();
    this.afterCreate(type);
  }

  private click({ id, additive }: Extract<Gesture, { kind: 'press' }>): void {
    if (!id) return additive ? undefined : this.select([]);
    if (!additive) return this.select([id]);
    const next = new Set(this.selection.get());
    if (!next.delete(id)) next.add(id);
    this.select(next);
  }

  private startDrag({ from, id, additive }: Extract<Gesture, { kind: 'press' }>): void {
    const world = toWorld(this.camera.get(), from);
    if (!id) {
      const base = additive ? this.selection.get() : new Set<string>();
      this.gesture = { kind: 'marquee', from: world, base };
      return;
    }
    if (!this.selection.get().has(id)) this.select(additive ? [...this.selection.get(), id] : [id]);
    const start = this.selected;
    const moving = this.selection.get();
    const others = this.index
      .query(viewOf(this.camera.get(), this.width, this.height))
      .filter((other) => !moving.has(other))
      .slice(0, 200)
      .map((other) => boxOf(this.session.doc.get(other)!));
    this.session.begin();
    this.gesture = { kind: 'move', from: world, start, box: this.selectionBox()!, others };
  }

  private move(g: Extract<Gesture, { kind: 'move' }>, to: Point, free: boolean): void {
    let dx = to.x - g.from.x;
    let dy = to.y - g.from.y;
    this.guides = { xs: [], ys: [] };
    if (!free) {
      const s = snap({ ...g.box, x: g.box.x + dx, y: g.box.y + dy }, g.others, 6 / this.camera.get().zoom);
      dx += s.dx;
      dy += s.dy;
      this.guides = s;
    }
    this.session.edit(g.start.map((s) => ({ id: s.id, p: { pos: [round(s.pos[0] + dx), round(s.pos[1] + dy)] } })));
  }

  private resize(g: Extract<Gesture, { kind: 'resize' }>, to: Point, keepRatio: boolean): void {
    if (g.handle === 'start' || g.handle === 'end') {
      const arrow = g.start[0]!;
      const p = worldPoints(arrow);
      const at = g.handle === 'start' ? 0 : 2;
      p[at] = to.x;
      p[at + 1] = to.y;
      this.session.edit([{ id: arrow.id, p: fromWorldPoints(p) }]);
      return;
    }
    const { box } = g;
    const west = g.handle.includes('w');
    const north = g.handle.includes('n');
    const anchor = { x: west ? box.x + box.w : box.x, y: north ? box.y + box.h : box.y };
    // Dragging past the opposite corner stops at a sliver instead of flipping.
    let sx = box.w ? Math.max(8 / box.w, (west ? anchor.x - to.x : to.x - anchor.x) / box.w) : 1;
    let sy = box.h ? Math.max(8 / box.h, (north ? anchor.y - to.y : to.y - anchor.y) / box.h) : 1;
    if (keepRatio) sx = sy = Math.max(sx, sy);
    this.session.edit(
      g.start.map((s) => ({
        id: s.id,
        p: {
          pos: [round(anchor.x + (s.pos[0] - anchor.x) * sx), round(anchor.y + (s.pos[1] - anchor.y) * sy)] as const,
          size: [round(s.size[0] * sx), round(s.size[1] * sy)] as const,
        },
      })),
    );
  }

  /** Dragging out a new shape. */
  private stretch(g: Extract<Gesture, { kind: 'create' }>, screen: Point, square: boolean): void {
    if (!g.id && Math.hypot(screen.x - g.from.x, screen.y - g.from.y) <= SLOP) return;
    const camera = this.camera.get();
    const from = toWorld(camera, g.from);
    let to = toWorld(camera, screen);
    if (square && g.type !== 'arrow') {
      const side = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
      to = { x: from.x + Math.sign(to.x - from.x) * side, y: from.y + Math.sign(to.y - from.y) * side };
    }
    const box = boxFrom(from, to);
    const geometry: Partial<ShapeProps> =
      g.type === 'arrow'
        ? fromWorldPoints([from.x, from.y, to.x, to.y])
        : { pos: [round(box.x), round(box.y)], size: [round(box.w), round(box.h)] };
    if (g.id) this.session.edit([{ id: g.id, p: geometry }]);
    else g.id = this.create(g.type, geometry);
  }

  /** A click with a shape tool places one at its default size. */
  private stamp(g: Extract<Gesture, { kind: 'create' }>): void {
    const p = toWorld(this.camera.get(), g.from);
    if (g.type === 'arrow') this.create('arrow', fromWorldPoints([p.x, p.y, p.x + 160, p.y]));
    else if (g.type === 'text') this.create('text', { pos: [round(p.x), round(p.y - 16)], size: naturalTextSize('') });
    else {
      const [w, h] = DEFAULT_SIZE[g.type]!;
      this.create(g.type, { pos: [round(p.x - w / 2), round(p.y - h / 2)], size: [w, h] });
    }
  }

  private cancelGesture(): void {
    this.gesture = null;
    this.marquee = null;
    this.guides = { xs: [], ys: [] };
    this.after(this.session.abort(), '');
  }

  private startPinch(): void {
    // The first finger may have begun drawing before the second one landed.
    this.cancelGesture();
    const [a, b] = [...this.pointers.values()] as [Point, Point];
    this.pinch = {
      distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      camera: this.camera.get(),
    };
  }

  private movePinch(): void {
    const { distance, center, camera } = this.pinch!;
    const [a, b] = [...this.pointers.values()] as [Point, Point];
    const now = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const zoomed = zoomAt(camera, center, (camera.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / distance);
    this.setCamera({ ...zoomed, x: zoomed.x - (now.x - center.x) / zoomed.zoom, y: zoomed.y - (now.y - center.y) / zoomed.zoom });
  }

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.following = false;
    // Trackpads report a pinch as a wheel event with ctrlKey set.
    if (e.ctrlKey || e.metaKey) {
      const step = Math.max(-50, Math.min(50, e.deltaMode ? e.deltaY * 16 : e.deltaY));
      return this.zoomBy(Math.exp(-step * 0.01), this.point(e));
    }
    const c = this.camera.get();
    const unit = e.deltaMode ? 24 : 1;
    const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
    this.setCamera({ ...c, x: c.x + (dx * unit) / c.zoom, y: c.y + (dy * unit) / c.zoom });
  };

  // Keyboard

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.target !== this.host) return;
    this.following = false;
    const command = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const act = (run: () => void) => {
      e.preventDefault();
      run();
    };
    if (command) {
      if (key === 'z') act(() => (e.shiftKey ? this.redo() : this.undo()));
      else if (key === 'y') act(() => this.redo());
      else if (key === 'a') act(() => this.selectAll());
      else if (key === 'd') act(() => this.duplicate());
      return;
    }
    if (e.altKey) return;
    const arrows: Record<string, [number, number]> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
    const arrow = arrows[key];
    if (arrow) return act(() => this.nudge(arrow, e.shiftKey ? 10 : 1));
    const tool = TOOL_KEYS[key];
    if (tool && !e.shiftKey) return act(() => this.setTool(tool));
    switch (key) {
      case ' ':
        return act(() => {
          this.spaceHeld = true;
          this.updateCursor();
        });
      case 'enter':
        return act(() => {
          const current = this.tool.get();
          const [only, second] = this.selected;
          if (current !== 'select' && current !== 'hand') this.addAtCenter(current);
          else if (only && !second) this.startEditing(only.id);
        });
      case 'escape':
        return act(() => {
          if (this.gesture) this.cancelGesture();
          else if (this.tool.get() !== 'select') this.setTool('select');
          else this.select([]);
          this.invalidate();
        });
      case 'delete':
      case 'backspace':
        return act(() => this.remove());
      case 'pagedown':
        return act(() => this.cycle(1));
      case 'pageup':
        return act(() => this.cycle(-1));
      case ']':
        return act(() => this.restack('front'));
      case '[':
        return act(() => this.restack('back'));
      case '+':
      case '=':
        return act(() => this.zoomBy(1.25));
      case '-':
        return act(() => this.zoomBy(0.8));
      case '0':
        return act(() => this.resetZoom());
      case '1':
        return act(() => this.zoomToFit());
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (e.key !== ' ') return;
    this.spaceHeld = false;
    this.updateCursor();
  };

  /** Arrow keys move the selection, or the view when nothing is selected. */
  private nudge([x, y]: [number, number], by: number): void {
    const shapes = this.selected;
    if (shapes.length) {
      this.session.edit(shapes.map((s) => ({ id: s.id, p: { pos: [s.pos[0] + x * by, s.pos[1] + y * by] } })));
      return;
    }
    const c = this.camera.get();
    this.setCamera({ ...c, x: c.x + (x * 60) / c.zoom, y: c.y + (y * 60) / c.zoom });
  }

  private readonly onCopy = (e: ClipboardEvent): void => {
    const shapes = this.selected;
    if (document.activeElement !== this.host || !shapes.length || !e.clipboardData) return;
    e.preventDefault();
    e.clipboardData.setData(CLIPBOARD, JSON.stringify(shapes));
    e.clipboardData.setData('text/plain', shapes.map((s) => s.text).filter(Boolean).join('\n'));
    if (e.type === 'cut') this.remove();
  };

  private readonly onPaste = (e: ClipboardEvent): void => {
    if (document.activeElement !== this.host || !e.clipboardData) return;
    e.preventDefault();
    const own = e.clipboardData.getData(CLIPBOARD);
    if (own) {
      try {
        return this.insert(JSON.parse(own) as Shape[], 24);
      } catch {
        // Not ours after all; treat it as text.
      }
    }
    const text = e.clipboardData.getData('text/plain').trim().slice(0, LIMITS.text);
    if (!text) return;
    const c = centerOf(viewOf(this.camera.get(), this.width, this.height));
    const size = naturalTextSize(text);
    this.select([this.create('text', { text, size, pos: [round(c.x - size[0] / 2), round(c.y - size[1] / 2)] })]);
  };

  // Wiring and drawing

  private listen(): void {
    const { host } = this;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      host.addEventListener(type, fn, options);
      this.cleanup.push(() => host.removeEventListener(type, fn, options));
    };
    on('pointerdown', this.onPointerDown);
    on('pointermove', this.onPointerMove);
    on('pointerup', this.onPointerUp);
    on('pointercancel', this.onPointerUp);
    on('pointerleave', () => this.session.setPresence({ cursor: null }));
    on('wheel', this.onWheel, { passive: false });
    on('keydown', this.onKeyDown);
    on('keyup', this.onKeyUp);
    on('blur', () => (this.spaceHeld = false));
    on('dblclick', (e) => {
      if (this.tool.get() !== 'select' || e.target instanceof HTMLTextAreaElement) return;
      const shape = this.shapeAt(toWorld(this.camera.get(), this.point(e)));
      if (shape) this.startEditing(shape.id);
    });
    for (const [type, fn] of [['copy', this.onCopy], ['cut', this.onCopy], ['paste', this.onPaste]] as const) {
      document.addEventListener(type, fn);
      this.cleanup.push(() => document.removeEventListener(type, fn));
    }

    const observer = new ResizeObserver(([entry]) => {
      this.width = entry!.contentRect.width;
      this.height = entry!.contentRect.height;
      if (this.following) this.zoomToFit();
      this.invalidate();
    });
    observer.observe(host);
    this.cleanup.push(
      () => observer.disconnect(),
      theme.subscribe(() => this.invalidate()),
      this.session.onChange((ids) => this.reindex(ids)),
      this.session.peers.subscribe(() => this.invalidate(false)),
    );
    // Canvas text drawn before the webfont arrives uses the fallback; draw again once it's here.
    void document.fonts?.load(`500 20px "Alegreya Sans"`).then(() => this.invalidate());
  }

  private reindex(ids: ReadonlySet<string>): void {
    let lost = false;
    for (const id of ids) {
      const shape = id === BOARD_ID ? undefined : this.session.doc.get(id);
      if (shape) this.index.set(id, boxOf(shape));
      else {
        this.index.delete(id);
        lost ||= this.selection.get().has(id);
      }
    }
    this.order = null;
    if (lost) this.select([...this.selection.get()].filter((id) => this.session.doc.get(id)));
    const editing = this.editing.get();
    if (editing && !this.session.doc.get(editing)) this.finishEditing();
    if (this.following && this.width) this.zoomToFit();
    this.isEmpty.set(this.index.size === 0);
    this.version.set(this.version.get() + 1);
    this.invalidate();
  }

  private after(changed: ReadonlySet<string>, message: string): void {
    if (!changed.size) return;
    this.select([...changed].filter((id) => id !== BOARD_ID && this.session.doc.get(id)));
    if (message) this.announcement.set(message);
  }

  private updateCursor(at?: Point): void {
    const tool = this.tool.get();
    let cursor = 'crosshair';
    if (this.gesture?.kind === 'pan') cursor = 'grabbing';
    else if (this.spaceHeld || tool === 'hand') cursor = 'grab';
    else if (tool === 'select') {
      const handle = at && this.handleAt(at);
      if (handle) cursor = handle === 'nw' || handle === 'se' ? 'nwse-resize' : handle === 'ne' || handle === 'sw' ? 'nesw-resize' : 'move';
      else cursor = at && this.shapeAt(toWorld(this.camera.get(), at)) ? 'move' : 'default';
    }
    this.host.style.cursor = cursor;
  }

  /** `board: false` redraws only the overlay, which is all that moving a cursor needs. */
  private invalidate(board = true): void {
    this.boardStale ||= board;
    this.frame ||= requestAnimationFrame(this.draw);
  }

  private readonly draw = (): void => {
    this.frame = 0;
    const { width, height } = this;
    if (!width || !height) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const camera = this.camera.get();
    const palette = PALETTES[theme.get()];
    for (const canvas of [this.boardCanvas, this.overlayCanvas]) {
      const [w, h] = [Math.round(width * dpr), Math.round(height * dpr)];
      if (canvas.width === w && canvas.height === h) continue;
      canvas.width = w;
      canvas.height = h;
      this.boardStale = true;
    }
    if (this.boardStale) {
      this.boardStale = false;
      const started = performance.now();
      drawBoard({ ctx: this.boardCtx, width, height, dpr, camera, palette }, this.visible(), this.editing.get());
      this.lastDrawMs = performance.now() - started;
    }
    const overlay: Overlay = {
      selected: this.editing.get() ? [] : this.selected,
      selectionBox: this.editing.get() ? null : this.selectionBox(),
      marquee: this.marquee,
      guides: this.guides,
      peers: this.peerOverlay(),
    };
    drawOverlay({ ctx: this.overlayCtx, width, height, dpr, camera, palette }, overlay, theme.get() === 'dark');
  };

  /** Shapes on screen, bottom to top. */
  private visible(): Shape[] {
    const all = this.shapes;
    const ids = this.index.query(grow(viewOf(this.camera.get(), this.width, this.height), 10));
    // When most of the board is showing, filtering the sorted list beats sorting the matches.
    if (ids.length > all.length / 2) {
      const shown = new Set(ids);
      return all.filter((s) => shown.has(s.id));
    }
    return ids.sort((a, b) => this.rank.get(a)! - this.rank.get(b)!).map((id) => this.session.doc.get(id)!);
  }

  /** Positions arrive about 25 times a second; easing towards them hides the steps. */
  private peerOverlay(): Overlay['peers'] {
    const peers = [...this.session.peers.get().values()];
    for (const id of this.cursors.keys()) if (!this.session.peers.get().get(id)?.cursor) this.cursors.delete(id);
    return peers.map((peer) => {
      const boxes = peer.selection.flatMap((id) => {
        const shape = this.session.doc.get(id);
        return shape ? [boxOf(shape)] : [];
      });
      if (!peer.cursor) return { peer, boxes, at: null };
      const target = { x: peer.cursor[0], y: peer.cursor[1] };
      const from = this.cursors.get(peer.id) ?? target;
      const near = Math.hypot(target.x - from.x, target.y - from.y) * this.camera.get().zoom < 0.5;
      const at = near || this.reducedMotion.matches ? target : { x: from.x + (target.x - from.x) * 0.35, y: from.y + (target.y - from.y) * 0.35 };
      this.cursors.set(peer.id, at);
      if (at !== target) this.invalidate(false);
      return { peer, boxes, at };
    });
  }
}

const round = (n: number): number => Math.round(n * 10) / 10;

