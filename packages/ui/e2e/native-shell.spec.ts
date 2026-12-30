import { expect, test, type Page } from '@playwright/test';
import { openBoard, openSearch, openSettings, trackErrors } from './helpers';

const HARNESS_URL = 'http://127.0.0.1:4174/e2e/harness/index.html';

const VIEWPORTS: ReadonlyArray<{
  name: string;
  viewport: { width: number; height: number };
  hasTouch: boolean;
}> = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, hasTouch: false },
  { name: 'touch 411x880', viewport: { width: 411, height: 880 }, hasTouch: true },
];

async function gotoHarness(page: Page): Promise<void> {
  await page.goto(HARNESS_URL);
  await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(window.__shell))).toBe(true);
}

for (const vp of VIEWPORTS) {
  test.describe(`Native shell (${vp.name})`, () => {
    test.use({ viewport: vp.viewport, hasTouch: vp.hasTouch });

    test('quick capture focus, empty guard, Tab trap, draft persistence on Escape/backdrop/Back, Cancel clear, shared join, and save to Today', async ({
      page,
    }) => {
      const errors = trackErrors(page);
      await gotoHarness(page);

      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

      // Opens with focus in its field
      await page.evaluate(() => window.__shell?.quickCapture());
      const dialog = page.getByRole('dialog', { name: 'Quick Capture' });
      await expect(dialog).toBeVisible();
      const field = dialog.getByRole('textbox', { name: /Append to Today/ });
      await expect(field).toBeFocused();

      // Empty text cannot be saved
      const saveBtn = dialog.getByRole('button', { name: 'Capture to Today' });
      const cancelBtn = dialog.getByRole('button', { name: 'Cancel' });
      await expect(saveBtn).toBeDisabled();
      await field.fill('   ');
      await expect(saveBtn).toBeDisabled();
      await field.press(`${mod}+Enter`);
      await expect(dialog).toBeVisible();

      // Tab stays inside
      await field.fill('Draft thought');
      await expect(saveBtn).toBeEnabled();
      await page.keyboard.press('Tab');
      await expect(saveBtn).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(cancelBtn).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(field).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(cancelBtn).toBeFocused();

      // Escape closes and keeps draft
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await page.evaluate(() => window.__shell?.quickCapture());
      await expect(dialog).toBeVisible();
      await expect(field).toHaveValue('Draft thought');

      // Backdrop closes and keeps draft
      await page.locator('.modal-backdrop').click({ position: { x: 4, y: 4 } });
      await expect(dialog).toBeHidden();
      await page.evaluate(() => window.__shell?.quickCapture());
      await expect(dialog).toBeVisible();
      await expect(field).toHaveValue('Draft thought');

      // Back closes and keeps draft
      const backHandled = await page.evaluate(() => window.__shell?.back() ?? false);
      expect(backHandled).toBe(true);
      await expect(dialog).toBeHidden();
      await page.evaluate(() => window.__shell?.quickCapture());
      await expect(dialog).toBeVisible();
      await expect(field).toHaveValue('Draft thought');

      // Cancel clears the draft
      await cancelBtn.click();
      await expect(dialog).toBeHidden();
      await page.evaluate(() => window.__shell?.quickCapture());
      await expect(dialog).toBeVisible();
      await expect(field).toHaveValue('');

      // Shared text joins an existing draft
      await field.fill('Existing draft');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await page.evaluate(() => window.__shell?.quickCapture('Shared text'));
      await expect(dialog).toBeVisible();
      await expect(field).toHaveValue('Existing draft\nShared text');

      // Cmd/Ctrl+Enter saves and text appears on Today
      await field.fill('Captured via shortcut');
      await field.press(`${mod}+Enter`);
      await expect(dialog).toBeHidden();
      const today = page.getByRole('region', { name: 'Today stream' });
      await expect(today.locator('.cm-content')).toContainText('Captured via shortcut');

      // Save button saves and text appears on Today
      await page.evaluate(() => window.__shell?.quickCapture());
      await expect(dialog).toBeVisible();
      await field.fill('Captured via button');
      await saveBtn.click();
      await expect(dialog).toBeHidden();
      await expect(today.locator('.cm-content')).toContainText('Captured via button');

      expect(errors).toEqual([]);
    });

    test('Back closes open menu, quick capture, Search, Settings in order, then steps Note -> Board -> Today -> leaveApp', async ({
      page,
    }) => {
      const errors = trackErrors(page);
      await gotoHarness(page);

      // Go to Board and open a card's action menu + quick capture simultaneously
      const board = await openBoard(page);
      const firstMenuBtn = board
        .locator('.board-card')
        .first()
        .getByRole('button', { name: /^Actions for / });
      await firstMenuBtn.click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();

      await page.evaluate(() => window.__shell?.quickCapture('From menu'));
      const quickCapture = page.getByRole('dialog', { name: 'Quick Capture' });
      await expect(quickCapture).toBeVisible();

      // 1. Back closes open menu first
      expect(await page.evaluate(() => window.__shell?.back() ?? false)).toBe(true);
      await expect(menu).toBeHidden();
      await expect(quickCapture).toBeVisible();

      // 2. Back closes quick capture
      expect(await page.evaluate(() => window.__shell?.back() ?? false)).toBe(true);
      await expect(quickCapture).toBeHidden();

      // Open a note from Board -> Note canvas
      await board.getByRole('heading', { name: 'Welcome to Pebble' }).click();
      const canvas = page.getByRole('region', { name: 'Note canvas' });
      await expect(canvas).toBeVisible();

      // 3. Open Search, then Quick Capture on top: Back closes Quick Capture first, then Search
      const palette = await openSearch(page);
      await page.evaluate(() => window.__shell?.quickCapture());
      await expect(quickCapture).toBeVisible();
      expect(await page.evaluate(() => window.__shell?.back() ?? false)).toBe(true);
      await expect(quickCapture).toBeHidden();
      await expect(palette).toBeVisible();

      expect(await page.evaluate(() => window.__shell?.back() ?? false)).toBe(true);
      await expect(palette).toBeHidden();

      // 4. Open Settings: Back closes Settings
      const settings = await openSettings(page);
      expect(await page.evaluate(() => window.__shell?.back() ?? false)).toBe(true);
      await expect(settings).toBeHidden();
      await expect(canvas).toBeVisible();

      // 5. Back steps Note -> Board
      expect(await page.evaluate(() => window.__shell?.back() ?? false)).toBe(true);
      await expect(board).toBeVisible();

      // 6. Back steps Board -> Today
      expect(await page.evaluate(() => window.__shell?.back() ?? false)).toBe(true);
      await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

      // 7. On Today, Back leaves the app (leaveCount === 1)
      expect(await page.evaluate(() => window.__shell?.back() ?? false)).toBe(true);
      await expect
        .poll(() => page.evaluate(() => window.__shell?.leaveCount ?? 0))
        .toBe(1);

      expect(errors).toEqual([]);
    });
  });
}
