import { expect, test } from '@playwright/test';

test('a deleted note can be restored from the Deleted list', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Board' }).first().click();
  await page.getByRole('button', { name: 'Delete Project Ideas' }).click();
  await expect(page.getByRole('button', { name: 'Delete Project Ideas' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Deleted', exact: true }).click();
  await page.getByRole('button', { name: 'Restore Project Ideas' }).click();
  await page.getByRole('button', { name: 'Hide Deleted' }).click();
  await expect(page.getByRole('button', { name: 'Delete Project Ideas' })).toBeVisible();
});

test('a database that cannot open shows an error with a working retry', async ({ page }) => {
  await page.addInitScript(() => {
    const real = IDBFactory.prototype.open;
    (window as unknown as { healDb: () => void }).healDb = () => {
      IDBFactory.prototype.open = real;
    };
    IDBFactory.prototype.open = () => {
      throw new Error('storage unavailable');
    };
  });
  await page.goto('/');
  await expect(page.getByText('Pebble could not open your notes')).toBeVisible();
  await expect(page.getByText('storage unavailable')).toBeVisible();
  await page.screenshot({ path: 'test-results/start-error.png' });
  await page.evaluate(() => (window as unknown as { healDb: () => void }).healDb());
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Pebble could not open your notes')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Board' }).first()).toBeVisible();
});
