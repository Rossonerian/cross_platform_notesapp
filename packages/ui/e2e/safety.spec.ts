import { expect, test } from '@playwright/test';
import { openBoard, setTheme, THEMES, trackErrors } from './helpers';

const EXPECTED_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https: http://127.0.0.1:* http://localhost:*",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

test.describe('App safety', () => {
  test('no CSP violations across Today, Board, math note, Settings, and themes', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.addInitScript(() => {
      const violations: string[] = [];
      (window as unknown as { __cspViolations: string[] }).__cspViolations = violations;
      window.addEventListener('securitypolicyviolation', (event) => {
        violations.push(`${event.violatedDirective}: ${event.blockedURI}`);
      });
    });

    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    const isDevServer = (await page.locator('script[src*="/@vite/client"]').count()) > 0;
    if (!isDevServer) {
      // Read the page as served: the editor adds its own <style> to the top of <head> later.
      const firstInHead = await page.evaluate(async () => {
        const html = await (await fetch('/')).text();
        const first = new DOMParser().parseFromString(html, 'text/html').head.firstElementChild;
        return { equiv: first?.getAttribute('http-equiv'), content: first?.getAttribute('content') };
      });
      expect(firstInHead).toEqual({ equiv: 'Content-Security-Policy', content: EXPECTED_CSP });
    }

    const board = await openBoard(page);
    const canvas = page.getByRole('region', { name: 'Note canvas' });
    await board.getByRole('button', { name: 'New note', exact: true }).click();
    await expect(canvas.locator('.cm-content')).toBeFocused();
    await page.keyboard.type('$x^2$\n\nAfter math');
    await expect(canvas.locator('.katex')).toBeVisible();

    for (const theme of THEMES) {
      await setTheme(page, theme.label, 'Light');
    }

    const violations = await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    );
    expect(violations).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("TodayView shows alert with Try again on open failure and recovers", async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    // Unmount TodayView by switching to Board, then force the next day's note open to fail.
    await openBoard(page);

    await page.evaluate(() => {
      const RealDate = Date;
      const oneDayMs = 24 * 60 * 60 * 1000;
      const ShiftedDate = new Proxy(RealDate, {
        construct(target, args, newTarget) {
          return Reflect.construct(
            target,
            args.length === 0 ? [RealDate.now() + oneDayMs] : args,
            newTarget,
          ) as Date;
        },
        get(target, prop, receiver) {
          if (prop === 'now') {
            return () => RealDate.now() + oneDayMs;
          }
          return Reflect.get(target, prop, receiver) as unknown;
        },
      });
      (window as unknown as { Date: DateConstructor }).Date = ShiftedDate;

      const realTransaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (
        storeNames: string | Iterable<string>,
        mode?: IDBTransactionMode,
        options?: IDBTransactionOptions,
      ) {
        if (
          storeNames === 'updates' ||
          (Array.isArray(storeNames) && storeNames.includes('updates'))
        ) {
          throw new Error('storage unavailable');
        }
        return realTransaction.call(this, storeNames, mode, options);
      };

      (window as unknown as { __healTodayDb: () => void }).__healTodayDb = () => {
        IDBDatabase.prototype.transaction = realTransaction;
      };
    });

    await page.getByRole('banner').getByRole('button', { name: 'Today', exact: true }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("Could not open today's note.");

    await page.evaluate(() => {
      (window as unknown as { __healTodayDb: () => void }).__healTodayDb();
    });

    await alert.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText("Could not open today's note.")).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Today stream' }).locator('.cm-content')).toBeVisible();
  });

  test('a crash while drawing shows Reload and a working backup, and Reload recovers', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

    // Today draws the date with this call, so opening Today again now crashes the drawing.
    await openBoard(page);
    await page.evaluate(() => {
      Date.prototype.toLocaleDateString = () => {
        throw new Error('drawing failed');
      };
    });
    await page.getByRole('button', { name: 'Today', exact: true }).first().click();

    const crash = page.getByRole('alert');
    await expect(crash.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0);

    const download = page.waitForEvent('download');
    await crash.getByRole('button', { name: /export backup/i }).click();
    expect((await download).suggestedFilename()).toMatch(/\.zip$/);

    await crash.getByRole('button', { name: /reload/i }).click();
    await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});
