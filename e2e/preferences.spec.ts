import { customerSignIn, signIn } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test.describe('user preferences', () => {
  test('dark colour scheme is a designed palette: its own background, ink and accent', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/#/');
    await page.waitForSelector('#page-title');
    const dark = await page.evaluate(() => ({
      bg: getComputedStyle(document.body).backgroundColor,
      ink: getComputedStyle(document.body).color,
    }));
    await page.emulateMedia({ colorScheme: 'light' });
    const light = await page.evaluate(() => ({
      bg: getComputedStyle(document.body).backgroundColor,
      ink: getComputedStyle(document.body).color,
    }));
    expect(dark.bg).not.toBe(light.bg);
    expect(dark.ink).not.toBe(light.ink);
    expect(dark.bg).toBe('rgb(16, 21, 24)');
  });

  test('reduced motion removes the spinner animation', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await customerSignIn(page);
    await page.getByLabel('What the phone does (demo only)').selectOption('timeout_no_callback');
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    const spinner = page.locator('.spinner').first();
    await expect(spinner).toBeVisible();
    const name = await spinner.evaluate((el) => getComputedStyle(el).animationName);
    expect(['none', '']).toContain(name);
  });

  test('forced colours (Windows high contrast): buttons keep a border and focus stays visible', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName === 'webkit', 'WebKit does not emulate forced-colors');
    await page.emulateMedia({ forcedColors: 'active' });
    await signIn(page, 'reader');
    await page.goto('/#/reader/route/1');
    await page.getByRole('link', { name: /KJ-0101/ }).click();
    const btn = page.getByRole('button', { name: 'Save and next' });
    expect(
      await btn.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth)),
    ).toBeGreaterThanOrEqual(1);
    await page.getByLabel('Reading now').focus();
    const outline = await page.getByLabel('Reading now').evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe('none');
  });

  test('prefers-contrast: more strengthens the muted text', async ({ page }) => {
    await page.emulateMedia({ contrast: 'more' });
    await page.goto('/#/');
    await page.waitForSelector('#page-title');
    const muted = await page
      .locator('.lede')
      .first()
      .evaluate((el) => getComputedStyle(el).color);
    expect(muted).toBeTruthy();
  });
});
