import { expect, type Page } from '@playwright/test';

export type Role = 'reader' | 'treasurer' | 'manager' | 'chair';

/** Opens the sign-in page for a role (it pre-fills the sample person) and signs in through the real form. */
export async function signIn(page: Page, role: Role, next?: string): Promise<void> {
  await page.goto(
    `/#/signin?role=${role === 'chair' ? 'viewer' : role}${next ? `&next=${encodeURIComponent(next)}` : ''}`,
  );
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

/** Opens the customer page and signs in as the sample household (KJ-0103). */
export async function customerSignIn(page: Page): Promise<void> {
  await page.goto('/#/pay');
  await page.getByRole('button', { name: 'Fill in the sample account' }).click();
  await page.getByRole('button', { name: 'Open my account' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your account' })).toBeVisible();
}

/** Waits for the page heading, which every view draws once the in-page server is ready. */
export async function ready(page: Page): Promise<void> {
  await page.waitForSelector('#page-title');
}

/** The reader fills the whole of Route 1 with the demo shortcut and hands the round in. */
export async function readRoute1(page: Page): Promise<void> {
  await page.goto('/#/reader');
  await page.getByRole('link', { name: /Route 1/ }).click();
  await page.getByText('Demo shortcut').click();
  await page.getByRole('button', { name: 'Fill this route with sample readings' }).click();
  await expect(page.getByText('8 of 8 meters read')).toBeVisible();
  await page.getByRole('button', { name: 'Submit this round' }).click();
  await expect(page.getByRole('heading', { name: 'Submitted', level: 2 })).toBeVisible();
}

/** The treasurer accepts every reading that asks for a decision and makes the bills. */
export async function makeBills(page: Page): Promise<void> {
  await page.goto('/#/office/readings');
  await expect(page.getByRole('heading', { level: 1, name: 'Readings and bills' })).toBeVisible();
  const accept = page.getByRole('button', { name: 'Accept as it stands' });
  const make = page.getByRole('button', { name: 'Make the bills' });
  await expect(make).toBeVisible();
  for (let i = 0; i < 40 && (await make.getAttribute('aria-disabled')) === 'true'; i++) {
    if ((await accept.count()) === 0) {
      await page.waitForTimeout(250);
      continue;
    }
    const card = page.locator('li.review-card').filter({ has: accept.first() }).first();
    const account = (await card.locator('strong.mono').first().innerText()).trim();
    await card.getByLabel(/Decision/).fill('Checked with the reader');
    await accept.first().click();
    await expect(
      page.locator('li.review-card').filter({ hasText: account }).getByText('Accepted').first(),
    ).toBeVisible();
  }
  await page.getByRole('button', { name: 'Make the bills' }).click();
  await expect(page.getByText(/The bills for this month are made/)).toBeVisible();
}

/** Signs out and waits until the sign-in page is showing, so the next step cannot race the redirect. */
export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
}
