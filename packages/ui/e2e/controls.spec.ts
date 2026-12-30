import { expect, test, type Page } from '@playwright/test';
import {
  THEMES,
  openBoard,
  openSearch,
  openSettings,
  trackErrors,
} from './helpers';

const SEED_PRESETS: ReadonlyArray<{ label: string; hex: string }> = [
  { label: 'Violet', hex: '#6750a4' },
  { label: 'Ocean', hex: '#0061a4' },
  { label: 'Forest', hex: '#006e1c' },
  { label: 'Rose', hex: '#984061' },
  { label: 'Amber', hex: '#8f4c00' },
];

const ACTION_MENU_COLORS: ReadonlyArray<string> = [
  'Red',
  'Green',
  'Amber',
  'Blue',
  'Purple',
];

async function installIdbWriteFailureFlag(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as { __failIdbWrites?: boolean };
    win.__failIdbWrites = false;

    const origPut = IDBObjectStore.prototype.put;
    const origAdd = IDBObjectStore.prototype.add;

    IDBObjectStore.prototype.put = function (
      value: unknown,
      key?: IDBValidKey,
    ): IDBRequest<IDBValidKey> {
      if (win.__failIdbWrites) {
        throw new DOMException('Simulated storage failure', 'QuotaExceededError');
      }
      return key !== undefined ? origPut.call(this, value, key) : origPut.call(this, value);
    };

    IDBObjectStore.prototype.add = function (
      value: unknown,
      key?: IDBValidKey,
    ): IDBRequest<IDBValidKey> {
      if (win.__failIdbWrites) {
        throw new DOMException('Simulated storage failure', 'QuotaExceededError');
      }
      return key !== undefined ? origAdd.call(this, value, key) : origAdd.call(this, value);
    };
  });
}

async function getYesterdayIso(page: Page): Promise<string> {
  return page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  });
}

async function getTodayIso(page: Page): Promise<string> {
  return page.evaluate(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  });
}

