import { DEFAULT_PROPS, type Doc, type PropKey, type ShapeProps } from '@driftboard/core';

export interface Edit {
  id: string;
  p: Partial<ShapeProps>;
}

type Entry = Map<string, Partial<ShapeProps>>;

const LIMIT = 200;

/**
 * Undo for one person on a shared board.
 *
 * An entry holds the values a gesture replaced. Undoing writes them back as new edits, but
 * only where the current value is still ours: if someone has changed that property since,
 * their work stays.
 */
export class History {
  private readonly past: Entry[] = [];
  private future: Entry[] = [];
  private open: Entry | null = null;

  constructor(private readonly doc: Doc) {}

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }

  clear(): void {
    this.past.length = 0;
    this.future = [];
    this.open = null;
  }

  /** Everything recorded until `commit` undoes as one step. */
  begin(): void {
    this.commit();
    this.open = new Map();
  }

  commit(): void {
    if (this.open?.size) this.past.push(this.open);
    if (this.past.length > LIMIT) this.past.shift();
    this.open = null;
  }

  /** Edits that put back whatever the open gesture has changed so far. */
  abort(): Edit[] {
    const entry = this.open;
    this.open = null;
    return entry ? this.reverse([entry], []) : [];
  }

  /** Call before applying `edits`. */
  record(edits: readonly Edit[]): void {
    const alone = !this.open;
    this.open ??= new Map();
    for (const { id, p } of edits) this.remember(this.open, id, Object.keys(p) as PropKey[]);
    this.future = [];
    if (alone) this.commit();
  }

  undo(): Edit[] {
    this.commit();
    return this.reverse(this.past, this.future);
  }

  redo(): Edit[] {
    this.commit();
    return this.reverse(this.future, this.past);
  }

  private reverse(from: Entry[], to: Entry[]): Edit[] {
    // Skips entries that others have entirely overwritten, so one key press always does something.
    for (let entry = from.pop(); entry; entry = from.pop()) {
      const edits: Edit[] = [];
      const inverse: Entry = new Map();
      for (const [id, before] of entry) {
        const registers = this.doc.registers(id);
        const keys = (Object.keys(before) as PropKey[]).filter((k) => {
          const register = registers?.[k];
          return !register || register.c[1] === this.doc.client;
        });
        if (!keys.length) continue;
        this.remember(inverse, id, keys);
        edits.push({ id, p: Object.fromEntries(keys.map((k) => [k, before[k]])) });
      }
      if (!edits.length) continue;
      to.push(inverse);
      return edits;
    }
    return [];
  }

  private remember(entry: Entry, id: string, keys: PropKey[]): void {
    const registers = this.doc.registers(id);
    if (!registers?.type) {
      // Undoing a creation is a deletion.
      if (!entry.has(id)) entry.set(id, { deleted: true });
      return;
    }
    let before = entry.get(id);
    if (before?.deleted && !registers.deleted?.v && !keys.includes('deleted')) return; // Created in this same entry.
    if (!before) entry.set(id, (before = {}));
    for (const key of keys) {
      if (!(key in before)) (before as Record<string, unknown>)[key] = registers[key]?.v ?? DEFAULT_PROPS[key];
    }
  }
}
