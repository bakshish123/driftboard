import { compareKeys } from './order.ts';
import { DEFAULT_PROPS, type PropKey, type Shape, type ShapeProps } from './shape.ts';

/** Lamport timestamp. The client id breaks ties, so any two writes have the same order everywhere. */
export type Clock = readonly [counter: number, client: string];

export interface Register<T = unknown> {
  v: T;
  c: Clock;
}

export type Registers = Partial<Record<PropKey, Register>>;

/** Writes to one shape that share a timestamp. This is what travels and what gets stored. */
export interface Patch {
  id: string;
  c: Clock;
  p: Partial<ShapeProps>;
}

export function isNewer(a: Clock, b: Clock): boolean {
  return a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1];
}

export interface Change {
  id: string;
  keys: PropKey[];
}

/**
 * The board as a conflict-free replicated data type: a map of shapes, each a map of
 * last-writer-wins registers.
 *
 * `merge` is commutative, associative and idempotent. Peers that have seen the same patches
 * hold the same board no matter the order or how often they arrived, which is what lets
 * reconnecting, retrying and multi-tab sync all be "just send it again".
 */
export class Doc {
  private readonly shapes = new Map<string, Registers>();
  /** Assembled shapes, rebuilt only after a change so unchanged ones keep their identity. */
  private readonly views = new Map<string, Shape>();
  private counter = 0;

  constructor(readonly client: string) {}

  get size(): number {
    return this.shapes.size;
  }

  get clock(): number {
    return this.counter;
  }

  ids(): IterableIterator<string> {
    return this.shapes.keys();
  }

  registers(id: string): Registers | undefined {
    return this.shapes.get(id);
  }

  /** Applies a local edit and returns it as a patch. */
  write(id: string, p: Partial<ShapeProps>): Patch {
    const patch: Patch = { id, c: [this.counter + 1, this.client], p };
    this.merge(patch);
    return patch;
  }

  /** Applies a patch from anywhere. Returns the properties that actually changed. */
  merge(patch: Patch): Change {
    // Staying ahead of everything seen makes the next local write win over it.
    this.counter = Math.max(this.counter, patch.c[0]);
    let registers = this.shapes.get(patch.id);
    if (!registers) this.shapes.set(patch.id, (registers = {}));
    const keys: PropKey[] = [];
    for (const key of Object.keys(patch.p) as PropKey[]) {
      const current = registers[key];
      if (current && !isNewer(patch.c, current.c)) continue;
      registers[key] = { v: patch.p[key], c: patch.c };
      keys.push(key);
    }
    if (keys.length) this.views.delete(patch.id);
    return { id: patch.id, keys };
  }

  /** The shape as plain values, or undefined if it is unknown or deleted. */
  get(id: string): Shape | undefined {
    const registers = this.shapes.get(id);
    // A later edit can overtake the creating patch; wait for the type before showing anything.
    if (!registers?.type || registers.deleted?.v) return undefined;
    let view = this.views.get(id);
    if (!view) {
      const props: Record<string, unknown> = { ...DEFAULT_PROPS, id };
      for (const key in registers) props[key] = registers[key as PropKey]!.v;
      this.views.set(id, (view = props as unknown as Shape));
    }
    return view;
  }

  /** Visible shapes, bottom to top. The id breaks ties so everyone stacks them alike. */
  sorted(): Shape[] {
    const all: Shape[] = [];
    for (const id of this.shapes.keys()) {
      const shape = this.get(id);
      if (shape) all.push(shape);
    }
    return all.sort((a, b) => compareKeys(a.z, b.z) || compareKeys(a.id, b.id));
  }
}

/** Turns registers back into patches, one per timestamp. Limited to `keys` when given. */
export function toPatches(id: string, registers: Registers, keys?: Iterable<PropKey>): Patch[] {
  const byClock = new Map<string, Patch>();
  for (const key of keys ?? (Object.keys(registers) as PropKey[])) {
    const register = registers[key];
    if (!register) continue;
    const stamp = register.c.join(':');
    let patch = byClock.get(stamp);
    if (!patch) byClock.set(stamp, (patch = { id, c: register.c, p: {} }));
    (patch.p as Record<string, unknown>)[key] = register.v;
  }
  return [...byClock.values()];
}