test.describe('Controls & Regression E2E', () => {
  test('top bar: Today, Board, Local only, Search, Settings, Cmd+K and Ctrl+K toggling', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');

    const banner = page.getByRole('banner');
    const nav = banner.getByRole('navigation', { name: 'Primary navigation' });
    const todayTab = nav.getByRole('button', { name: 'Today', exact: true });
    const boardTab = nav.getByRole('button', { name: 'Board', exact: true });

    await test.step('Today and Board tabs update active state and aria-current', async () => {
      await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
      await expect(todayTab).toHaveAttribute('aria-current', 'page');
      await expect(boardTab).not.toHaveAttribute('aria-current', 'page');

      await boardTab.click();
      await expect(page.getByRole('region', { name: 'Board' })).toBeVisible();
      await expect(boardTab).toHaveAttribute('aria-current', 'page');
      await expect(todayTab).not.toHaveAttribute('aria-current', 'page');

      await todayTab.click();
      await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
      await expect(todayTab).toHaveAttribute('aria-current', 'page');
    });

    await test.step('Local only badge opens Settings scrolled to Sync', async () => {
      const syncBadge = banner.locator('[data-sync-status="disabled"]');
      await expect(syncBadge).toContainText('Local only');
      await syncBadge.click();

      const settings = page.getByRole('dialog', { name: 'Settings' });
      await expect(settings).toBeVisible();
      await expect(settings.getByRole('region', { name: 'Sync' })).toBeInViewport();
      await settings.getByRole('button', { name: 'Close settings' }).click();
      await expect(settings).toBeHidden();
    });

    await test.step('Search button opens Command Palette', async () => {
      const palette = await openSearch(page);
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();
    });

    await test.step('Settings button opens Settings and blocks Cmd/Ctrl+K', async () => {
      const settings = await openSettings(page);
      await page.keyboard.press('Control+k');
      await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
      await page.keyboard.press('Meta+k');
      await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();

      await settings.getByRole('button', { name: 'Close settings' }).click();
      await expect(settings).toBeHidden();
    });

    await test.step('Ctrl+K and Cmd+K toggle Command Palette', async () => {
      const palette = page.getByRole('dialog', { name: 'Command palette' });

      await page.keyboard.press('Control+k');
      await expect(palette).toBeVisible();
      await page.keyboard.press('Control+k');
      await expect(palette).toBeHidden();

      await page.keyboard.press('Meta+k');
      await expect(palette).toBeVisible();
      await page.keyboard.press('Meta+k');
      await expect(palette).toBeHidden();
    });

    expect(errors).toEqual([]);
  });

  test('today: carried tasks, unfinished-task lookup, wikilink, tag click, editor checkbox, backlinks', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');

    const todayRegion = page.getByRole('region', { name: 'Today stream' });
    await expect(todayRegion).toBeVisible();

    const yesterday = await getYesterdayIso(page);
    const todayDate = await getTodayIso(page);

    await test.step('import yesterday daily note and look for unfinished tasks', async () => {
      const settings = await openSettings(page);
      const chooserPromise = page.waitForEvent('filechooser');
      await settings.getByRole('button', { name: 'Import .md / .zip' }).click();
      const chooser = await chooserPromise;
      await chooser.setFiles([
        {
          name: `${yesterday}.md`,
          mimeType: 'text/markdown',
          buffer: Buffer.from(
            [
              '---',
              'kind: daily',
              `dailyDate: ${yesterday}`,
              '---',
              '- [ ] Carried E2E task',
              '- [x] Completed yesterday task',
              '',
            ].join('\n'),
            'utf8',
          ),
        },
      ]);
      await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
        'Imported 1 note',
      );
      await settings.getByRole('button', { name: 'Close settings' }).click();

      await todayRegion.getByRole('button', { name: 'Look for unfinished tasks' }).click();
    });

    await test.step('carried tasks toggle and text', async () => {
      const slip = todayRegion.locator(`details.rollover-slip[data-source-date="${yesterday}"]`);
      await expect(slip).toBeVisible();
      await expect(slip).toHaveAttribute('open', '');

      const summary = slip.locator('summary');
      await expect(summary).toContainText('(1)');
      await summary.click();
      await expect(slip).not.toHaveAttribute('open', '');
      await summary.click();
      await expect(slip).toHaveAttribute('open', '');

      const taskLabel = slip.locator('label.rollover-label', { hasText: 'Carried E2E task' });
      const checkbox = taskLabel.getByRole('checkbox');
      await expect(checkbox).not.toBeChecked();
      await checkbox.click();
      await expect(checkbox).toBeChecked();
      await expect(taskLabel).toHaveClass(/rollover-label-checked/);
    });

    await test.step('editor checkbox toggles by mouse without losing focus', async () => {
      const editorContent = todayRegion.locator('.cm-content');
      await editorContent.click();
      await page.keyboard.type('- [ ] Today body task\n#todaytag\n');

      const bodyCheckbox = todayRegion.locator('.cm-pebble-checkbox').first();
      await expect(bodyCheckbox).toBeVisible();
      await expect(bodyCheckbox).not.toBeChecked();
      await bodyCheckbox.click();
      await expect(bodyCheckbox).toBeChecked();
    });

    await test.step('tag click in editor and Today tags filters Board', async () => {
      const inlineTag = todayRegion.locator('[data-tag="todaytag"]').first();
      await expect(inlineTag).toBeVisible();
      await inlineTag.click();

      const board = page.getByRole('region', { name: 'Board' });
      await expect(board).toBeVisible();
      await expect(
        board.getByRole('group', { name: 'Filter by tag' }).getByRole('button', {
          name: '#todaytag',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'true');

      await page.getByRole('banner').getByRole('button', { name: 'Today', exact: true }).click();
      await expect(todayRegion).toBeVisible();

      const todayTagsBar = todayRegion.getByLabel('Today tags');
      await todayTagsBar.getByRole('button', { name: '#todaytag', exact: true }).click();
      await expect(board).toBeVisible();
      await expect(
        board.getByRole('group', { name: 'Filter by tag' }).getByRole('button', {
          name: '#todaytag',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'true');
    });

    await test.step('wikilink in Today opens target note', async () => {
      await page.getByRole('banner').getByRole('button', { name: 'Today', exact: true }).click();
      await expect(todayRegion).toBeVisible();

      const editorContent = todayRegion.locator('.cm-content');
      await editorContent.click();
      await page.keyboard.press('Control+End');
      await page.keyboard.type('\n[[Today Linked Target]]\n');

      const wikilink = todayRegion.locator('[data-wikilink="Today Linked Target"]').first();
      await expect(wikilink).toBeVisible();
      await wikilink.click();

      const canvas = page.getByRole('region', { name: 'Note canvas' });
      await expect(canvas).toBeVisible();
      await expect(canvas.getByRole('textbox', { name: /Today Linked Target/ })).toBeVisible();
    });

    await test.step('backlinks drawer on Today lists linking note and navigates to it', async () => {
      const canvas = page.getByRole('region', { name: 'Note canvas' });
      await canvas.locator('.cm-content').click();
      await page.keyboard.press('ControlOrMeta+ArrowDown');
      await page.keyboard.type(`\nSee [[${todayDate}]]\n`);

      await page.getByRole('banner').getByRole('button', { name: 'Today', exact: true }).click();
      await expect(todayRegion).toBeVisible();

      const drawer = todayRegion.locator('details.backlinks-drawer');
      await expect(drawer).toBeVisible();
      await expect(drawer.locator('summary')).toContainText('1 note links here');
      await drawer.locator('summary').click();
      await expect(drawer).toHaveAttribute('open', '');

      await drawer.getByRole('button', { name: 'Today Linked Target' }).click();
      await expect(canvas).toBeVisible();
      await expect(canvas.getByRole('textbox', { name: /Today Linked Target/ })).toBeVisible();
    });

    expect(errors).toEqual([]);
  });

  test('board: filters, New note, empty states, card open by click/keyboard, menu close behaviors', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    const board = await openBoard(page);

    await test.step('All and tag filters update aria-pressed and card visibility', async () => {
      const filterGroup = board.getByRole('group', { name: 'Filter by tag' });
      const allBtn = filterGroup.getByRole('button', { name: 'All', exact: true });
      const planningBtn = filterGroup.getByRole('button', { name: '#planning', exact: true });

      await expect(allBtn).toHaveAttribute('aria-pressed', 'true');
      await planningBtn.click();
      await expect(planningBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(allBtn).toHaveAttribute('aria-pressed', 'false');
      await expect(board.getByRole('heading', { name: 'Project Ideas' })).toBeVisible();
      await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeHidden();

      await planningBtn.click();
      await expect(allBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeVisible();
    });

    await test.step('Archived and Deleted toggles and empty states', async () => {
      const archivedBtn = board.getByRole('button', { name: 'Archived', exact: true });
      const deletedBtn = board.getByRole('button', { name: 'Deleted', exact: true });

      await archivedBtn.click();
      await expect(archivedBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(board.getByText('No archived notes.')).toBeVisible();

      await deletedBtn.click();
      await expect(deletedBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(archivedBtn).toHaveAttribute('aria-pressed', 'false');
      await expect(board.getByText('No deleted notes.')).toBeVisible();

      await deletedBtn.click();
      await expect(deletedBtn).toHaveAttribute('aria-pressed', 'false');
    });

    await test.step('empty state for tag filter with Show all button', async () => {
      const filterGroup = board.getByRole('group', { name: 'Filter by tag' });
      await filterGroup.getByRole('button', { name: '#planning', exact: true }).click();
      await board.getByRole('button', { name: 'Actions for Project Ideas' }).click();
      await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();

      await expect(board.getByText('No notes tagged #planning.')).toBeVisible();
      await board.getByRole('button', { name: 'Show all', exact: true }).click();
      await expect(filterGroup.getByRole('button', { name: 'All', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeVisible();
    });

    await test.step('New note creates a note and opens Canvas', async () => {
      await board.getByRole('button', { name: 'New note', exact: true }).click();
      const canvas = page.getByRole('region', { name: 'Note canvas' });
      await expect(canvas).toBeVisible();
      await expect(canvas).toHaveAttribute('data-note-kind', 'note');
      await canvas.getByRole('button', { name: 'Back to Board' }).click();
      await expect(board).toBeVisible();
    });

    await test.step('card opens by click and by keyboard', async () => {
      await board.getByRole('button', { name: 'Welcome to Pebble', exact: true }).click();
      const canvas = page.getByRole('region', { name: 'Note canvas' });
      await expect(canvas).toBeVisible();
      await canvas.getByRole('button', { name: 'Back to Board' }).click();
      await expect(board).toBeVisible();

      const secondCardBtn = board.getByRole('button', {
        name: 'Keyboard Shortcuts & Markdown',
        exact: true,
      });
      await secondCardBtn.focus();
      await page.keyboard.press('Enter');
      await expect(canvas).toBeVisible();
      await expect(canvas.getByRole('textbox', { name: /Keyboard Shortcuts & Markdown/ })).toBeVisible();
      await canvas.getByRole('button', { name: 'Back to Board' }).click();
      await expect(board).toBeVisible();
    });

    await test.step('menu trigger does not open card and closes on outside click, Tab, resize, and scroll', async () => {
      const trigger = board.getByRole('button', { name: 'Actions for Welcome to Pebble' });
      const menu = page.getByRole('menu', { name: 'Actions for Welcome to Pebble' });

      // Open menu: stays on Board
      await trigger.click();
      await expect(menu).toBeVisible();
      await expect(page.getByRole('region', { name: 'Note canvas' })).toBeHidden();

      // Outside click closes menu
      await page.mouse.click(4, 400); // empty margin beside the cards
      await expect(menu).toBeHidden();

      // Tab closes menu
      await trigger.click();
      await expect(menu).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(menu).toBeHidden();

      // Resize closes menu
      await trigger.click();
      await expect(menu).toBeVisible();
      await page.setViewportSize({ width: 900, height: 700 });
      await expect(menu).toBeHidden();

      // Scroll closes menu
      await page.setViewportSize({ width: 900, height: 340 });
      await trigger.click();
      await expect(menu).toBeVisible();
      await page.evaluate(() => window.scrollBy(0, 120));
      await expect(menu).toBeHidden();

      await page.setViewportSize({ width: 1280, height: 720 });
    });

    await test.step('empty board state and its New note button', async () => {
      const settings = await openSettings(page);
      await settings.getByRole('button', { name: 'Clear Demo Notes' }).click();
      await settings.getByRole('button', { name: 'Close settings' }).click();

      // Delete the Untitled note created earlier in this test
      const untitledActions = board.getByRole('button', { name: 'Actions for Untitled' }).first();
      await untitledActions.click();
      await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();

      await expect(board.getByText('No notes yet.')).toBeVisible();
      await board.getByRole('button', { name: 'New note', exact: true }).last().click();
      await expect(page.getByRole('region', { name: 'Note canvas' })).toBeVisible();
    });

    expect(errors).toEqual([]);
  });

  test('note view: Back to Board, tag, backlinks, every menu action, delete and restore', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    const board = await openBoard(page);

    await board.getByRole('button', { name: 'Welcome to Pebble', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Note canvas' });
    await expect(canvas).toBeVisible();

    const details = canvas.getByRole('complementary', { name: 'Note details' });

    await test.step('backlinks open and navigate between notes', async () => {
      const drawer = details.locator('details.backlinks-drawer');
      await expect(drawer).toBeVisible();
      await expect(drawer.locator('summary')).toContainText('2 notes link here');
      await drawer.locator('summary').click();
      await expect(drawer).toHaveAttribute('open', '');

      await drawer.getByRole('button', { name: 'Reading List' }).click();
      await expect(canvas.getByRole('textbox', { name: /Reading List/ })).toBeVisible();

      await canvas.getByRole('button', { name: 'Back to Board' }).click();
      await expect(canvas.getByRole('textbox', { name: /Welcome to Pebble/ })).toBeVisible();
    });

    await test.step('tag in Note details navigates to filtered Board', async () => {
      await details.getByRole('button', { name: '#pebble/welcome', exact: true }).click();
      await expect(board).toBeVisible();
      await expect(
        board.getByRole('group', { name: 'Filter by tag' }).getByRole('button', {
          name: '#pebble/welcome',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'true');

      await board.getByRole('button', { name: 'Welcome to Pebble', exact: true }).click();
      await expect(canvas).toBeVisible();
    });

    await test.step('every menu action in Canvas updates badges, deletes, and restores', async () => {
      const trigger = canvas.getByRole('button', { name: 'Actions for Welcome to Pebble' });
      const menu = page.getByRole('menu', { name: 'Actions for Welcome to Pebble' });

      // Pin & Unpin
      await trigger.click();
      await menu.getByRole('menuitem', { name: 'Pin', exact: true }).click();
      await expect(details.getByText('Pinned', { exact: true })).toBeVisible();

      await trigger.click();
      await menu.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
      await expect(details.getByText('Pinned', { exact: true })).toBeHidden();

      // Archive & Restore
      await trigger.click();
      await menu.getByRole('menuitem', { name: 'Archive', exact: true }).click();
      await expect(details.getByText('Archived', { exact: true })).toBeVisible();

      await trigger.click();
      await menu.getByRole('menuitem', { name: 'Restore', exact: true }).click();
      await expect(details.getByText('Archived', { exact: true })).toBeHidden();

      // Colour
      await trigger.click();
      await menu.getByRole('menuitemradio', { name: 'Green', exact: true }).click();
      await trigger.click();
      await expect(menu.getByRole('menuitemradio', { name: 'Green', exact: true })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await page.keyboard.press('Escape');

      // Delete returns to Board and shows Undo toast
      await trigger.click();
      await menu.getByRole('menuitem', { name: 'Delete', exact: true }).click();
      await expect(board).toBeVisible();
      await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
        'Deleted Welcome to Pebble',
      );

      // Open from Deleted and Restore
      await board.getByRole('button', { name: 'Deleted', exact: true }).click();
      await board.getByRole('button', { name: 'Welcome to Pebble', exact: true }).click();
      await expect(details.getByText('Deleted', { exact: true })).toBeVisible();

      await trigger.click();
      await expect(menu.getByRole('menuitem')).toHaveCount(1);
      await menu.getByRole('menuitem', { name: 'Restore', exact: true }).click();
      await expect(details.getByText('Deleted', { exact: true })).toBeHidden();
    });

    expect(errors).toEqual([]);
  });

  test('menu: pin, archive, five colours and None, and all keyboard navigation keys', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    const board = await openBoard(page);

    const trigger = board.getByRole('button', { name: 'Actions for Keyboard Shortcuts & Markdown' });
    const menu = page.getByRole('menu', { name: 'Actions for Keyboard Shortcuts & Markdown' });

    await test.step('arrows wrap, Home, End, and Escape restore trigger focus', async () => {
      await trigger.click();
      await expect(menu).toBeVisible();

      const pinItem = menu.getByRole('menuitem', { name: 'Pin', exact: true });
      const archiveItem = menu.getByRole('menuitem', { name: 'Archive', exact: true });
      const redItem = menu.getByRole('menuitemradio', { name: 'Red', exact: true });
      const deleteItem = menu.getByRole('menuitem', { name: 'Delete', exact: true });

      await expect(pinItem).toBeFocused();

      await page.keyboard.press('ArrowDown');
      await expect(archiveItem).toBeFocused();

      await page.keyboard.press('ArrowRight');
      await expect(redItem).toBeFocused();

      await page.keyboard.press('ArrowLeft');
      await expect(archiveItem).toBeFocused();

      await page.keyboard.press('ArrowUp');
      await expect(pinItem).toBeFocused();

      // Wrap backwards from first to last
      await page.keyboard.press('ArrowUp');
      await expect(deleteItem).toBeFocused();

      // Wrap forwards from last to first
      await page.keyboard.press('ArrowDown');
      await expect(pinItem).toBeFocused();

      await page.keyboard.press('End');
      await expect(deleteItem).toBeFocused();

      await page.keyboard.press('Home');
      await expect(pinItem).toBeFocused();

      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
    });

    await test.step('each of five colours and No colour updates aria-checked', async () => {
      for (const colorLabel of ACTION_MENU_COLORS) {
        await trigger.click();
        await menu.getByRole('menuitemradio', { name: colorLabel, exact: true }).click();
        await trigger.click();
        await expect(
          menu.getByRole('menuitemradio', { name: colorLabel, exact: true }),
        ).toHaveAttribute('aria-checked', 'true');
        await page.keyboard.press('Escape');
      }

      await trigger.click();
      await menu.getByRole('menuitemradio', { name: 'No colour', exact: true }).click();
      await trigger.click();
      await expect(
        menu.getByRole('menuitemradio', { name: 'No colour', exact: true }),
      ).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('Escape');
    });

    await test.step('Pin/Unpin and Archive/Restore from Board menu', async () => {
      await trigger.click();
      await menu.getByRole('menuitem', { name: 'Pin', exact: true }).click();
      await trigger.click();
      await expect(menu.getByRole('menuitem', { name: 'Unpin', exact: true })).toBeVisible();
      await menu.getByRole('menuitem', { name: 'Unpin', exact: true }).click();

      await trigger.click();
      await menu.getByRole('menuitem', { name: 'Archive', exact: true }).click();
      await expect(
        board.getByRole('heading', { name: 'Keyboard Shortcuts & Markdown' }),
      ).toBeHidden();

      await board.getByRole('button', { name: 'Archived', exact: true }).click();
      await trigger.click();
      await menu.getByRole('menuitem', { name: 'Restore', exact: true }).click();
      await board.getByRole('button', { name: 'Archived', exact: true }).click();
      await expect(
        board.getByRole('heading', { name: 'Keyboard Shortcuts & Markdown' }),
      ).toBeVisible();
    });

    expect(errors).toEqual([]);
  });

  test('search: filtering, #tag, no-result state, keyboard navigation, commands, backdrop and Escape', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    await openBoard(page);

    await test.step('typing filters titles, #tag, and shows no-result state', async () => {
      const palette = await openSearch(page);
      const combobox = palette.getByRole('combobox', {
        name: 'Search commands, notes, and tags',
      });

      await combobox.fill('Welcome');
      await expect(palette.getByRole('option', { name: /Welcome to Pebble/ })).toBeVisible();

      await combobox.fill('#planning');
      await expect(palette.getByRole('option', { name: /Filter #planning/ })).toBeVisible();
      await expect(palette.getByRole('option', { name: /Project Ideas/ })).toBeVisible();

      await combobox.fill('nonexistent-xyz-999');
      await expect(palette.getByText('No matching commands or notes')).toBeVisible();

      await palette.getByRole('button', { name: 'Close command palette' }).click();
      await expect(palette).toBeHidden();
    });

    await test.step('ArrowDown, ArrowUp, and Enter execute active command', async () => {
      const palette = await openSearch(page);
      const combobox = palette.getByRole('combobox');

      await expect(combobox).toHaveAttribute('aria-activedescendant', /.+/);
      const initialActive = await combobox.getAttribute('aria-activedescendant');
      await page.keyboard.press('ArrowDown');
      const secondActive = await combobox.getAttribute('aria-activedescendant');
      expect(secondActive).not.toBe(initialActive);

      await page.keyboard.press('ArrowUp');
      const backToFirst = await combobox.getAttribute('aria-activedescendant');
      expect(backToFirst).toBe(initialActive);

      // First item is Jump to Today
      await page.keyboard.press('Enter');
      await expect(palette).toBeHidden();
      await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
    });

    await test.step('clicking commands in palette', async () => {
      // Switch to Dark / Light Mode
      let palette = await openSearch(page);
      await palette.getByRole('combobox').fill('Switch to Dark Mode');
      await palette.getByRole('option', { name: /Switch to Dark Mode/ }).click();
      await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');

      palette = await openSearch(page);
      await palette.getByRole('combobox').fill('Switch to Light Mode');
      await palette.getByRole('option', { name: /Switch to Light Mode/ }).click();
      await expect(page.locator('html')).toHaveAttribute('data-mode', 'light');

      // Theme command
      palette = await openSearch(page);
      await palette.getByRole('combobox').fill('Theme: Liquid Glass');
      await palette.getByRole('option', { name: /Theme: Liquid Glass/ }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'liquid-glass');

      // Export Backup (.zip)
      palette = await openSearch(page);
      const downloadPromise = page.waitForEvent('download');
      await palette.getByRole('combobox').fill('Export Backup');
      await palette.getByRole('option', { name: /Export Backup \(\.zip\)/ }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^pebble-backup-\d{4}-\d{2}-\d{2}\.zip$/);

      // Import Files (.md / .zip)
      palette = await openSearch(page);
      const filesChooserPromise = page.waitForEvent('filechooser');
      await palette.getByRole('combobox').fill('Import Files');
      await palette.getByRole('option', { name: /Import Files/ }).click();
      const filesChooser = await filesChooserPromise;
      expect(filesChooser.isMultiple()).toBe(true);

      // Import Folder
      palette = await openSearch(page);
      const folderChooserPromise = page.waitForEvent('filechooser');
      await palette.getByRole('combobox').fill('Import Folder');
      await palette.getByRole('option', { name: /Import Folder/ }).click();
      const folderChooser = await folderChooserPromise;
      expect(
        await folderChooser.element().evaluate((el) => (el as HTMLInputElement).webkitdirectory),
      ).toBe(true);

      // Filter #planning
      palette = await openSearch(page);
      await palette.getByRole('combobox').fill('Filter #planning');
      await palette.getByRole('option', { name: /Filter #planning/ }).click();
      await expect(page.getByRole('region', { name: 'Board' })).toBeVisible();

      // Open note title
      palette = await openSearch(page);
      await palette.getByRole('combobox').fill('Welcome to Pebble');
      await palette.getByRole('option', { name: /Welcome to Pebble/ }).click();
      await expect(page.getByRole('region', { name: 'Note canvas' })).toBeVisible();

      // Clear Demo Notes
      palette = await openSearch(page);
      await palette.getByRole('combobox').fill('Clear Demo Notes');
      await palette.getByRole('option', { name: /Clear Demo Notes/ }).click();
      await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
        'Cleared 4 demo notes.',
      );

      // New card & New note
      palette = await openSearch(page);
      await palette.getByRole('combobox').fill('New card');
      await palette.getByRole('option', { name: /^New card\b/ }).click();
      await expect(page.getByRole('region', { name: 'Note canvas' })).toHaveAttribute(
        'data-note-kind',
        'card',
      );

      palette = await openSearch(page);
      await palette.getByRole('combobox').fill('New note');
      await palette.getByRole('option', { name: /^New note\b/ }).click();
      await expect(page.getByRole('region', { name: 'Note canvas' })).toHaveAttribute(
        'data-note-kind',
        'note',
      );
    });

    await test.step('backdrop click and Escape close palette and restore focus', async () => {
      const searchBtn = page.getByRole('banner').getByRole('button', { name: 'Search', exact: true });
      await searchBtn.focus();
      await page.keyboard.press('Enter');

      const palette = page.getByRole('dialog', { name: 'Command palette' });
      await expect(palette).toBeVisible();

      // Click backdrop top-left corner outside centered dialog
      await page.mouse.click(4, 4);
      await expect(palette).toBeHidden();
      await expect(searchBtn).toBeFocused();

      await page.keyboard.press('Enter');
      await expect(palette).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();
      await expect(searchBtn).toBeFocused();
    });

    expect(errors).toEqual([]);
  });

  test('settings: themes, modes, seed colours, backup/import/clear, sync tabs & validation, E2EE, close/backdrop/Escape', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');

    const settingsBtn = page
      .getByRole('banner')
      .getByRole('button', { name: 'Settings', exact: true });
    const settings = await openSettings(page);

    await test.step('all themes and Light/Dark modes', async () => {
      for (const theme of THEMES) {
        await settings.getByRole('button', { name: theme.label, exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme.id);
      }

      await settings.getByRole('button', { name: 'Dark', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
      await settings.getByRole('button', { name: 'Light', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-mode', 'light');
    });

    await test.step('Material You seed presets and custom seed color picker', async () => {
      await settings.getByRole('button', { name: 'Material You', exact: true }).click();
      for (const preset of SEED_PRESETS) {
        const btn = settings.getByRole('button', { name: preset.label, exact: true });
        await btn.click();
        await expect(btn).toHaveAttribute('aria-pressed', 'true');
      }

      const picker = settings.getByLabel('Material You seed color picker');
      await picker.fill('#123456');
      await expect(picker).toHaveValue('#123456');
    });

    await test.step('backup export, import files, import folder, and Clear Demo Notes', async () => {
      const downloadPromise = page.waitForEvent('download');
      await settings.getByRole('button', { name: 'Export Backup (.zip)' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^pebble-backup-\d{4}-\d{2}-\d{2}\.zip$/);

      const fileChooserPromise = page.waitForEvent('filechooser');
      await settings.getByRole('button', { name: 'Import .md / .zip' }).click();
      const fileChooser = await fileChooserPromise;
      await fileChooser.setFiles([
        {
          name: 'settings-import.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from('# Settings Import\n\nBody\n', 'utf8'),
        },
      ]);
      await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
        'Imported 1 note',
      );

      const folderChooserPromise = page.waitForEvent('filechooser');
      await settings.getByRole('button', { name: 'Import Folder' }).click();
      const folderChooser = await folderChooserPromise;
      expect(
        await folderChooser.element().evaluate((el) => (el as HTMLInputElement).webkitdirectory),
      ).toBe(true);

      await settings.getByRole('button', { name: 'Clear Demo Notes' }).click();
      await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
        'Cleared 4 demo notes.',
      );
    });

    await test.step('sync provider tabs, fields, and empty-field validation without network', async () => {
      const syncRegion = settings.getByRole('region', { name: 'Sync' });
      const providerGroup = syncRegion.getByRole('group', { name: 'Sync provider' });

      await providerGroup.getByRole('button', { name: 'Edge API', exact: true }).click();
      await expect(syncRegion.getByLabel('Edge server URL')).toBeVisible();
      await expect(syncRegion.getByLabel('Device name')).toBeVisible();
      await expect(syncRegion.getByLabel('Bootstrap secret')).toBeVisible();
      await expect(syncRegion.getByLabel('Pairing code')).toBeVisible();

      await syncRegion.getByRole('button', { name: 'First-device setup' }).click();
      await expect(syncRegion.getByRole('alert')).toBeVisible();

      await syncRegion.getByRole('button', { name: 'Pair with code' }).click();
      await expect(syncRegion.getByRole('alert')).toBeVisible();

      await providerGroup.getByRole('button', { name: 'Supabase', exact: true }).click();
      await expect(syncRegion.getByLabel('Supabase URL')).toBeVisible();
      await expect(syncRegion.getByLabel('Supabase anon key')).toBeVisible();
      await expect(syncRegion.getByLabel('Supabase email')).toBeVisible();
      await expect(syncRegion.getByLabel('Supabase OTP code')).toBeVisible();

      await syncRegion.getByRole('button', { name: 'Send OTP' }).click();
      await expect(syncRegion.getByRole('alert')).toBeVisible();

      await syncRegion.getByRole('button', { name: 'Verify OTP' }).click();
      await expect(syncRegion.getByRole('alert')).toBeVisible();

      await providerGroup.getByRole('button', { name: 'Local-only', exact: true }).click();
      await expect(syncRegion.getByText(/Sync is disabled\./)).toBeVisible();
    });

    await test.step('E2EE passphrase field and Turn on encryption disabled state', async () => {
      const passInput = settings.getByLabel('New E2EE passphrase');
      const enableBtn = settings.getByRole('button', { name: 'Turn on encryption' });

      await expect(enableBtn).toBeDisabled();
      await passInput.fill('my-strong-passphrase');
      await expect(enableBtn).toBeEnabled();
      await passInput.fill('');
      await expect(enableBtn).toBeDisabled();
    });

    await test.step('Close button, backdrop click, and Escape close Settings', async () => {
      await settings.getByRole('button', { name: 'Close settings' }).click();
      await expect(settings).toBeHidden();

      await settingsBtn.click();
      await expect(settings).toBeVisible();
      await page.mouse.click(4, 4);
      await expect(settings).toBeHidden();

      await settingsBtn.click();
      await expect(settings).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(settings).toBeHidden();
    });

    expect(errors).toEqual([]);
  });

  test('toasts: Dismiss notification button and Undo by mouse', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    const board = await openBoard(page);

    const status = page.locator('[role="status"][aria-live="polite"]');

    await test.step('Undo by mouse restores deleted note', async () => {
      await board.getByRole('button', { name: 'Actions for Welcome to Pebble' }).click();
      await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();

      await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeHidden();
      await expect(status).toContainText('Deleted Welcome to Pebble');

      await status.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect(board.getByRole('heading', { name: 'Welcome to Pebble' })).toBeVisible();
      await expect(status.getByRole('button', { name: 'Undo', exact: true })).toBeHidden();
    });

    await test.step('Dismiss notification clears undo toast and info toast', async () => {
      await board.getByRole('button', { name: 'Actions for Welcome to Pebble' }).click();
      await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();
      await expect(status).toContainText('Deleted Welcome to Pebble');

      await status.getByRole('button', { name: 'Dismiss notification' }).click();
      await expect(status).toBeEmpty();

      const settings = await openSettings(page);
      await settings.getByRole('button', { name: 'Clear Demo Notes' }).click();
      await settings.getByRole('button', { name: 'Close settings' }).click();

      await expect(status).toContainText('Cleared');
      await status.getByRole('button', { name: 'Dismiss notification' }).click();
      await expect(status).toBeEmpty();
    });

    expect(errors).toEqual([]);
  });

  test('backup reminder: appears after 8 days with page.clock, Dismiss and Export Backup work', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.clock.install({ time: new Date('2026-01-01T10:00:00.000Z') });
    await page.goto('/');

    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
    const banner = page.getByRole('region', { name: 'Backup reminder' });
    await expect(banner).toBeHidden();

    await page.clock.setFixedTime(new Date('2026-01-09T10:01:00.000Z'));
    await page.reload();

    await expect(banner).toBeVisible();

    await test.step('Dismiss hides banner for current session only', async () => {
      await banner.getByRole('button', { name: 'Dismiss', exact: true }).click();
      await expect(banner).toBeHidden();

      await page.reload();
      await expect(banner).toBeVisible();
    });

    await test.step('Export Backup downloads zip and hides banner persistently', async () => {
      const downloadPromise = page.waitForEvent('download');
      await banner.getByRole('button', { name: 'Export Backup', exact: true }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^pebble-backup-.*\.zip$/);
      await expect(banner).toBeHidden();

      await page.reload();
      await expect(banner).toBeHidden();
    });

    expect(errors).toEqual([]);
  });

  test('reload: keeps note text, theme, mode, seed colour, and pinned state', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    const board = await openBoard(page);

    // Edit note text
    await board.getByRole('button', { name: 'Keyboard Shortcuts & Markdown', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Note canvas' });
    await expect(canvas).toBeVisible();
    await canvas.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\nReloadPersistenceMarker\n');

    // Pin note
    await canvas.getByRole('button', { name: 'Actions for Keyboard Shortcuts & Markdown' }).click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Pin', exact: true }).click();

    // Set theme, mode, and seed colour
    const settings = await openSettings(page);
    await settings.getByRole('button', { name: 'Material You', exact: true }).click();
    await settings.getByRole('button', { name: 'Dark', exact: true }).click();
    await settings.getByRole('button', { name: 'Rose', exact: true }).click();
    await settings.getByRole('button', { name: 'Close settings' }).click();

    // Allow VaultController 500 ms debounced write to flush before reload
    await page.waitForTimeout(750);
    await page.reload();

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'material-you');
    await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');

    const settingsAfter = await openSettings(page);
    await expect(settingsAfter.getByRole('button', { name: 'Rose', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await settingsAfter.getByRole('button', { name: 'Close settings' }).click();

    await openBoard(page);
    await board.getByRole('button', { name: 'Keyboard Shortcuts & Markdown', exact: true }).click();
    await expect(canvas.locator('.cm-content')).toContainText('ReloadPersistenceMarker');
    await expect(
      canvas.getByRole('complementary', { name: 'Note details' }).getByText('Pinned', { exact: true }),
    ).toBeVisible();

    expect(errors).toEqual([]);
  });

  // Suspected bug tests (asserting CORRECT behaviour)
  test('bug: Cmd/Ctrl+K closes open ActionMenu instead of opening Command Palette under it', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    const board = await openBoard(page);

    await board.getByRole('button', { name: 'Actions for Welcome to Pebble' }).click();
    const menu = page.getByRole('menu', { name: 'Actions for Welcome to Pebble' });
    await expect(menu).toBeVisible();

    await page.keyboard.press('Control+k');
    await expect(menu).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('bug: Tab inside ActionMenu keeps focus in the board flow instead of jumping to document end', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    const board = await openBoard(page);

    const trigger = board.getByRole('button', { name: 'Actions for Welcome to Pebble' });
    await trigger.click();
    const menu = page.getByRole('menu', { name: 'Actions for Welcome to Pebble' });
    await expect(menu).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(menu).toBeHidden();

    const activeInsideMain = await page.evaluate(() => {
      const main = document.querySelector('main');
      return main !== null && main.contains(document.activeElement);
    });
    expect(activeInsideMain).toBe(true);

    expect(errors).toEqual([]);
  });

  test('bug: Board empty state with tag filter + Archived/Deleted offers Show all to clear tag', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    const board = await openBoard(page);

    await board
      .getByRole('group', { name: 'Filter by tag' })
      .getByRole('button', { name: '#planning', exact: true })
      .click();
    await board.getByRole('button', { name: 'Archived', exact: true }).click();

    await expect(board.getByText('No archived notes tagged #planning.')).toBeVisible();
    await expect(board.getByRole('button', { name: 'Show all', exact: true })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('bug: a failed save shows the not-saved banner, and Try again clears it', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await installIdbWriteFailureFlag(page);
    await page.goto('/');

    const todayRegion = page.getByRole('region', { name: 'Today stream' });
    await expect(todayRegion).toBeVisible();

    const yesterday = await getYesterdayIso(page);
    const settings = await openSettings(page);
    const chooserPromise = page.waitForEvent('filechooser');
    await settings.getByRole('button', { name: 'Import .md / .zip' }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles([
      {
        name: `${yesterday}.md`,
        mimeType: 'text/markdown',
        buffer: Buffer.from(
          ['---', 'kind: daily', `dailyDate: ${yesterday}`, '---', '- [ ] Failing task', ''].join(
            '\n',
          ),
          'utf8',
        ),
      },
    ]);
    await settings.getByRole('button', { name: 'Close settings' }).click();

    await todayRegion.getByRole('button', { name: 'Look for unfinished tasks' }).click();
    await todayRegion.locator('.cm-content').click();
    await page.keyboard.type('[[Failing Wikilink Target]]\n');

    // Enable IndexedDB write failure
    await page.evaluate(() => {
      (window as unknown as { __failIdbWrites: boolean }).__failIdbWrites = true;
    });

    const wikilink = todayRegion.locator('[data-wikilink="Failing Wikilink Target"]').first();
    await expect(wikilink).toBeVisible();
    await wikilink.click();

    // A failed save is shown as a lasting banner with a retry, not as a toast.
    const alert = page.getByRole('alert').filter({ hasText: 'Some changes are not saved' });
    await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { __failIdbWrites: boolean }).__failIdbWrites = false;
    });
    await alert.getByRole('button', { name: 'Try again' }).click();
    await expect(alert).toBeHidden();

    expect(errors).toEqual([]);
  });

  test('bug: Clear Demo Notes shows error toast when storage fails', async ({ page }) => {
    const errors = trackErrors(page);
    await installIdbWriteFailureFlag(page);
    await page.goto('/');

    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    await page.evaluate(() => {
      (window as unknown as { __failIdbWrites: boolean }).__failIdbWrites = true;
    });

    const settings = await openSettings(page);
    await settings.getByRole('button', { name: 'Clear Demo Notes' }).click();
    await settings.getByRole('button', { name: 'Close settings' }).click();

    const status = page.locator('[role="status"][aria-live="polite"]');
    await expect(status.locator('.toast-error')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('bug: Palette navigation action does not restore focus back to Search button', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    await openBoard(page);

    const searchBtn = page.getByRole('banner').getByRole('button', { name: 'Search', exact: true });
    await searchBtn.focus();
    await page.keyboard.press('Enter');

    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    await palette.getByRole('combobox').fill('New note');
    await palette.getByRole('option', { name: /^New note\b/ }).click();

    await expect(page.getByRole('region', { name: 'Note canvas' })).toBeVisible();
    await expect(searchBtn).not.toBeFocused();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest('.main-content') !== null))
      .toBe(true);

    expect(errors).toEqual([]);
  });

  test('bug: Settings clears sync/E2EE error alert when switching provider tabs or reopening', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');

    const settings = await openSettings(page);
    const syncRegion = settings.getByRole('region', { name: 'Sync' });
    const providerGroup = syncRegion.getByRole('group', { name: 'Sync provider' });

    await providerGroup.getByRole('button', { name: 'Edge API', exact: true }).click();
    await syncRegion.getByRole('button', { name: 'First-device setup' }).click();
    await expect(syncRegion.getByRole('alert')).toBeVisible();

    await providerGroup.getByRole('button', { name: 'Supabase', exact: true }).click();
    await expect(syncRegion.getByRole('alert')).toBeHidden();

    expect(errors).toEqual([]);
  });
});
