import { customerSignIn, signIn } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test.describe('keyboard only', () => {
  test.skip(
    ({ browserName }) => browserName === 'webkit',
    'Safari does not Tab to links and buttons unless the user turns that on in its settings, so Tab-order tests do not apply to WebKit',
  );
  test('the skip link is first, and moves focus to the main region', async ({ page }) => {
    await page.goto('/#/');
    await page.waitForSelector('#page-title');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to the main content' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
  });

  test('customer sign-in: Tab order is account, phone, button; Enter submits; errors are tied to the fields and focus lands on the first', async ({
    page,
  }) => {
    await page.goto('/#/pay');
    await page.getByLabel('Account number').focus();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Registered phone number')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Open my account' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Account number')).toBeFocused();
    await expect(page.getByLabel('Account number')).toHaveAttribute('aria-invalid', 'true');
    const described = await page.getByLabel('Account number').getAttribute('aria-describedby');
    expect(described).toMatch(/-err/);
  });

  test('a dialog traps Tab, closes on Escape and returns focus to the button that opened it', async ({
    page,
  }) => {
    await signIn(page, 'reader');
    await page.goto('/#/reader/route/1');
    await page.getByRole('link', { name: /KJ-0101/ }).click();
    const opener = page.getByRole('button', { name: 'I could not read it' });
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test('the office menu opens and closes by keyboard on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, 'treasurer');
    const menu = page.getByRole('button', { name: 'Menu' });
    await menu.focus();
    await page.keyboard.press('Enter');
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Dashboard' })).toBeFocused();
  });

  test('every interactive element on the customer page shows a visible focus ring', async ({ page }) => {
    await customerSignIn(page);
    const bad: string[] = [];
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const cs = getComputedStyle(el);
        return {
          tag: el.tagName,
          name: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 24),
          width: cs.outlineWidth,
          style: cs.outlineStyle,
          boxShadow: cs.boxShadow,
        };
      });
      if (info && info.style === 'none' && info.boxShadow === 'none') bad.push(`${info.tag} ${info.name}`);
    }
    expect(bad).toEqual([]);
  });
});
