import { expect, type Locator, type Page } from '@playwright/test';

export const THEMES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'loose-sheets', label: 'Loose Sheets' },
  { id: 'liquid-glass', label: 'Liquid Glass' },
  { id: 'material-you', label: 'Material You' },
  { id: 'pixel-art', label: 'Pixel Art' },
  { id: 'vector-art', label: 'Vector Art' },
];

export function trackErrors(page: Page): string[] {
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

export async function openBoard(page: Page): Promise<Locator> {
  await page.getByRole('banner').getByRole('button', { name: 'Board', exact: true }).click();
  const board = page.getByRole('region', { name: 'Board' });
  await expect(board).toBeVisible();
  return board;
}

export async function openSettings(page: Page): Promise<Locator> {
  await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function openSearch(page: Page): Promise<Locator> {
  await page.getByRole('banner').getByRole('button', { name: 'Search', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  return palette;
}

export async function setTheme(
  page: Page,
  label: string,
  mode: 'Light' | 'Dark',
): Promise<void> {
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: label, exact: true }).click();
  await settings.getByRole('button', { name: mode, exact: true }).click();
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await expect(settings).toBeHidden();
}

export async function importNotes(page: Page): Promise<void> {
  const yesterday = await page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  });

  const unbrokenTitle = `${'LongTitle'.repeat(22)}AB`;

  const fixtures: Array<{ name: string; content: string }> = [
    {
      name: 'pinned-rich.md',
      content: [
        '---',
        'kind: note',
        'pinned: true',
        'accentColor: "#2f6feb"',
        'tags: [fixture]',
        '---',
        '# Pinned Fixture Note',
        '',
        '## Section Heading',
        '',
        '**Bold summary** with [[Only Title Note]] and #fixture.',
        '',
        '- First fixture item',
        '- Second fixture item',
        '',
      ].join('\n'),
    },
    {
      name: 'long-unbroken-title.md',
      content: ['---', 'kind: note', '---', `# ${unbrokenTitle}`, '', 'Body under long title.', ''].join(
        '\n',
      ),
    },
    {
      name: 'only-title.md',
      content: ['---', 'kind: note', '---', '# Only Title Note', ''].join('\n'),
    },
    {
      name: 'archived-note.md',
      content: [
        '---',
        'kind: note',
        'archived: true',
        '---',
        '# Archived Fixture Note',
        '',
        'Archived note body.',
        '',
      ].join('\n'),
    },
    {
      name: `${yesterday}.md`,
      content: [
        '---',
        'kind: daily',
        `dailyDate: ${yesterday}`,
        '---',
        '- [ ] First open fixture task',
        '- [ ] Second open fixture task',
        '',
      ].join('\n'),
    },
  ];

  const dialog = await openSettings(page);
  const chooserPromise = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Import .md / .zip' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles(
    fixtures.map((f) => ({
      name: f.name,
      mimeType: 'text/markdown',
      buffer: Buffer.from(f.content, 'utf8'),
    })),
  );

  await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
    'Imported 5 notes',
  );

  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await expect(dialog).toBeHidden();
}
