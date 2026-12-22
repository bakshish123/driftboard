import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { canvas, drag, newBoard, openBoard, shapes } from './helpers.ts';

test('draw, move, undo and redo with the mouse', async ({ page }) => {
  await openBoard(page, newBoard());
  await page.getByRole('button', { name: 'Rectangle' }).click();
  await drag(page, [400, 250], [600, 350]);
  await expect.poll(() => shapes(page)).toMatchObject([{ type: 'rect', size: [200, 100] }]);
  const { pos } = (await shapes(page))[0]!;

  await drag(page, [500, 300], [560, 340]);
  await expect.poll(async () => (await shapes(page))[0]!.pos).toEqual([pos[0] + 60, pos[1] + 40]);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await shapes(page))[0]!.pos).toEqual(pos);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => shapes(page)).toEqual([]);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect.poll(async () => (await shapes(page)).length).toBe(1);
});

test('a board can be made and explored with only the keyboard', async ({ page }) => {
  await openBoard(page, newBoard());
  const status = page.getByRole('main').getByRole('status');
  await expect(canvas(page)).toBeFocused();
  await page.keyboard.press('n');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Shape text' }).fill('First');
  await page.keyboard.press('Escape');
  await expect(canvas(page)).toBeFocused();
  await page.keyboard.press('Shift+ArrowUp');
  for (let i = 0; i < 20; i++) await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('r');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.keyboard.press('PageDown');
  await expect(status).toHaveText('note “First”, 1 of 2');
  await page.keyboard.press('PageDown');
  await expect(status).toHaveText('ink rectangle, 2 of 2');
  await page.keyboard.press('Delete');
  await expect(status).toHaveText('ink rectangle deleted');
  await expect.poll(async () => (await shapes(page)).map((s) => s.text)).toEqual(['First']);
});

test('Escape cancels a drag without undoing earlier work', async ({ page }) => {
  await openBoard(page, newBoard());
  await page.keyboard.press('r');
  await drag(page, [400, 250], [600, 350]);
  await expect.poll(async () => (await shapes(page)).length).toBe(1);
  const before = await shapes(page);
  await page.mouse.move(500, 300);
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.waitForTimeout(500);
  expect((await shapes(page))[0]!.pos).toEqual(before[0]!.pos);
});

test('an empty text box leaves nothing behind', async ({ page }) => {
  await openBoard(page, newBoard());
  await page.keyboard.press('t');
  await page.mouse.click(500, 300);
  await expect(page.getByRole('textbox', { name: 'Shape text' })).toBeFocused();
  await page.mouse.click(800, 500);
  await page.waitForTimeout(500);
  expect(await shapes(page)).toEqual([]);
});

test('a board survives a reload and shows up on the home page', async ({ page }) => {
  await openBoard(page, newBoard());
  await page.getByRole('textbox', { name: 'Board name' }).fill('Harbor plan');
  await canvas(page).focus();
  await page.keyboard.press('o');
  await page.keyboard.press('Enter');
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Board name' })).toHaveValue('Harbor plan');
  await expect.poll(async () => (await shapes(page)).map((s) => s.type)).toEqual(['ellipse']);
  await page.getByRole('link', { name: 'Driftboard' }).click();
  await expect(page.getByRole('link', { name: 'Harbor plan' })).toBeVisible();
});

test('draws by touch @phone', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone');
  await openBoard(page, newBoard());
  await page.getByRole('button', { name: 'Note' }).tap();
  await canvas(page).tap({ position: { x: 200, y: 350 } });
  await page.getByRole('textbox', { name: 'Shape text' }).fill('Hello');
  await expect.poll(async () => (await shapes(page)).map((s) => s.text)).toEqual(['Hello']);
  const overflow = await page.evaluate(() => [...document.querySelectorAll('.panel')].some((p) => p.getBoundingClientRect().right > innerWidth + 1));
  expect(overflow).toBe(false);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`no accessibility violations in ${colorScheme} theme @phone`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto('/');
    const scan = async () => {
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
    };
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await scan();
    await page.getByRole('button', { name: 'Open the example board' }).click();
    await expect(page.getByText('Saved and shared')).toBeVisible();
    await canvas(page).focus();
    await page.keyboard.press('PageDown');
    await expect(page.getByRole('region', { name: 'Style' })).toBeVisible();
    await scan();
  });
}
