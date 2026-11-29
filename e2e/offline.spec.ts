import { readFileSync, writeFileSync } from 'node:fs';
import { signIn } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test.use({ serviceWorkers: 'allow' });
// One worker at a time: the update test replaces the built service worker file for a moment.
test.describe.configure({ mode: 'serial' });

test.describe('offline', () => {
  test.skip(
    ({ browserName }) => browserName === 'firefox',
    "Playwright's offline mode does not reach a service-worker-served reload in Firefox",
  );

  test('after one visit the app opens with no network, and a reader can key a reading and see it marked as not yet submitted', async ({
    page,
    context,
  }) => {
    await page.goto('/#/');
    await page.waitForSelector('#page-title');
    await page.keyboard.press('Shift'); // the worker is registered after the first interaction
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller)
        await new Promise<void>((r) =>
          navigator.serviceWorker.addEventListener('controllerchange', () => r(), { once: true }),
        );
    });
    await page.reload();
    await page.waitForSelector('#page-title');
    await context.setOffline(true);
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Water bills, from the meter to the M-Pesa receipt' }),
    ).toBeVisible();
    await expect(page.getByText(/You are offline. The demo keeps working/)).toBeVisible();
    await signIn(page, 'reader');
    await page.getByRole('link', { name: /Route 1/ }).click();
    await page.getByRole('link', { name: /KJ-0101/ }).click();
    const previous = Number((await page.locator('.entry-facts dd').first().innerText()).replace(/\D/g, ''));
    await page.getByLabel('Reading now').fill(String(previous + 8));
    await page.getByRole('button', { name: 'Save and next' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /KJ-0102/ })).toBeVisible();
    await page.getByRole('link', { name: 'Back to route' }).click();
    await expect(page.locator('#main').getByText('Saved, not yet submitted').first()).toBeVisible();
    await page.reload();
    await expect(page.locator('#main').getByText('Saved, not yet submitted').first()).toBeVisible(); // survives a reload, still offline
  });

  test('the offline simulator takes a payment with no network at all', async ({ page, context }) => {
    await page.goto('/#/pay');
    await page.waitForSelector('#page-title');
    await page.keyboard.press('Shift');
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.getByRole('button', { name: 'Fill in the sample account' }).click();
    await page.getByRole('button', { name: 'Open my account' }).click();
    await expect(page.getByRole('button', { name: 'Send the prompt' })).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByText(/You are offline. The demo keeps working/)).toBeVisible();
    await page.getByLabel('Offline simulator').check();
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await expect(page.getByRole('heading', { name: 'Payment received' })).toBeVisible({ timeout: 30_000 });
  });

  test('a returning visitor is told a new version is ready, and Not now hides the bar', async ({ page }) => {
    await page.goto('/#/');
    await page.waitForSelector('#page-title');
    await page.getByRole('link', { name: 'Try this' }).first().click();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller)
        await new Promise<void>((r) =>
          navigator.serviceWorker.addEventListener('controllerchange', () => r(), { once: true }),
        );
    });
    await page.reload();
    await page.getByRole('link', { name: 'Try this' }).first().click();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect(page.getByText('A new version is ready. Reload to use it.')).toHaveCount(0);
    const file = 'dist/sw.js';
    const original = readFileSync(file, 'utf8');
    try {
      writeFileSync(file, original.replace(/const CACHE = '([^']+)'/, "const CACHE = '$1-next'"));
      await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        await reg?.update();
      });
      const bar = page.getByRole('status').filter({ hasText: 'A new version is ready. Reload to use it.' });
      await expect(bar).toBeVisible();
      await page.getByRole('button', { name: 'Not now' }).click();
      await expect(bar).toBeHidden();
    } finally {
      writeFileSync(file, original);
    }
  });
});
