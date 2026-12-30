import { expect, test, type Page } from '@playwright/test';
import {
  THEMES,
  importNotes,
  openBoard,
  openSearch,
  openSettings,
  setTheme,
  trackErrors,
} from './helpers';

test.skip(
  Boolean(process.env.CI) || process.platform !== 'darwin',
  'Screenshot baselines depend on OS font rendering; skipped on CI and non-darwin platforms.',
);

const FIXED_TIME = new Date(2026, 11, 21, 9, 0, 0);
/** The fixture title has 200 characters; Pebble keeps the first 120 as the title. */
const LONG_TITLE_200 = `${'LongTitle'.repeat(22)}AB`.slice(0, 120);

const LOOSE_SHEETS_VIEWPORTS: ReadonlyArray<{
  name: string;
  viewport: { width: number; height: number };
  hasTouch: boolean;
}> = [
  { name: '1120x760', viewport: { width: 1120, height: 760 }, hasTouch: false },
  { name: '411x880', viewport: { width: 411, height: 880 }, hasTouch: true },
];

const OTHER_THEMES = THEMES.filter((t) => t.id !== 'loose-sheets');

async function setupFrozenApp(
  page: Page,
  themeLabel: string,
  mode: 'Light' | 'Dark',
): Promise<void> {
  await page.clock.install({ time: FIXED_TIME });
  await page.clock.setFixedTime(FIXED_TIME);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
  await setTheme(page, themeLabel, mode);
  await importNotes(page);
  await dismissToasts(page);
}

async function dismissToasts(page: Page): Promise<void> {
  const status = page.locator('[role="status"][aria-live="polite"]');
  const dismissButtons = status.getByRole('button', { name: 'Dismiss notification' });
  while ((await dismissButtons.count()) > 0) {
    await dismissButtons.first().click();
  }
  await expect(status).toBeEmpty();
}

async function snap(page: Page, name: string, dismissToast = true): Promise<void> {
  if (dismissToast) {
    await dismissToasts(page);
  }
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot(name, {
    animations: 'disabled',
    caret: 'hide',
    maxDiffPixelRatio: 0.002,
  });
}

async function ensureBoardNormal(page: Page): Promise<void> {
  const board = await openBoard(page);
  const archivedBtn = board.getByRole('button', { name: 'Archived', exact: true });
  if ((await archivedBtn.getAttribute('aria-pressed')) === 'true') {
    await archivedBtn.click();
    await expect(archivedBtn).toHaveAttribute('aria-pressed', 'false');
  }
  const deletedBtn = board.getByRole('button', { name: 'Deleted', exact: true });
  if ((await deletedBtn.getAttribute('aria-pressed')) === 'true') {
    await deletedBtn.click();
    await expect(deletedBtn).toHaveAttribute('aria-pressed', 'false');
  }
  const allBtn = board.getByRole('group', { name: 'Filter by tag' }).getByRole('button', {
    name: 'All',
    exact: true,
  });
  if ((await allBtn.getAttribute('aria-pressed')) !== 'true') {
    await allBtn.click();
    await expect(allBtn).toHaveAttribute('aria-pressed', 'true');
  }
}

async function goToTodayWithCarriedTasksAndText(page: Page): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'Today', exact: true }).click();
  const today = page.getByRole('region', { name: 'Today stream' });
  await expect(today).toBeVisible();

  const slip = today.locator('details.rollover-slip');
  if ((await slip.count()) === 0) {
    await today.getByRole('button', { name: 'Look for unfinished tasks' }).click();
  }
  await expect(slip.first()).toBeVisible();

  const editorContent = today.locator('.cm-content');
  await expect(editorContent).toBeVisible();
  const currentText = await editorContent.innerText();
  if (!currentText.includes('Today visual check')) {
    await editorContent.click();
    await page.keyboard.type('Today visual check\n- [ ] Review carried items\n#today\n');
    await expect(editorContent).toContainText('Today visual check');
  }
}

async function goToBoard(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  await expect(page.getByRole('region', { name: 'Board' }).locator('.board-card').first()).toBeVisible();
}

async function goToBoardWithOpenMenu(page: Page): Promise<void> {
  await goToBoard(page);
  const board = page.getByRole('region', { name: 'Board' });
  await board.locator('.board-card').first().getByRole('button', { name: /^Actions for / }).click();
  await expect(page.getByRole('menu')).toBeVisible();
}

async function goToBoardEmptyFilter(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  const planningBtn = board
    .getByRole('group', { name: 'Filter by tag' })
    .getByRole('button', { name: '#planning', exact: true });
  await planningBtn.click();
  await expect(planningBtn).toHaveAttribute('aria-pressed', 'true');

  const projectIdeasActions = board.getByRole('button', { name: 'Actions for Project Ideas' });
  if ((await projectIdeasActions.count()) > 0) {
    await projectIdeasActions.click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await dismissToasts(page);
  }
  await expect(board.getByText('No notes tagged #planning.')).toBeVisible();
}

