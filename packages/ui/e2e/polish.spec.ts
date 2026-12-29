import { expect, test, type Locator, type Page } from '@playwright/test';
import { openBoard, openSearch, openSettings, trackErrors } from './helpers';

async function expectNoHorizontalScroll(page: Page, screen: string): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `${screen}: document scrollWidth <= clientWidth`).toBeLessThanOrEqual(
    clientWidth,
  );
}

async function expectInViewport(locator: Locator, label: string): Promise<void> {
  await expect(locator, `${label}: visible`).toBeVisible();
  const inside = await locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.left >= -1 &&
      rect.top >= -1 &&
      rect.right <= window.innerWidth + 1 &&
      rect.bottom <= window.innerHeight + 1
    );
  });
  expect(inside, `${label}: inside viewport`).toBe(true);
}

test.describe('Polish E2E', () => {
  test('command palette ignores Enter while IME is composing', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');

    const palette = await openSearch(page);
    const combobox = palette.getByRole('combobox', {
      name: 'Search commands, notes, and tags',
    });

    await combobox.evaluate((el) => {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        keyCode: 229,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
    });

    await expect(palette).toBeVisible();

    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('command palette caps visible results at 50 and shows count status line', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');

    const fixtures = Array.from({ length: 60 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      return {
        name: `polish-note-${num}.md`,
        mimeType: 'text/markdown',
        buffer: Buffer.from(`---\nkind: note\n---\n# Polish Note ${num}\n\nBody ${num}.\n`, 'utf8'),
      };
    });

    const settings = await openSettings(page);
    const chooserPromise = page.waitForEvent('filechooser');
    await settings.getByRole('button', { name: 'Import .md / .zip' }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles(fixtures);
    await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
      'Imported 60 notes',
    );
    await settings.getByRole('button', { name: 'Close settings' }).click();

    const palette = await openSearch(page);
    await expect(palette.getByRole('option')).toHaveCount(50);

    const statusLine = palette.getByRole('status');
    await expect(statusLine).toBeVisible();
    await expect(statusLine).toHaveText(/^Showing 50 of \d+\. Type more to narrow it down\.$/);

    await palette.getByRole('combobox').fill('Polish Note 01');
    await expect(palette.getByRole('option')).toHaveCount(1);
    await expect(statusLine).toBeHidden();

    expect(errors).toEqual([]);
  });

  test('checkbox accessible name includes task text and falls back when empty', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.goto('/');

    const todayRegion = page.getByRole('region', { name: 'Today stream' });
    const editorContent = todayRegion.locator('.cm-content');
    await editorContent.click();
    await page.keyboard.type('- [ ] Buy milk\n- [ ] \n');

    const milkBox = todayRegion.getByRole('checkbox', { name: 'Mark "Buy milk" complete' });
    await expect(milkBox).toBeVisible();
    await expect(milkBox).not.toBeChecked();

    await milkBox.click();
    const milkBoxChecked = todayRegion.getByRole('checkbox', {
      name: 'Mark "Buy milk" incomplete',
    });
    await expect(milkBoxChecked).toBeVisible();
    await expect(milkBoxChecked).toBeChecked();

    const emptyBox = todayRegion.getByRole('checkbox', { name: 'Mark task complete' });
    await expect(emptyBox).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('settings text inputs compute to >= 16px', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');

    const settings = await openSettings(page);
    const syncRegion = settings.getByRole('region', { name: 'Sync' });
    const providerGroup = syncRegion.getByRole('group', { name: 'Sync provider' });

    const checkInputs = async (context: string): Promise<void> => {
      const sizes = await settings.evaluate(() => {
        const els = document.querySelectorAll(
          '[role="dialog"] input[type="text"], [role="dialog"] input[type="url"], [role="dialog"] input[type="password"], [role="dialog"] input[type="email"], [role="dialog"] select, [role="dialog"] textarea',
        );
        return Array.from(els).map((el) => ({
          label: el.getAttribute('aria-label') ?? el.tagName,
          fontSize: parseFloat(getComputedStyle(el).fontSize),
        }));
      });
      expect(sizes.length, `${context}: expected at least one input`).toBeGreaterThan(0);
      for (const item of sizes) {
        expect(item.fontSize, `${context}: ${item.label} >= 16px`).toBeGreaterThanOrEqual(16);
      }
    };

    await checkInputs('Local-only');
    await providerGroup.getByRole('button', { name: 'Edge API', exact: true }).click();
    await checkInputs('Edge API');
    await providerGroup.getByRole('button', { name: 'Supabase', exact: true }).click();
    await checkInputs('Supabase');

    expect(errors).toEqual([]);
  });

  test('sync button keeps focus with aria-disabled while syncing', async ({ page }) => {
    let holdPull = false;
    let releasePull = (): void => {};
    await page.route('https://sync.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      const reply = (body: unknown) =>
        route.fulfill({ json: body, headers: { 'Access-Control-Allow-Origin': '*' } });
      const vaultId = '5f0c7c9e-3f0b-4a57-9d43-0d6b1f1f2a10';
      const e2ee = { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null };
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization',
            'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
          },
        });
      } else if (path === '/v1/pair/claim') {
        await reply({ token: 't', deviceId: 'd', vaultId, e2ee });
      } else if (path === '/v1/vault') {
        await reply({ vaultId, e2ee });
      } else if (path === '/v1/sync/pull') {
        if (holdPull) {
          await new Promise<void>((resolve) => {
            releasePull = resolve;
          });
        }
        await reply({ updates: [], registry: [], latestSeq: 0, hasMore: false });
      } else if (path === '/v1/sync/push') {
        const body = route.request().postDataJSON() as {
          updates: Array<{ clientUpdateId: string }>;
        };
        await reply({ ackIds: body.updates.map((u) => u.clientUpdateId), latestSeq: 0 });
      } else {
        await reply({ ok: true });
      }
    });

    await page.goto('/');
    const settings = await openSettings(page);
    const sync = settings.getByRole('region', { name: 'Sync' });
    await sync.getByRole('button', { name: 'Edge API', exact: true }).click();
    await sync.getByLabel('Edge server URL').fill('https://sync.test');
    await sync.getByLabel('Pairing code').fill('ABCD-1234');
    await sync.getByRole('button', { name: 'Pair with code' }).click();
    await expect(sync.getByText('Paired and synced.')).toBeVisible();
    await settings.getByRole('button', { name: 'Close settings' }).click();

    const badge = page.locator('.sync-status-btn');
    await expect(badge).toHaveAttribute('data-sync-status', 'synced');
    holdPull = true;
    await badge.focus();
    await page.keyboard.press('Enter');
    await expect(badge).toHaveAttribute('aria-disabled', 'true');
    await expect(badge).toBeFocused();
    holdPull = false;
    releasePull();
    await expect(badge).not.toHaveAttribute('aria-disabled', 'true');
    await expect(badge).toBeFocused();
  });

  const compactViewports: ReadonlyArray<{
    name: string;
    viewport: { width: number; height: number };
    deviceScaleFactor?: number;
    hasTouch?: boolean;
  }> = [
    { name: '320x568', viewport: { width: 320, height: 568 }, hasTouch: true },
    {
      name: '640x400-zoom200',
      viewport: { width: 640, height: 400 },
      deviceScaleFactor: 2,
    },
  ];

  for (const vp of compactViewports) {
    test(`no sideways scroll and main buttons in viewport (${vp.name})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: vp.viewport,
        ...(vp.deviceScaleFactor !== undefined ? { deviceScaleFactor: vp.deviceScaleFactor } : {}),
        ...(vp.hasTouch !== undefined ? { hasTouch: vp.hasTouch } : {}),
      });
      const page = await context.newPage();
      const errors = trackErrors(page);

      try {
        await page.goto('/');
        const banner = page.getByRole('banner');
        const nav = banner.getByRole('navigation', { name: 'Primary navigation' });

        // 1. Today
        await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
        await expectNoHorizontalScroll(page, `${vp.name} Today`);
        await expectInViewport(
          nav.getByRole('button', { name: 'Today', exact: true }),
          `${vp.name} Today nav`,
        );
        await expectInViewport(
          nav.getByRole('button', { name: 'Board', exact: true }),
          `${vp.name} Board nav`,
        );
        await expectInViewport(
          banner.getByRole('button', { name: 'Search', exact: true }),
          `${vp.name} Search btn`,
        );
        await expectInViewport(
          banner.getByRole('button', { name: 'Settings', exact: true }),
          `${vp.name} Settings btn`,
        );

        // 2. Board
        const board = await openBoard(page);
        await expectNoHorizontalScroll(page, `${vp.name} Board`);
        await expectInViewport(
          board.getByRole('button', { name: 'New note', exact: true }),
          `${vp.name} New note btn`,
        );

        // 3. Note
        await board.getByRole('button', { name: 'Welcome to Pebble', exact: true }).click();
        const canvas = page.getByRole('region', { name: 'Note canvas' });
        await expect(canvas).toBeVisible();
        await expectNoHorizontalScroll(page, `${vp.name} Note`);
        await expectInViewport(
          canvas.getByRole('button', { name: 'Back to Board', exact: true }),
          `${vp.name} Back to Board`,
        );
        await expectInViewport(
          canvas.getByRole('button', { name: 'Actions for Welcome to Pebble' }),
          `${vp.name} Note actions`,
        );

        // 4. Settings
        const settings = await openSettings(page);
        await expectNoHorizontalScroll(page, `${vp.name} Settings`);
        await expectInViewport(
          settings.getByRole('button', { name: 'Close settings' }),
          `${vp.name} Close settings`,
        );
        await settings.getByRole('button', { name: 'Close settings' }).click();
        await expect(settings).toBeHidden();

        // 5. Search
        const palette = await openSearch(page);
        await expectNoHorizontalScroll(page, `${vp.name} Search`);
        await expectInViewport(
          palette.getByRole('button', { name: 'Close command palette' }),
          `${vp.name} Close search`,
        );
        await expectInViewport(palette.getByRole('combobox'), `${vp.name} Search combobox`);

        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});
