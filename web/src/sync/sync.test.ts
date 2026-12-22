import 'fake-indexeddb/auto';
import { Doc, type PropKey } from '@driftboard/core';
import { describe, expect, it } from 'vitest';
import { History, type Edit } from './history.ts';
import { loadBoard, mergeRecords, saveBoard, type ShapeRecord } from './persistence.ts';

function person(name: string) {
  const doc = new Doc(name);
  const history = new History(doc);
  const apply = (edits: Edit[]) => edits.map((e) => doc.write(e.id, e.p));
  return {
    doc,
    history,
    edit: (id: string, p: Edit['p']) => (history.record([{ id, p }]), apply([{ id, p }])),
    undo: () => apply(history.undo()),
    redo: () => apply(history.redo()),
  };
}

describe('History', () => {
  it('walks back and forward through creation, edits and deletion', () => {
    const me = person('me');
    me.edit('s', { type: 'rect', pos: [0, 0] });
    me.edit('s', { pos: [5, 5] });
    me.edit('s', { deleted: true });
    me.undo();
    expect(me.doc.get('s')!.pos).toEqual([5, 5]);
    me.undo();
    expect(me.doc.get('s')!.pos).toEqual([0, 0]);
    me.undo();
    expect(me.doc.get('s')).toBeUndefined();
    me.redo();
    me.redo();
    expect(me.doc.get('s')!.pos).toEqual([5, 5]);
    me.redo();
    expect(me.doc.get('s')).toBeUndefined();
    expect(me.history.canRedo).toBe(false);
  });

  it('treats a whole drag as one step', () => {
    const me = person('me');
    me.edit('s', { type: 'rect', pos: [0, 0] });
    me.history.begin();
    for (let x = 1; x <= 50; x++) me.edit('s', { pos: [x, 0] });
    me.history.commit();
    me.undo();
    expect(me.doc.get('s')!.pos).toEqual([0, 0]);
  });

  it("leaves other people's later changes alone", () => {
    const [me, ben] = [person('me'), person('ben')];
    me.edit('s', { type: 'rect', pos: [0, 0], color: 'ink' }).forEach((p) => ben.doc.merge(p));
    me.edit('s', { pos: [9, 9], color: 'blue' }).forEach((p) => ben.doc.merge(p));
    ben.edit('s', { color: 'green' }).forEach((p) => me.doc.merge(p));
    me.undo();
    expect(me.doc.get('s')).toMatchObject({ pos: [0, 0], color: 'green' });
  });

  it('skips a step that others have fully overwritten', () => {
    const [me, ben] = [person('me'), person('ben')];
    me.edit('s', { type: 'rect', text: '' }).forEach((p) => ben.doc.merge(p));
    me.edit('s', { pos: [1, 1] });
    me.edit('s', { text: 'mine' }).forEach((p) => ben.doc.merge(p));
    ben.edit('s', { text: 'theirs' }).forEach((p) => me.doc.merge(p));
    me.undo();
    expect(me.doc.get('s')).toMatchObject({ pos: [0, 0], text: 'theirs' });
  });

  it('abandons a gesture without touching earlier steps', () => {
    const me = person('me');
    me.edit('s', { type: 'rect', pos: [0, 0] });
    me.history.begin();
    expect(me.history.abort()).toEqual([]);
    me.history.begin();
    me.edit('s', { pos: [7, 7] });
    me.history.abort().forEach((e) => me.doc.write(e.id, e.p));
    expect(me.doc.get('s')!.pos).toEqual([0, 0]);
    me.undo();
    expect(me.doc.get('s')).toBeUndefined();
  });
});

describe('storage', () => {
  const record = { id: 'b', name: '', openedAt: 0, epoch: null, rev: 0 };
  const row = (registers: ShapeRecord['registers'], pending: PropKey[]): ShapeRecord => ({ board: 'b', id: 's', registers, pending });

  it('merges two tabs instead of letting the last one win', async () => {
    await saveBoard(record, [row({ text: { v: 'newer', c: [5, 'a'] }, color: { v: 'ink', c: [1, 'a'] } }, ['text'])]);
    await saveBoard(record, [row({ text: { v: 'older', c: [2, 'b'] }, color: { v: 'blue', c: [3, 'b'] } }, ['color'])]);
    const { shapes } = await loadBoard('b');
    expect(shapes[0]!.registers).toMatchObject({ text: { v: 'newer' }, color: { v: 'blue' } });
    expect([...shapes[0]!.pending].sort()).toEqual(['color', 'text']);
  });

  it('clears a pending mark once the same write is confirmed', () => {
    const registers = { text: { v: 'x', c: [5, 'a'] as const } };
    expect(mergeRecords(row(registers, []), row(registers, ['text'])).pending).toEqual([]);
  });

  it('loads only the board asked for', async () => {
    await saveBoard({ ...record, id: 'b2' }, [{ ...row({}, []), board: 'b2' }]);
    expect((await loadBoard('b2')).shapes).toHaveLength(1);
    expect((await loadBoard('nope')).shapes).toHaveLength(0);
  });
});
