export const SHAPE_TYPES = ['rect', 'ellipse', 'note', 'text', 'arrow', 'pen'] as const;
export type ShapeType = (typeof SHAPE_TYPES)[number];

export const COLORS = ['ink', 'blue', 'magenta', 'green', 'orange', 'yellow'] as const;
export type Color = (typeof COLORS)[number];

/**
 * Every property is its own last-writer-wins register. Position and size are pairs because
 * half of someone's move is never what anyone wanted; they are separate from each other so
 * one person can move a shape while another resizes it.
 */
export interface ShapeProps {
  type: ShapeType;
  pos: readonly [x: number, y: number];
  size: readonly [w: number, h: number];
  /** Pen and arrow points as x, y, x, y... relative to `pos`, at the size they were drawn. */
  pts: readonly number[];
  text: string;
  color: Color;
  filled: boolean;
  /** Fractional index, see order.ts. */
  z: string;
  /** A tombstone rather than a removal, so undo can bring a shape back. */
  deleted: boolean;
}

export type PropKey = keyof ShapeProps;

export interface Shape extends ShapeProps {
  id: string;
}

export const DEFAULT_PROPS: ShapeProps = {
  type: 'rect',
  pos: [0, 0],
  size: [0, 0],
  pts: [],
  text: '',
  color: 'ink',
  filled: false,
  z: 'V',
  deleted: false,
};

/** Reserved id whose `text` is the board's name, so renames sync like any other edit. */
export const BOARD_ID = '$board';

export const LIMITS = { text: 2000, points: 4000, coordinate: 1e6, z: 200 } as const;

const isNumber = (v: unknown): v is number => typeof v === 'number' && Math.abs(v) <= LIMITS.coordinate;
const isPair = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(isNumber);

const CHECKS: Record<PropKey, (v: unknown) => boolean> = {
  type: (v) => SHAPE_TYPES.includes(v as ShapeType),
  pos: isPair,
  size: (v) => isPair(v) && (v as number[]).every((n) => n >= 0),
  pts: (v) => Array.isArray(v) && v.length % 2 === 0 && v.length <= LIMITS.points && v.every(isNumber),
  text: (v) => typeof v === 'string' && v.length <= LIMITS.text,
  color: (v) => COLORS.includes(v as Color),
  filled: (v) => typeof v === 'boolean',
  z: (v) => typeof v === 'string' && v.length > 0 && v.length <= LIMITS.z && /^[0-9A-Za-z]+$/.test(v),
  deleted: (v) => typeof v === 'boolean',
};

export function isValidProp(key: string, value: unknown): boolean {
  return Object.hasOwn(CHECKS, key) && CHECKS[key as PropKey](value);
}
