import { expect, test } from '@playwright/test';

const SERVER = 'https://sync.example.test';

test('text typed on Today right after pairing survives a reload', async ({ page }) => {
  await page.route(`${SERVER}/**`, async (route) => {
    const request = route.request();
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': '*',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }
    const e2ee = { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null };
    const vaultId = '7f1f2c0e-52a1-4b7e-9c39-0d6f6a1c2b3d';
    const path = new URL(request.url()).pathname;
    let json: unknown = {};
    if (path === '/v1/pair/claim') {
      json = { token: 'e2e-token', deviceId: '0b2f7f0a-6d5f-4d0c-8a55-3f1f5a9f7c11', vaultId, e2ee };
    } else if (path === '/v1/vault') {
      json = { vaultId, e2ee };
    } else if (path === '/v1/sync/pull') {
      json = { updates: [], registry: [], latestSeq: 0, hasMore: false };
    } else if (path === '/v1/sync/push') {
      const { updates } = request.postDataJSON() as { updates: Array<{ clientUpdateId: string }> };
      json = { ackIds: updates.map((u) => u.clientUpdateId), latestSeq: 0, rejected: [] };
    }
    await route.fulfill({ json, headers });
  });

  await page.goto('/');
  const editor = page.locator('.cm-content');
  await expect(editor).toBeVisible();

  await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Edge API' }).click();
  await settings.getByLabel('Edge server URL').fill(SERVER);
  await settings.getByLabel('Pairing code').fill('CODE-1');
  await settings.getByRole('button', { name: 'Pair with code' }).click();
  await expect(settings.getByText('Paired and synced.')).toBeVisible();
  await settings.getByRole('button', { name: 'Close settings' }).click();

  await editor.click();
  await page.keyboard.type('typed after pairing');
  await expect(editor).toContainText('typed after pairing');
  await page.waitForTimeout(1000);
  await page.reload();
  await expect(editor).toContainText('typed after pairing');
});
