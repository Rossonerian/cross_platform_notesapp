import { expect, test } from '@playwright/test';
import { openBoard, openSearch, setTheme, THEMES, trackErrors } from './helpers';

/** Problems found by using the Mac app by hand. */
test.describe('Hands-on findings', () => {
  test.use({ viewport: { width: 1120, height: 728 } });

  test('Board rows stay stacked after each theme change', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    await openBoard(page);
    await expect(page.locator('.board-virtual-row')).toHaveCount(2);

    // Space between one row's end and the next row's start: 0 when rows neither overlap nor drift apart.
    const worstOffset = () =>
      page.locator('.board-virtual-row').evaluateAll((rows) => {
        const boxes = rows
          .map((row) => row.getBoundingClientRect())
          .sort((a, b) => a.top - b.top);
        return Math.max(
          ...boxes.slice(1).map((box, i) => Math.abs(box.top - (boxes[i]?.bottom ?? 0))),
        );
      });
    await expect.poll(worstOffset).toBeLessThan(1);

    for (const theme of [...THEMES.slice(1), ...THEMES.slice(0, 1)]) {
      await setTheme(page, theme.label, 'Light');
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(worstOffset, { message: theme.label }).toBeLessThan(1);
    }
    expect(errors).toEqual([]);
  });

  test('the page background follows the theme and lets window glass through', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
    const pageColor = () =>
      page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    const light = await pageColor();

    await setTheme(page, 'Liquid Glass', 'Dark');
    await expect.poll(pageColor).not.toBe(light);

    // The Mac app sets this when the window itself draws the glass.
    await page.evaluate(() => document.documentElement.setAttribute('data-material', 'vibrancy'));
    // It lets some glass through but keeps a tint, so text on it stays readable.
    await expect.poll(pageColor).toMatch(/ \/ 0\.85\)$/);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
      'rgba(0, 0, 0, 0)',
    );
  });

  test('a new note takes typing without a click', async ({ page }) => {
    await page.goto('/');
    const board = await openBoard(page);
    const canvas = page.getByRole('region', { name: 'Note canvas' });

    await board.getByRole('button', { name: 'New note', exact: true }).click();
    await expect(canvas.locator('.cm-content')).toBeFocused();
    await page.keyboard.type('Typed at once');
    await expect(canvas.locator('.cm-content')).toContainText('Typed at once');

    const palette = await openSearch(page);
    await palette.getByRole('combobox').fill('New note');
    await palette.getByRole('option', { name: /^New note\b/ }).click();
    await expect(canvas.locator('.cm-content')).not.toContainText('Typed at once');
    await expect(canvas.locator('.cm-content')).toBeFocused();
    await page.keyboard.type('From search');
    await expect(canvas.locator('.cm-content')).toContainText('From search');

    // Opening a note that has text leaves the cursor alone.
    await openBoard(page);
    await board.getByRole('heading', { name: 'Welcome to Pebble' }).click();
    await expect(canvas.locator('.cm-content')).toContainText('Welcome to Pebble');
    await expect(canvas.locator('.cm-content')).not.toBeFocused();
  });
});
