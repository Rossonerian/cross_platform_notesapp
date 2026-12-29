import { expect, test } from '@playwright/test';

test('a deleted note can be restored from the Deleted list', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Board' }).first().click();
  const board = page.getByRole('region', { name: 'Board' });
  const card = board.getByRole('heading', { name: 'Project Ideas' });
  const actions = board.getByRole('button', { name: 'Actions for Project Ideas' });
  const deletedFilter = board.getByRole('button', { name: 'Deleted', exact: true });

  await actions.click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(card).toHaveCount(0);

  await deletedFilter.click();
  await expect(card).toBeVisible();
  await actions.click();
  await page.getByRole('menuitem', { name: 'Restore', exact: true }).click();
  await expect(card).toHaveCount(0);

  await deletedFilter.click();
  await expect(card).toBeVisible();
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
  await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