async function goToArchived(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  const archivedBtn = board.getByRole('button', { name: 'Archived', exact: true });
  await archivedBtn.click();
  await expect(archivedBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(board.getByRole('heading', { name: 'Archived Fixture Note' })).toBeVisible();
}

async function goToDeleted(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  const deletedBtn = board.getByRole('button', { name: 'Deleted', exact: true });
  await deletedBtn.click();
  await expect(deletedBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(board.locator('.board-card').first()).toBeVisible();
}

async function goToNote(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  await board.getByRole('button', { name: 'Pinned Fixture Note', exact: true }).click();
  const canvas = page.getByRole('region', { name: 'Note canvas' });
  await expect(canvas).toBeVisible();
  await expect(canvas.locator('.cm-content')).toContainText('Pinned Fixture Note');
}

async function goToNote200CharTitle(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  await board.getByRole('button', { name: LONG_TITLE_200, exact: true }).click();
  const canvas = page.getByRole('region', { name: 'Note canvas' });
  await expect(canvas).toBeVisible();
  await expect(canvas.locator('.cm-content')).toContainText('Body under long title.');
}

async function goToSearchOpen(page: Page): Promise<void> {
  const palette = await openSearch(page);
  await expect(palette.getByRole('combobox')).toBeVisible();
}

async function goToSearchNoResult(page: Page): Promise<void> {
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  if (!(await palette.isVisible())) {
    await openSearch(page);
  }
  const combobox = palette.getByRole('combobox', {
    name: 'Search commands, notes, and tags',
  });
  await combobox.fill('nonexistent-xyz-999');
  await expect(palette.getByText('No matching commands or notes')).toBeVisible();
}

async function goToSettingsTop(page: Page): Promise<void> {
  const settings = await openSettings(page);
  await settings.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(settings.getByRole('heading', { name: 'Settings' })).toBeVisible();
}

async function goToSettingsScrolledToEnd(page: Page): Promise<void> {
  const settings = page.getByRole('dialog', { name: 'Settings' });
  if (!(await settings.isVisible())) {
    await openSettings(page);
  }
  // The sheet can still grow while fonts load: scroll until the end stays the end.
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      settings.evaluate((el) => {
        const wasAtEnd = el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
        el.scrollTop = el.scrollHeight;
        return wasAtEnd;
      }),
    )
    .toBe(true);
  await expect(settings.getByRole('button', { name: 'Turn on encryption' })).toBeVisible();
}

async function goToToastVisible(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  await board.getByRole('button', { name: 'Actions for Only Title Note' }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
    'Deleted Only Title Note',
  );
}

for (const vp of LOOSE_SHEETS_VIEWPORTS) {
  test.describe(`Screens — Loose Sheets (${vp.name})`, () => {
    test.use({ viewport: vp.viewport, hasTouch: vp.hasTouch });

    for (const mode of ['Light', 'Dark'] as const) {
      test(`Loose Sheets ${mode} — all screens`, async ({ page }) => {
        test.setTimeout(90_000);
        const errors = trackErrors(page);
        await setupFrozenApp(page, 'Loose Sheets', mode);
        const prefix = `loose-sheets-${mode.toLowerCase()}-${vp.name}`;

        await goToTodayWithCarriedTasksAndText(page);
        await snap(page, `${prefix}-01-today.png`);

        await goToBoard(page);
        await snap(page, `${prefix}-02-board.png`);

        await goToBoardWithOpenMenu(page);
        await snap(page, `${prefix}-03-board-menu.png`);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menu')).toBeHidden();

        await goToBoardEmptyFilter(page);
        await snap(page, `${prefix}-04-board-empty-filter.png`);

        await goToArchived(page);
        await snap(page, `${prefix}-05-archived.png`);

        await goToDeleted(page);
        await snap(page, `${prefix}-06-deleted.png`);

        await goToNote(page);
        await snap(page, `${prefix}-07-note.png`);

        await goToNote200CharTitle(page);
        await snap(page, `${prefix}-08-note-200-title.png`);

        await goToSearchOpen(page);
        await snap(page, `${prefix}-09-search-open.png`);

        await goToSearchNoResult(page);
        await snap(page, `${prefix}-10-search-no-result.png`);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();

        await goToSettingsTop(page);
        await snap(page, `${prefix}-11-settings-top.png`);

        await goToSettingsScrolledToEnd(page);
        await snap(page, `${prefix}-12-settings-end.png`);
        await page
          .getByRole('dialog', { name: 'Settings' })
          .getByRole('button', { name: 'Close settings' })
          .click();
        await expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden();

        await goToToastVisible(page);
        await snap(page, `${prefix}-13-toast-visible.png`, false);

        expect(errors).toEqual([]);
      });
    }
  });
}

test.describe('Screens — Other Themes (1120x760)', () => {
  test.use({ viewport: { width: 1120, height: 760 }, hasTouch: false });

  for (const theme of OTHER_THEMES) {
    for (const mode of ['Light', 'Dark'] as const) {
      test(`${theme.label} ${mode} — Today, Board, Note, Settings`, async ({ page }) => {
        test.setTimeout(90_000);
        const errors = trackErrors(page);
        await setupFrozenApp(page, theme.label, mode);
        const prefix = `${theme.id}-${mode.toLowerCase()}-1120x760`;

        await goToTodayWithCarriedTasksAndText(page);
        await snap(page, `${prefix}-today.png`);

        await goToBoard(page);
        await snap(page, `${prefix}-board.png`);

        await goToNote(page);
        await snap(page, `${prefix}-note.png`);

        await goToSettingsTop(page);
        await snap(page, `${prefix}-settings.png`);

        expect(errors).toEqual([]);
      });
    }
  }
});
