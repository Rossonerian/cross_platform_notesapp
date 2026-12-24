import AxeBuilder from '@axe-core/playwright';
import { zipVault, type VaultFile } from '@pebble/core';
import { expect, test, type Page } from '@playwright/test';

const THEME_LABELS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'loose-sheets', label: 'Loose Sheets' },
  { id: 'liquid-glass', label: 'Liquid Glass' },
  { id: 'material-you', label: 'Material You' },
  { id: 'pixel-art', label: 'Pixel Art' },
  { id: 'vector-art', label: 'Vector Art' },
];

const MODES: ReadonlyArray<{ id: 'light' | 'dark'; label: string }> = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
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

async function importViaSettings(
  page: Page,
  files: Array<{ name: string; mimeType: string; buffer: Buffer }>,
): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();

  const chooserPromise = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Import .md / .zip' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles(files);

  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await expect(dialog).toBeHidden();
}

test.describe('Pebble M1 Web App E2E', () => {
  test('seed notes, explicit card/note creation, Board <-> Canvas, wikilinks, and body checkbox toggle', async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');

    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    // Navigate to Board and verify seed notes
    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Board' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Welcome to Pebble' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Keyboard Shortcuts & Markdown' })).toBeVisible();

    // Explicit New Card creation (kind: 'card') via Search
    await page.getByRole('banner').getByRole('button', { name: 'Search', exact: true }).click();
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    await palette.getByRole('combobox').fill('New card');
    await palette.getByRole('option', { name: /^New card\b/ }).click();
    const canvas = page.getByRole('region', { name: 'Note canvas' });
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute('data-note-kind', 'card');
    await canvas.getByRole('button', { name: 'Back to Board' }).click();

    // Explicit New Note creation (kind: 'note')
    await page.getByRole('button', { name: 'New note', exact: true }).click();
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute('data-note-kind', 'note');

    // Type a [[link]] in Canvas and open/create target via click
    const editorContent = canvas.locator('.cm-content');
    await editorContent.click();
    await page.keyboard.type('# E2E Note\n\nLink to [[E2E Linked Target]]');
    const wikilink = canvas.locator('.cm-pebble-wikilink', { hasText: 'E2E Linked Target' });
    await expect(wikilink).toBeVisible();
    await wikilink.click();
    await expect(canvas.getByRole('textbox', { name: /E2E Linked Target/ })).toBeVisible();

    // Back returns to previous note, then Back again returns to Board -> open Welcome to Pebble -> toggle body checkbox
    await canvas.getByRole('button', { name: 'Back to Board' }).click();
    await expect(canvas.getByRole('textbox', { name: /E2E Note/ })).toBeVisible();
    await canvas.getByRole('button', { name: 'Back to Board' }).click();
    await page.getByRole('heading', { name: 'Welcome to Pebble' }).click();
    await expect(canvas).toBeVisible();

    const firstCheckbox = canvas.locator('.cm-pebble-checkbox').first();
    await expect(firstCheckbox).toBeVisible();
    const wasChecked = await firstCheckbox.isChecked();
    await firstCheckbox.click();
    await expect(firstCheckbox).toBeChecked({ checked: !wasChecked });

    expect(errors).toEqual([]);
  });

  test('rollover from imported yesterday daily .md, expand/collapse Carried from, toggle checkbox, and reload persistence', async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    const yesterday = await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    });

    const yesterdayMd = [
      '---',
      'kind: daily',
      `dailyDate: ${yesterday}`,
      '---',
      '- [ ] Rollover E2E task',
      '- [x] Already finished task',
      '',
    ].join('\n');

    await importViaSettings(page, [
      {
        name: `${yesterday}.md`,
        mimeType: 'text/markdown',
        buffer: Buffer.from(yesterdayMd, 'utf8'),
      },
    ]);

    const status = page.locator('[role="status"][aria-live="polite"]');
    await expect(status).toContainText('Imported 1 note');

    await page.getByRole('button', { name: 'Look for unfinished tasks' }).click();

    const carriedDetails = page.locator(`details.rollover-slip[data-source-date="${yesterday}"]`);
    await expect(carriedDetails).toBeVisible();
    await expect(carriedDetails).toHaveAttribute('open', '');

    // Collapse and re-expand rollover slip
    const summary = carriedDetails.locator('summary');
    await summary.click();
    await expect(carriedDetails).not.toHaveAttribute('open', '');
    await summary.click();
    await expect(carriedDetails).toHaveAttribute('open', '');

    // Toggle carried checkbox and verify reload persistence
    const carriedCheckbox = carriedDetails.locator('input[type="checkbox"]').first();
    await expect(carriedCheckbox).not.toBeChecked();
    await carriedCheckbox.click();
    await expect(carriedCheckbox).toBeChecked();

    // Wait for debounced write + flush
    await page.waitForTimeout(700);
    await page.reload();

    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
    const persistedDetails = page.locator(`details.rollover-slip[data-source-date="${yesterday}"]`);
    await expect(persistedDetails).toBeVisible();
    await expect(persistedDetails.locator('input[type="checkbox"]').first()).toBeChecked();

    expect(errors).toEqual([]);
  });

  test('Obsidian frontmatter import toast and malformed-file error toast', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    const obsidianMd = [
      '---',
      'aliases:',
      '  - Obs Note',
      'tags:',
      '  - obsidian',
      '  - knowledge/base',
      '---',
      '# Obsidian Imported Note',
      '',
      'Imported from an Obsidian vault.',
      '',
    ].join('\n');

    await importViaSettings(page, [
      {
        name: 'obsidian-note.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from(obsidianMd, 'utf8'),
      },
    ]);

    const status = page.locator('[role="status"][aria-live="polite"]');
    await expect(status).toContainText('Imported 1 note');

    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Obsidian Imported Note' })).toBeVisible();

    // Malformed .zip triggers error toast
    await importViaSettings(page, [
      {
        name: 'corrupted.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from('not-a-valid-zip-archive', 'utf8'),
      },
    ]);
    await expect(status).toContainText('Import failed');

    expect(errors).toEqual([]);
  });

  test('CommandPalette navigation, theme/mode/seed switching, and export -> import .zip round-trip', async ({
    page,
  }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    // Cmd/Ctrl+K CommandPalette navigation
    const shortcut = process.platform === 'darwin' ? 'Meta+k' : 'Control+k';
    await page.keyboard.press(shortcut);
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();

    const combo = palette.getByRole('combobox');
    await combo.fill('Welcome to Pebble');
    await combo.press('Enter');
    await expect(page.getByRole('region', { name: 'Note canvas' })).toBeVisible();

    // Theme x mode sweep + Material You seed color change
    await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();

    for (const theme of THEME_LABELS) {
      await settings.getByRole('button', { name: theme.label, exact: true }).click();
      for (const mode of MODES) {
        await settings.getByRole('button', { name: mode.label, exact: true }).click();
        const attrs = await page.evaluate(() => ({
          theme: document.documentElement.dataset.theme,
          mode: document.documentElement.dataset.mode,
        }));
        expect(attrs).toEqual({ theme: theme.id, mode: mode.id });
      }
    }

    await settings.getByRole('button', { name: 'Material You', exact: true }).click();
    const beforeAccent = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--accent'),
    );
    await settings.getByRole('button', { name: 'Ocean', exact: true }).click();
    const afterAccent = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--accent'),
    );
    expect(afterAccent).not.toBe(beforeAccent);

    // Export -> Import .zip round-trip
    const downloadPromise = page.waitForEvent('download');
    await settings.getByRole('button', { name: 'Export Backup (.zip)' }).click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();
    await settings.getByRole('button', { name: 'Close settings' }).click();

    if (downloadPath !== null) {
      const fs = await import('node:fs/promises');
      const zipBuffer = await fs.readFile(downloadPath);
      await importViaSettings(page, [
        {
          name: download.suggestedFilename(),
          mimeType: 'application/zip',
          buffer: zipBuffer,
        },
      ]);
      const status = page.locator('[role="status"][aria-live="polite"]');
      await expect(status).toContainText(/Imported \d+ notes?/);
    }

    expect(errors).toEqual([]);
  });

  test('1,000-note cold-start < 1500 ms and typing latency p95 < 16 ms', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    const files: VaultFile[] = [];
    for (let i = 0; i < 1000; i++) {
      files.push({
        path: `notes/perf-${i}.md`,
        content: `# Perf Note ${i}\n\nQuick benchmark body ${i} #perf\n`,
      });
    }
    const zipBytes = zipVault(files);

    await importViaSettings(page, [
      {
        name: 'perf-1000.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(zipBytes),
      },
    ]);
    await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
      'Imported 1000 notes',
      { timeout: 30000 },
    );

    // Measure cold-start to interactive on reload
    const startMs = Date.now();
    await page.reload();
    await expect(page.locator('.cm-content')).toBeVisible();
    const coldStartMs = Date.now() - startMs;
    expect(coldStartMs).toBeLessThan(1500);

    // Measure in-browser typing latency p95 < 16 ms across 25 keystrokes
    const editorContent = page.locator('.cm-content');
    await editorContent.click();

    await page.evaluate(() => {
      const win = window as unknown as { __pebbleLatencies?: number[] };
      win.__pebbleLatencies = [];
      const target = document.querySelector('.cm-content');
      if (!target) return;
      let keyDownTs = 0;
      target.addEventListener('keydown', () => {
        keyDownTs = performance.now();
      });
      target.addEventListener('input', () => {
        if (keyDownTs > 0) {
          win.__pebbleLatencies?.push(performance.now() - keyDownTs);
          keyDownTs = 0;
        }
      });
    });

    await page.keyboard.type('abcdefghijklmnopqrstuvwxy', { delay: 20 });

    const latencies = await page.evaluate(() => {
      const win = window as unknown as { __pebbleLatencies?: number[] };
      return win.__pebbleLatencies ?? [];
    });
    expect(latencies.length).toBeGreaterThanOrEqual(20);
    const sorted = [...latencies].sort((a, b) => a - b);
    const p95Index = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    const p95 = sorted[p95Index] ?? 0;
    expect(p95).toBeLessThan(16);

    // Navigate to Board and verify virtualization (< 60 DOM cards), filter/pin toggle, and window scroll
    await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
    const board = page.getByRole('region', { name: 'Board' });
    await expect(board).toBeVisible();
    await expect(board.locator('.board-card').first()).toBeVisible();

    const initialCardCount = await board.locator('.board-card').count();
    expect(initialCardCount).toBeGreaterThan(0);
    expect(initialCardCount).toBeLessThan(60);

    // Filter toggle
    const filterGroup = board.getByRole('group', { name: 'Filter by tag' });
    await filterGroup.getByRole('button', { name: '#perf', exact: true }).click();
    await expect(filterGroup.getByRole('button', { name: '#perf', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const filteredCount = await board.locator('.board-card').count();
    expect(filteredCount).toBeGreaterThan(0);
    expect(filteredCount).toBeLessThan(60);
    await filterGroup.getByRole('button', { name: 'All', exact: true }).click();

    // Pin toggle on first card
    const firstMenuBtn = board.locator('.board-card').first().getByRole('button', { name: /^Actions for / });
    await firstMenuBtn.click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Pin', exact: true }).click();
    await expect(board.locator('.board-card').first()).toBeVisible();

    // Smooth window scroll through virtualized list
    await page.evaluate(() => window.scrollTo(0, 2400));
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
    const scrolledCardCount = await board.locator('.board-card').count();
    expect(scrolledCardCount).toBeGreaterThan(0);
    expect(scrolledCardCount).toBeLessThan(60);

    expect(errors).toEqual([]);
  });

  for (const theme of THEME_LABELS) {
    test(`axe-core zero serious/critical violations for ${theme.label} across Today, Board, and Canvas (6 runs)`, async ({
      page,
    }) => {
      // Disable CSS transitions under prefers-reduced-motion so axe samples settled theme colors.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const errors = trackPageErrors(page);
      await page.goto('/');
      await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

      let axeRunCount = 0;

      for (const mode of MODES) {
        await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
        const settings = page.getByRole('dialog', { name: 'Settings' });
        await settings.getByRole('button', { name: theme.label, exact: true }).click();
        await settings.getByRole('button', { name: mode.label, exact: true }).click();
        await settings.getByRole('button', { name: 'Close settings' }).click();
        await expect(settings).toBeHidden();

        // 1. Today
        await page.getByRole('banner').getByRole('button', { name: 'Today', exact: true }).click();
        await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
        const todayResults = await new AxeBuilder({ page }).analyze();
        axeRunCount++;
        const todaySevere = todayResults.violations.filter(
          (v) => v.impact === 'serious' || v.impact === 'critical',
        );
        expect(todaySevere, `${theme.id}/${mode.id} Today axe violations`).toEqual([]);

        // 2. Board
        await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
        await expect(page.getByRole('region', { name: 'Board' })).toBeVisible();
        const boardResults = await new AxeBuilder({ page }).analyze();
        axeRunCount++;
        const boardSevere = boardResults.violations.filter(
          (v) => v.impact === 'serious' || v.impact === 'critical',
        );
        expect(boardSevere, `${theme.id}/${mode.id} Board axe violations`).toEqual([]);

        // 3. Canvas
        await page.getByRole('heading', { name: 'Welcome to Pebble' }).click();
        await expect(page.getByRole('region', { name: 'Note canvas' })).toBeVisible();
        const canvasResults = await new AxeBuilder({ page }).analyze();
        axeRunCount++;
        const canvasSevere = canvasResults.violations.filter(
          (v) => v.impact === 'serious' || v.impact === 'critical',
        );
        expect(canvasSevere, `${theme.id}/${mode.id} Canvas axe violations`).toEqual([]);
      }

      expect(axeRunCount).toBe(6);
      expect(errors).toEqual([]);
    });

    test(`SyncStatusBadge is visible in chrome and Settings Sync passes axe-core for ${theme.label} (2 runs)`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const errors = trackPageErrors(page);
      await page.goto('/');
      await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

      const syncBadge = page.getByRole('banner').locator('[data-sync-status]');
      await expect(syncBadge).toBeVisible();
      await expect(syncBadge).toHaveAttribute('data-sync-status', 'disabled');

      await syncBadge.click();
      const settings = page.getByRole('dialog', { name: 'Settings' });
      await expect(settings).toBeVisible();
      const syncSection = settings.getByRole('region', { name: 'Sync' });
      await expect(syncSection).toBeVisible();

      let axeRunCount = 0;
      await settings.getByRole('button', { name: theme.label, exact: true }).click();
      for (const mode of MODES) {
        await settings.getByRole('button', { name: mode.label, exact: true }).click();
        await settings.getByRole('button', { name: 'Edge API', exact: true }).click();

        const results = await new AxeBuilder({ page }).analyze();
        axeRunCount++;
        const severe = results.violations.filter(
          (v) => v.impact === 'serious' || v.impact === 'critical',
        );
        expect(severe, `${theme.id}/${mode.id} Settings Sync axe violations`).toEqual([]);
      }

      expect(axeRunCount).toBe(2);
      expect(errors).toEqual([]);
    });
  }
});
