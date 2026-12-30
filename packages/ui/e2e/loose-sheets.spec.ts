import { expect, test, type Page } from '@playwright/test';

const THEME_LABELS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'loose-sheets', label: 'Loose Sheets' },
  { id: 'liquid-glass', label: 'Liquid Glass' },
  { id: 'material-you', label: 'Material You' },
  { id: 'pixel-art', label: 'Pixel Art' },
  { id: 'vector-art', label: 'Vector Art' },
];

function trackPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  return errors;
}

test.describe('Loose Sheets & Regression E2E', () => {
  test('B1: clicking blank area of editor sheet focuses editor at end and types', async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    const surface = page.locator('.editor-surface');
    await expect(surface).toBeVisible();
    const content = surface.locator('.cm-content');
    await content.click();
    await page.keyboard.type('First line');

    // Click blank space below .cm-content inside .editor-surface
    const surfaceBox = await surface.boundingBox();
    const contentBox = await content.boundingBox();
    expect(surfaceBox).not.toBeNull();
    expect(contentBox).not.toBeNull();
    if (surfaceBox && contentBox) {
      const clickX = surfaceBox.x + surfaceBox.width / 2;
      const clickY = surfaceBox.y + surfaceBox.height - 8;
      await page.mouse.click(clickX, clickY);
    }

    await page.keyboard.type(' + blank click');
    await expect(content).toContainText('First line + blank click');

    expect(errors).toEqual([]);
  });

  test('B2: Settings scrolls to last control at 411x880 across all 5 themes', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.setViewportSize({ width: 411, height: 880 });
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();

    for (const theme of THEME_LABELS) {
      await settings.evaluate((el) => {
        el.scrollTop = 0;
      });
      await settings.getByRole('button', { name: theme.label, exact: true }).click();

      const aboutSection = settings.getByRole('region', { name: 'About' });
      const lastText = aboutSection.locator('p').last();
      await settings.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect(lastText).toBeInViewport();

      const box = await lastText.boundingBox();
      expect(box, `${theme.id} About text should have non-zero size`).not.toBeNull();
      if (box) {
        expect(box.y + box.height).toBeLessThanOrEqual(880);
      }
    }

    expect(errors).toEqual([]);
  });

  test('B4: focus trap and focus return in Search and Settings', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    // 1. Search (CommandPalette)
    const searchBtn = page.getByRole('banner').getByRole('button', { name: 'Search', exact: true });
    await searchBtn.focus();
    await page.keyboard.press('Enter');

    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    await expect(palette.getByRole('combobox')).toBeFocused();

    // Shift+Tab from input wraps inside dialog
    await page.keyboard.press('Shift+Tab');
    const insideAfterShiftTab = await palette.evaluate((el) =>
      el.contains(document.activeElement),
    );
    expect(insideAfterShiftTab).toBe(true);

    // Tab wraps back inside dialog
    await page.keyboard.press('Tab');
    const insideAfterTab = await palette.evaluate((el) => el.contains(document.activeElement));
    expect(insideAfterTab).toBe(true);

    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(searchBtn).toBeFocused();

    // 2. Settings (SettingsModal)
    const settingsBtn = page
      .getByRole('banner')
      .getByRole('button', { name: 'Settings', exact: true });
    await settingsBtn.focus();
    await page.keyboard.press('Enter');

    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();
    const closeSettingsBtn = settings.getByRole('button', { name: 'Close settings' });
    await expect(closeSettingsBtn).toBeFocused();

    await page.keyboard.press('Shift+Tab');
    const settingsInsideShiftTab = await settings.evaluate((el) =>
      el.contains(document.activeElement),
    );
    expect(settingsInsideShiftTab).toBe(true);

    await page.keyboard.press('Tab');
    await expect(closeSettingsBtn).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    await expect(settingsBtn).toBeFocused();

    expect(errors).toEqual([]);
  });

  test('B5: delete shows Undo toast reachable by keyboard and restores note', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    const board = page.getByRole('region', { name: 'Board' });
    await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeVisible();

    await board.getByRole('button', { name: 'Actions for Welcome to Pebble' }).click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();

    await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeHidden();

    const status = page.locator('[role="status"][aria-live="polite"]');
    await expect(status).toContainText('Deleted Welcome to Pebble');
    const undoBtn = status.getByRole('button', { name: 'Undo', exact: true });
    await expect(undoBtn).toBeVisible();

    await undoBtn.focus();
    await page.keyboard.press('Enter');

    await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeVisible();
    await expect(undoBtn).toBeHidden();

    expect(errors).toEqual([]);
  });

  test('B6: double-click on New note creates only one note', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    const board = page.getByRole('region', { name: 'Board' });
    await expect(board).toBeVisible();

    const initialUntitledCount = await board.getByRole('heading', { name: 'Untitled' }).count();

    await board.getByRole('button', { name: 'New note', exact: true }).dblclick();
    const canvas = page.getByRole('region', { name: 'Note canvas' });
    await expect(canvas).toBeVisible();

    await canvas.getByRole('button', { name: 'Back to Board' }).click();
    await expect(board).toBeVisible();
    const finalUntitledCount = await board.getByRole('heading', { name: 'Untitled' }).count();
    expect(finalUntitledCount).toBe(initialUntitledCount + 1);

    expect(errors).toEqual([]);
  });

  test('B7: colour swatches show colour, dark passphrase is dark, Search ellipsis, toast clear of Settings', async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    const board = page.getByRole('region', { name: 'Board' });

    // 1. Colour swatches show distinct non-transparent colours and apply top rule
    await board.getByRole('button', { name: 'Actions for Welcome to Pebble' }).click();
    const menu = page.getByRole('menu');
    const swatchColors = new Set<string>();
    for (const label of ['Red', 'Green', 'Amber', 'Blue', 'Purple']) {
      const swatch = menu.getByRole('menuitemradio', { name: label, exact: true });
      const bg = await swatch.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(bg).not.toBe('rgba(0, 0, 0, 0)');
      expect(bg).not.toBe('transparent');
      swatchColors.add(bg);
    }
    expect(swatchColors.size).toBe(5);
    await menu.getByRole('menuitemradio', { name: 'Red', exact: true }).click();

    const welcomeCard = board
      .locator('.board-card')
      .filter({ has: page.getByRole('heading', { name: 'Welcome to Pebble' }) });
    await expect(welcomeCard).toHaveClass(/board-card-accent/);

    // 2. Long title ellipsis in Search
    await board.getByRole('button', { name: 'New note', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Note canvas' });
    await canvas.locator('.cm-content').click();
    const longTitle = `LongSearchTitle_${'X'.repeat(120)}`;
    await page.keyboard.type(`# ${longTitle}`);

    await page.getByRole('banner').getByRole('button', { name: 'Search', exact: true }).click();
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('combobox').fill('LongSearchTitle_');
    const optionSpan = palette
      .getByRole('option', { name: new RegExp('LongSearchTitle_') })
      .locator('span')
      .first();
    await expect(optionSpan).toBeVisible();
    const ellipsisMetrics = await optionSpan.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        textOverflow: style.textOverflow,
        overflow: style.overflow,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    expect(ellipsisMetrics.textOverflow).toBe('ellipsis');
    expect(ellipsisMetrics.overflow).toBe('hidden');
    expect(ellipsisMetrics.scrollWidth).toBeGreaterThan(ellipsisMetrics.clientWidth);
    await page.keyboard.press('Escape');

    // 3. Dark passphrase input is dark & toast does not cover Settings close/action controls
    await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Dark', exact: true }).click();

    const passphraseInput = settings.locator('input[aria-label="New E2EE passphrase"]');
    await passphraseInput.scrollIntoViewIfNeeded();
    const inputBg = await passphraseInput.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(inputBg).not.toBe('rgb(255, 255, 255)');

    // Trigger toast via Clear Demo Notes and check toast does not cover Settings controls
    await settings.getByRole('button', { name: 'Clear Demo Notes' }).click();
    const toast = page.locator('[role="status"][aria-live="polite"] .toast').first();
    await expect(toast).toBeVisible();
    const closeBtnBox = await settings.getByRole('button', { name: 'Close settings' }).boundingBox();
    const toastBox = await toast.boundingBox();
    expect(closeBtnBox).not.toBeNull();
    expect(toastBox).not.toBeNull();
    if (closeBtnBox && toastBox) {
      const overlaps =
        closeBtnBox.x < toastBox.x + toastBox.width &&
        closeBtnBox.x + closeBtnBox.width > toastBox.x &&
        closeBtnBox.y < toastBox.y + toastBox.height &&
        closeBtnBox.y + closeBtnBox.height > toastBox.y;
      expect(overlaps).toBe(false);
    }

    expect(errors).toEqual([]);
  });

  test('keyboard ActionMenu navigation, Escape restore, Delete, and Deleted Restore', async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    const board = page.getByRole('region', { name: 'Board' });

    const menuTrigger = board.getByRole('button', { name: 'Actions for Welcome to Pebble' });
    await menuTrigger.focus();
    await page.keyboard.press('Enter');

    const menu = page.getByRole('menu', { name: 'Actions for Welcome to Pebble' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Pin', exact: true })).toBeFocused();

    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Archive', exact: true })).toBeFocused();

    await page.keyboard.press('End');
    await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(menuTrigger).toBeFocused();

    // Reopen, jump to Delete, and press Enter
    await page.keyboard.press('Enter');
    await expect(menu).toBeVisible();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeHidden();

    // Switch to Deleted filter and Restore via keyboard
    await board.getByRole('button', { name: 'Deleted', exact: true }).click();
    await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeVisible();
    const deletedTrigger = board.getByRole('button', { name: 'Actions for Welcome to Pebble' });
    await deletedTrigger.focus();
    await page.keyboard.press('Enter');

    const deletedMenu = page.getByRole('menu', { name: 'Actions for Welcome to Pebble' });
    await expect(deletedMenu.getByRole('menuitem')).toHaveCount(1);
    const restoreItem = deletedMenu.getByRole('menuitem', { name: 'Restore', exact: true });
    await expect(restoreItem).toBeFocused();
    await page.keyboard.press('Enter');

    await board.getByRole('button', { name: 'Deleted', exact: true }).click();
    await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('2-column lead pinned card layout on desktop Board', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    const board = page.getByRole('region', { name: 'Board' });

    await board.getByRole('button', { name: 'Actions for Welcome to Pebble' }).click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Pin', exact: true }).click();

    const firstCard = board.locator('.board-card').first();
    const secondCard = board.locator('.board-card').nth(1);
    await expect(firstCard).toContainText('Welcome to Pebble');

    const firstBox = await firstCard.boundingBox();
    const secondBox = await secondCard.boundingBox();
    expect(firstBox).not.toBeNull();
    expect(secondBox).not.toBeNull();
    if (firstBox && secondBox) {
      expect(firstBox.width).toBeGreaterThan(secondBox.width * 1.5);
    }

    const titleFontSize = await firstCard
      .locator('.board-card-title')
      .evaluate((el) => getComputedStyle(el).fontSize);
    expect(titleFontSize).toBe('44px');

    expect(errors).toEqual([]);
  });

  test('live preview hides marks when caret is elsewhere and shows them on caret line', async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    await page.getByRole('button', { name: 'New note', exact: true }).click();

    const canvas = page.getByRole('region', { name: 'Note canvas' });
    const content = canvas.locator('.cm-content');
    await content.click();
    await page.keyboard.type('# Heading\n**bold** and *italic*\nResting line');

    // Caret is on line 3 ("Resting line"): marks on lines 1 and 2 are hidden
    await expect(canvas.locator('.cm-pebble-heading-mark')).toHaveCount(0);
    await expect(canvas.locator('.cm-pebble-mark-muted')).toHaveCount(0);

    // Move caret up to line 2 ("**bold** and *italic*"): inline marks appear
    await page.keyboard.press('ArrowUp');
    await expect(canvas.locator('.cm-pebble-mark-muted')).toHaveCount(4);
    await expect(canvas.locator('.cm-pebble-heading-mark')).toHaveCount(0);

    // Move caret up to line 1 ("# Heading"): heading mark appears, inline marks hide
    await page.keyboard.press('ArrowUp');
    await expect(canvas.locator('.cm-pebble-heading-mark')).toHaveCount(1);
    await expect(canvas.locator('.cm-pebble-heading-mark')).toHaveText('#');
    await expect(canvas.locator('.cm-pebble-mark-muted')).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test('checkbox box is 18px at 411px touch viewport', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 411, height: 880 },
      hasTouch: true,
    });
    const page = await context.newPage();
    const errors = trackPageErrors(page);

    try {
      await page.goto('/');
      await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

      const content = page.locator('.cm-content');
      await content.click();
      await page.keyboard.type('- [ ] Touch checkbox task\n');

      const checkbox = page.locator('.cm-pebble-checkbox').first();
      await expect(checkbox).toBeVisible();
      const box = await checkbox.boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.width).toBeCloseTo(18, 0);
        expect(box.height).toBeCloseTo(18, 0);
      }

      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('zero horizontal overflow at 360x640 on Today, Board, Note, and Settings', async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/');

    const assertNoHorizontalOverflow = async (label: string) => {
      const hasNoOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(hasNoOverflow, `${label} should not overflow horizontally at 360px`).toBe(true);
    };

    // 1. Today
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
    await assertNoHorizontalOverflow('Today');

    // 2. Board
    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Board' })).toBeVisible();
    await assertNoHorizontalOverflow('Board');

    // 3. Note
    await page.getByRole('heading', { name: 'Welcome to Pebble' }).click();
    await expect(page.getByRole('region', { name: 'Note canvas' })).toBeVisible();
    await assertNoHorizontalOverflow('Note');

    // 4. Settings
    await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await assertNoHorizontalOverflow('Settings');

    expect(errors).toEqual([]);
  });

  test('a text selection dragged out onto the sheet padding is kept', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('.cm-content');
    await editor.click();
    await page.keyboard.type('Keep this selection');
    const line = await page.locator('.cm-line', { hasText: 'Keep this selection' }).boundingBox();
    if (!line) throw new Error('line has no box');
    const y = line.y + line.height / 2;
    await page.mouse.move(line.x + 100, y);
    await page.mouse.down();
    await page.mouse.move(line.x - 30, y, { steps: 6 });
    await page.mouse.up();
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
    expect(selected.length).toBeGreaterThan(3);
    expect('Keep this selection').toContain(selected);
  });
});
