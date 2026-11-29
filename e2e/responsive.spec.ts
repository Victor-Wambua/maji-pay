import type { Page } from '@playwright/test';
import { customerSignIn, ready, signIn, signOut } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920];

async function noSideScroll(page: Page, label: string) {
  await page.waitForSelector('#page-title');
  await page.waitForTimeout(150);
  const o = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }));
  expect(o.scroll, `${label}: the page scrolls sideways (${o.scroll} > ${o.inner})`).toBeLessThanOrEqual(
    o.inner,
  );
}

const go = async (page: Page, hash: string, label: string) => {
  await page.goto(`/#${hash}`);
  await noSideScroll(page, label);
};

test.describe('every core view fits every width in the matrix', () => {
  for (const width of WIDTHS) {
    test(`${width}px: no sideways scroll on public, reader, office and customer views`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const hash of ['/', '/guide', '/signin?role=reader', '/pay'])
        await go(page, hash, `${width} ${hash}`);

      await signIn(page, 'reader');
      for (const hash of ['/reader', '/reader/route/1']) await go(page, hash, `${width} ${hash}`);
      await page.getByRole('link', { name: /KJ-0101/ }).click();
      await noSideScroll(page, `${width} reader entry`);
      await page.getByRole('button', { name: 'Meter replaced' }).click();
      await noSideScroll(page, `${width} replace dialog`);
      await page.keyboard.press('Escape');
      await go(page, '/reader', `${width} reader`);
      await signOut(page);

      await signIn(page, 'treasurer');
      for (const hash of [
        '/office',
        '/office/readings',
        '/office/customers',
        '/office/customers/1',
        '/office/payments',
        '/office/check',
        '/office/disconnections',
        '/office/month',
        '/office/bills',
      ]) {
        await go(page, hash, `${width} ${hash}`);
      }
      await signOut(page);
      await signIn(page, 'manager', '/office/activity');
      await noSideScroll(page, `${width} activity`);
      await signOut(page);

      await customerSignIn(page);
      await noSideScroll(page, `${width} customer account`);
      await page.getByLabel('Safaricom sandbox (real prompt)').check();
      await noSideScroll(page, `${width} sandbox gate`);
      await go(page, '/pay/statement', `${width} statement`);
    });
  }
});

test.describe('touch targets and spacing on a phone', () => {
  const tooSmall = async (page: Page, label: string) => {
    const bad = await page.evaluate(() => {
      const out: string[] = [];
      const sel =
        'button, a.btn, select, textarea, input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), nav a, td a, summary, a.meter-row, a.route-card';
      for (const el of document.querySelectorAll<HTMLElement>(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === 'hidden') continue;
        if (el.closest('.vh') || el.classList.contains('skip-link') || el.classList.contains('link'))
          continue;
        if (r.height < 43.5 || r.width < 43.5) {
          out.push(
            `${el.tagName.toLowerCase()} "${(el.textContent || (el as HTMLInputElement).name || '').trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`,
          );
        }
      }
      return out;
    });
    expect(bad, `${label}: targets under 44px`).toEqual([]);
  };

  test('buttons, fields, rows and navigation links are at least 44 px tall at 390 px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/');
    await ready(page);
    await tooSmall(page, 'home');
    await signIn(page, 'reader');
    await tooSmall(page, 'reader routes');
    await page.goto('/#/reader/route/1');
    await ready(page);
    await tooSmall(page, 'reader round');
    await page.getByRole('link', { name: /KJ-0101/ }).click();
    await ready(page);
    await tooSmall(page, 'reader entry');
    await signOut(page);
    await customerSignIn(page);
    await tooSmall(page, 'customer');
  });

  test('the reader’s reading field and primary button are in view with the on-screen keyboard open', async ({
    page,
  }) => {
    // A phone keyboard and the browser bars leave roughly 480 px of a 360 x 800 screen: simulate that with a short viewport.
    await page.setViewportSize({ width: 360, height: 480 });
    await signIn(page, 'reader');
    await page.goto('/#/reader/route/1');
    await page.getByRole('link', { name: /KJ-0101/ }).click();
    await ready(page);
    const input = page.getByLabel('Reading now');
    await expect(input).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Save and next' })).toBeInViewport();
    // and the keyboard's own action key saves too, so the button need not be seen at all
    await expect(input).toHaveAttribute('enterkeyhint', 'next');
  });

  test('checkboxes and radios have a 44 px row to tap', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await customerSignIn(page);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.check')]
        .filter((c) => c.getBoundingClientRect().height < 43.5)
        .map((c) => c.textContent?.trim().slice(0, 30)),
    );
    expect(small).toEqual([]);
  });
});

test.describe('zoom, text size and orientation', () => {
  test('200% and 400% zoom equivalents (640 and 320 CSS px) lose nothing', async ({ page }) => {
    await customerSignIn(page);
    for (const width of [640, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await go(page, '/pay/account', `zoom ${width}`);
      await expect(page.getByRole('button', { name: 'Send the prompt' })).toBeVisible();
    }
  });

  test('text at 200% still fits at 320 px and keeps every control, in the reader and the customer view', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await signIn(page, 'reader');
    await page.goto('/#/reader/route/1');
    await page.getByRole('link', { name: /KJ-0101/ }).click();
    await ready(page);
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await noSideScroll(page, 'reader entry text 200%');
    await expect(page.getByRole('button', { name: 'Save and next' })).toBeVisible();
    await signOut(page);
    await customerSignIn(page);
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await noSideScroll(page, 'customer text 200%');
    await expect(page.getByRole('button', { name: 'Send the prompt' })).toBeVisible();
  });

  test('turning the phone to landscape keeps what was typed in the reading field', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, 'reader');
    await page.goto('/#/reader/route/1');
    await page.getByRole('link', { name: /KJ-0101/ }).click();
    await page.getByLabel('Reading now').fill('777');
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.getByLabel('Reading now')).toHaveValue('777');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByLabel('Reading now')).toHaveValue('777');
  });
});
