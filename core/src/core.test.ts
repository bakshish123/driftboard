import { describe, expect, it } from 'vitest';
import { between, compareKeys, Doc, isPatch, parseClientMessage, toPatches, type Patch } from './index.ts';

/** Deterministic random numbers, so a failure can be replayed from its seed. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let z = Math.imul(a ^ (a >>> 15), 1 | a);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

const state = (doc: Doc) =>
  Object.fromEntries([...doc.ids()].sort().map((id) => [id, doc.registers(id)]));

describe('Doc', () => {
  it('converges for any delivery order, with repeats and losses made up later', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const random = rng(seed);
      const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)]!;
      const docs = ['a', 'b', 'c'].map((c) => new Doc(c));
      const log: Patch[] = [];
      for (let i = 0; i < 60; i++) {
        const doc = pick(docs);
        if (random() < 0.4 && log.length) doc.merge(pick(log)); // Partial, repeated, out-of-order delivery.
        else {
          const id = `s${Math.floor(random() * 5)}`;
          const edits = [
            { type: 'rect', pos: [random(), 0] },
            { pos: [random(), random()] },
            { size: [random(), 1] },
            { text: String(random()) },
            { deleted: random() < 0.5 },
          ] as Patch['p'][];
          log.push(doc.write(id, pick(edits)));
        }
      }
      for (const doc of docs) {
        for (const patch of [...log].sort(() => random() - 0.5)) doc.merge(patch);
      }
      expect(state(docs[1]!), `seed ${seed}`).toEqual(state(docs[0]!));
      expect(state(docs[2]!), `seed ${seed}`).toEqual(state(docs[0]!));
    }
  });

  it('keeps both edits when two people change different things', () => {
    const [a, b] = [new Doc('a'), new Doc('b')];
    b.merge(a.write('s', { type: 'rect', pos: [0, 0], color: 'ink' }));
    const move = a.write('s', { pos: [50, 50] });
    const paint = b.write('s', { color: 'blue' });
    a.merge(paint);
    b.merge(move);
    expect(a.get('s')).toMatchObject({ pos: [50, 50], color: 'blue' });
    expect(b.get('s')).toEqual(a.get('s'));
  });

  it('lets a write that saw the other one win, whatever the client ids', () => {
    const [a, z] = [new Doc('a'), new Doc('z')];
    a.merge(z.write('s', { text: 'first' }));
    z.merge(a.write('s', { text: 'second' }));
    expect(z.registers('s')!.text!.v).toBe('second');
  });

  it('does not show a shape whose creation has not arrived, or resurrect a deleted one', () => {
    const doc = new Doc('a');
    doc.merge({ id: 's', c: [2, 'b'], p: { pos: [1, 1] } });
    expect(doc.get('s')).toBeUndefined();
    doc.merge({ id: 's', c: [1, 'b'], p: { type: 'note', pos: [0, 0] } });
    expect(doc.get('s')).toMatchObject({ type: 'note', pos: [1, 1] });
    doc.write('s', { deleted: true });
    doc.write('s', { text: 'late edit' });
    expect(doc.get('s')).toBeUndefined();
  });

  it('rebuilds the same state from toPatches', () => {
    const doc = new Doc('a');
    doc.write('s', { type: 'rect', pos: [1, 2], size: [3, 4] });
    doc.write('s', { pos: [9, 9] });
    const patches = toPatches('s', doc.registers('s')!);
    expect(patches).toHaveLength(2);
    const copy = new Doc('b');
    patches.reverse().forEach((p) => copy.merge(p));
    expect(state(copy)).toEqual(state(doc));
  });
});

describe('between', () => {
  it('always finds a key strictly inside, however often a gap is split', () => {
    const random = rng(42);
    const keys = [between(null, null)];
    for (let i = 0; i < 3000; i++) {
      const at = Math.floor(random() * (keys.length + 1));
      const key = between(keys[at - 1] ?? null, keys[at] ?? null);
      expect(key.endsWith('0')).toBe(false);
      keys.splice(at, 0, key);
    }
    expect([...keys].sort(compareKeys)).toEqual(keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('stays short when always adding on top or at the bottom', () => {
    let top = between(null, null);
    let bottom = top;
    for (let i = 0; i < 20_000; i++) {
      const [above, below] = [between(top, null), between(null, bottom)];
      expect(above > top && below < bottom).toBe(true);
      [top, bottom] = [above, below];
    }
    expect([top.length, bottom.length]).toEqual([4, 4]);
  });

  it('refuses an impossible gap', () => {
    expect(() => between('b', 'a')).toThrow();
    expect(() => between('a', 'a')).toThrow();
  });
});

describe('untrusted input', () => {
  const good = { id: 's', c: [5, 'abc'], p: { pos: [1, 2] } };
  it.each([
    ['unknown property', { ...good, p: { __proto__x: 1 } }],
    ['inherited name', { ...good, p: { constructor: 1 } }],
    ['wrong type', { ...good, p: { pos: ['1', 2] } }],
    ['negative size', { ...good, p: { size: [-1, 2] } }],
    ['no properties', { ...good, p: {} }],
    ['clock far in the future', { ...good, c: [9e15, 'abc'] }],
    ['fractional clock', { ...good, c: [1.5, 'abc'] }],
    ['markup in the id', { ...good, id: '<img>' }],
    ['huge text', { ...good, p: { text: 'x'.repeat(3000) } }],
  ])('rejects a patch with %s', (_, patch) => {
    expect(isPatch(good, 0)).toBe(true);
    expect(isPatch(patch, 0)).toBe(false);
  });

  it('rejects malformed messages', () => {
    for (const raw of ['', 'null', '[]', '{"t":"nope"}', '{"t":"ops","n":1,"ops":[{}]}', '{"t":"hello"}']) {
      expect(parseClientMessage(raw, 0)).toBeNull();
    }
  });
});
