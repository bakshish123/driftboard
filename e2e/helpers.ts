import { expect, type Page } from '@playwright/test';

export const newBoard = () => `e2e-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;

export async function openBoard(page: Page, board: string): Promise<void> {
  await page.goto(`/#/b/${board}`);
  await expect(page.getByRole('toolbar', { name: 'Tools' })).toBeVisible();
}

export const canvas = (page: Page) => page.getByRole('application', { name: 'Drawing area' });

export interface StoredShape {
  id: string;
  type: string;
  pos: [number, number];
  size: [number, number];
  color: string;
  text: string;
}

/** What this browser has stored, read straight from IndexedDB, so the app needs no test hooks. */
export function shapes(page: Page): Promise<StoredShape[]> {
  return page.evaluate(async () => {
    const board = location.hash.split('/')[2]!;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('driftboard');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<{ board: string; id: string; registers: Record<string, { v: unknown }> }[]>((resolve) => {
      const request = db.transaction('shapes').objectStore('shapes').getAll();
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return rows
      .filter((r) => r.board === board && r.registers.type && !r.registers.deleted?.v)
      .map((r) => ({
        id: r.id,
        ...Object.fromEntries(Object.entries({ text: { v: '' }, ...r.registers }).map(([k, reg]) => [k, reg.v])),
      }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)) as never;
  });
}

export async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up();
}
