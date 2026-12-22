import { isNewer, type PropKey, type Registers } from '@driftboard/core';

export interface BoardRecord {
  id: string;
  name: string;
  openedAt: number;
  epoch: string | null;
  rev: number;
}

export interface ShapeRecord {
  board: string;
  id: string;
  registers: Registers;
  /** Properties the server has not confirmed. */
  pending: PropKey[];
}

function promise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Storage request failed'));
  });
}

let database: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('driftboard', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('boards', { keyPath: 'id' });
      request.result.createObjectStore('shapes', { keyPath: ['board', 'id'] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Storage is not available'));
  });
  database.catch(() => (database = null));
  return database;
}

export async function loadBoard(id: string): Promise<{ record: BoardRecord | undefined; shapes: ShapeRecord[] }> {
  const tx = (await open()).transaction(['boards', 'shapes']);
  const [record, shapes] = await Promise.all([
    promise<BoardRecord | undefined>(tx.objectStore('boards').get(id)),
    // Arrays sort after strings, so this spans every shape id of the board.
    promise<ShapeRecord[]>(tx.objectStore('shapes').getAll(IDBKeyRange.bound([id, ''], [id, []]))),
  ]);
  return { record, shapes };
}

/** Combines what two tabs know about a shape. Same rule as the document itself. */
export function mergeRecords(mine: ShapeRecord, stored: ShapeRecord | undefined): ShapeRecord {
  if (!stored) return mine;
  const registers: Registers = { ...mine.registers };
  const pending = new Set(mine.pending);
  for (const key of Object.keys(stored.registers) as PropKey[]) {
    const theirs = stored.registers[key]!;
    const ours = registers[key];
    if (ours && !isNewer(theirs.c, ours.c)) continue;
    registers[key] = theirs;
    if (stored.pending.includes(key)) pending.add(key);
    else pending.delete(key);
  }
  return { ...mine, registers, pending: [...pending] };
}

/** Read, merge and write inside one transaction, so two tabs on one board can't undo each other. */
export async function saveBoard(record: BoardRecord, shapes: readonly ShapeRecord[]): Promise<void> {
  const tx = (await open()).transaction(['boards', 'shapes'], 'readwrite');
  const store = tx.objectStore('shapes');
  for (const shape of shapes) {
    const get = store.get([shape.board, shape.id]) as IDBRequest<ShapeRecord | undefined>;
    get.onsuccess = () => store.put(mergeRecords(shape, get.result));
  }
  tx.objectStore('boards').put(record);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Saving failed'));
  });
}

export async function recentBoards(limit = 8): Promise<BoardRecord[]> {
  const all = await promise<BoardRecord[]>((await open()).transaction('boards').objectStore('boards').getAll());
  return all.sort((a, b) => b.openedAt - a.openedAt).slice(0, limit);
}
