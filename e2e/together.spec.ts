import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { canvas, drag, newBoard, openBoard, shapes } from './helpers.ts';

/** Two people on two devices: separate contexts share no storage and no BroadcastChannel. */
async function twoPeople(browser: Browser, board: string, baseURL: string): Promise<[Page, Page]> {
  const pages: Page[] = [];
  for (let i = 0; i < 2; i++) {
    const page = await (await browser.newContext({ baseURL })).newPage();
    await openBoard(page, board);
    pages.push(page);
  }
  return pages as [Page, Page];
}

test('people see each other and each other’s edits', async ({ browser, baseURL }) => {
  const [ana, ben] = await twoPeople(browser, newBoard(), baseURL!);
  await expect(ana.getByRole('list', { name: 'Also here' }).getByRole('listitem')).toHaveCount(1);
  await ana.keyboard.press('r');
  await drag(ana, [400, 250], [600, 350]);
  await expect.poll(async () => (await shapes(ben)).length).toBe(1);
  await ben.context().close();
  await expect(ana.getByRole('list', { name: 'Also here' })).toBeHidden();
});

test('offline edits to different properties of one shape both survive', async ({ browser, baseURL }) => {
  const [ana, ben] = await twoPeople(browser, newBoard(), baseURL!);
  await ana.keyboard.press('r');
  await ana.keyboard.press('Enter');
  await expect.poll(async () => (await shapes(ben)).length).toBe(1);
  const [before] = await shapes(ben);
  // Ben can see the shape before Ana has heard that it's stored.
  await expect(ana.getByText('Saved and shared')).toBeVisible();

  await ana.context().setOffline(true);
  await expect(ana.getByText('Offline. Keep going')).toBeVisible();
  for (let i = 0; i < 5; i++) await ana.keyboard.press('Shift+ArrowRight');
  await expect(ana.getByText('Offline. 1 change will be shared when you’re back')).toBeVisible();

  await ben.keyboard.press('PageDown');
  await ben.getByRole('radio', { name: 'green' }).check({ force: true });
  await ana.context().setOffline(false);

  await expect(ana.getByText('Saved and shared')).toBeVisible();
  // Polls, because each browser writes to storage a moment after the change shows on screen.
  const merged = [{ color: 'green', pos: [before!.pos[0] + 50, before!.pos[1]] }];
  await expect.poll(() => shapes(ben)).toMatchObject(merged);
  await expect.poll(() => shapes(ana)).toMatchObject(merged);
});

test('undo does not take back someone else’s change', async ({ browser, baseURL }) => {
  const [ana, ben] = await twoPeople(browser, newBoard(), baseURL!);
  await ana.keyboard.press('r');
  await ana.keyboard.press('Enter');
  await ana.getByRole('radio', { name: 'blue' }).check({ force: true });
  await expect.poll(async () => (await shapes(ben))[0]?.color).toBe('blue');
  await ben.keyboard.press('PageDown');
  await ben.getByRole('radio', { name: 'green' }).check({ force: true });
  await expect.poll(async () => (await shapes(ana))[0]?.color).toBe('green');
  await ana.getByRole('button', { name: 'Undo' }).click();
  // Her color change was overwritten, so undo moves on to creating the shape.
  await expect.poll(() => shapes(ana)).toEqual([]);
  await expect.poll(() => shapes(ben)).toEqual([]);
});

test('a server that lost everything gets the board back from its visitors', async ({ browser }) => {
  const port = 8100 + Math.floor(Math.random() * 800);
  const start = () =>
    new Promise<ChildProcess>((resolve) => {
      const child = spawn('node', ['server/dist/main.js'], { env: { ...process.env, DATABASE_URL: '', PORT: String(port), STATIC_DIR: 'web/dist' } });
      child.stdout.once('data', () => resolve(child));
    });
  const board = newBoard();
  const url = `http://localhost:${port}`;
  let server = await start();
  try {
    const ana = await (await browser.newContext({ baseURL: url })).newPage();
    await openBoard(ana, board);
    await ana.keyboard.press('n');
    await ana.keyboard.press('Enter');
    await ana.getByRole('textbox', { name: 'Shape text' }).fill('Still here');
    await expect(ana.getByText('Saved and shared')).toBeVisible();
    server.kill('SIGKILL');
    await expect(ana.getByText(/^Connecting/)).toBeVisible();
    server = await start();
    await expect(ana.getByText('Saved and shared')).toBeVisible({ timeout: 20_000 });
    const ben = await (await browser.newContext({ baseURL: url })).newPage();
    await openBoard(ben, board);
    await expect.poll(async () => (await shapes(ben)).map((s) => s.text)).toEqual(['Still here']);
  } finally {
    server.kill();
  }
});

test('without a server, tabs still share a board @static', async ({ context }) => {
  const board = newBoard();
  const [one, two] = [await context.newPage(), await context.newPage()];
  await openBoard(one, board);
  await expect(one.getByText('Saved on this device')).toBeVisible();
  await canvas(one).focus();
  await one.keyboard.press('r');
  await one.keyboard.press('Enter');
  await openBoard(two, board);
  await expect(one.getByRole('list', { name: 'Also here' })).toBeVisible();
  await canvas(two).focus();
  await two.keyboard.press('PageDown');
  const status = two.getByRole('main').getByRole('status');
  await expect(status).toHaveText('ink rectangle, 1 of 1');
  await two.getByRole('radio', { name: 'blue' }).check({ force: true });
  await one.bringToFront();
  await canvas(one).focus();
  await expect(async () => {
    await one.keyboard.press('PageDown');
    await expect(one.getByRole('main').getByRole('status')).toHaveText('blue rectangle, 1 of 1', { timeout: 200 });
  }).toPass({ timeout: 5000 });
});
