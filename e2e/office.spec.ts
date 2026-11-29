import { expect, test } from './support/fixtures.ts';
import { signIn, signOut } from './support/app.ts';

test.describe('roles in the office', () => {
  test('a reader who opens the office is sent to sign in as someone who may', async ({ page }) => {
    await signIn(page, 'reader');
    await page.goto('/#/office');
    await expect(page.locator('#main').getByText('This page is for a different role.')).toBeVisible();
  });

  test('the treasurer sees what needs a decision and cannot approve a credit; the manager can, once it was asked by someone else', async ({
    page,
  }) => {
    await signIn(page, 'treasurer', '/office/check');
    const card = page.locator('li.review-card').filter({ hasText: 'KJ-0204' });
    await expect(card.getByText('Only the manager decides.')).toBeVisible();
    await signOut(page);
    await signIn(page, 'manager', '/office/check');
    const c2 = page.locator('li.review-card').filter({ hasText: 'KJ-0204' });
    await c2.getByLabel('Note').fill('Checked against the reading');
    await c2.getByRole('button', { name: 'Approve' }).click();
    await expect(c2).toHaveCount(0);
  });

  test('disconnections: the list shows who and why; only the manager decides; a fee is shown', async ({
    page,
  }) => {
    await signIn(page, 'treasurer', '/office/disconnections');
    await expect(page.getByRole('heading', { level: 1, name: 'Disconnections' })).toBeVisible();
    await expect(page.locator('#main').getByText(/Nothing disconnects by itself/)).toBeVisible();
    await expect(page.locator('#main').getByText('KJ-0106').first()).toBeVisible();
    await expect(page.locator('#main').getByText('Only the manager decides.').first()).toBeVisible();
    await expect(page.locator('#main').getByText(/reconnection fee of KES 500/)).toBeVisible();
    await signOut(page);
    await signIn(page, 'manager', '/office/disconnections');
    const card = page.locator('li.review-card').filter({ hasText: 'KJ-0106' });
    await card.getByLabel('Note').fill('Reminders given, no answer');
    await card.getByRole('button', { name: 'Approve disconnection' }).click();
    await expect(page.locator('#main').getByText('KJ-0106').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Disconnected, waiting for payment' })).toBeVisible();
    await expect(page.getByRole('row', { name: /KJ-0106/ }).first()).toBeVisible();
  });

  test('the tariff form refuses a gap and says which band is wrong', async ({ page }) => {
    await signIn(page, 'manager', '/office/month');
    await page.getByLabel('Name', { exact: true }).fill('Test tariff');
    const ups = page.getByLabel('Up to (m³)');
    await ups.nth(0).fill('20');
    await ups.nth(1).fill('6');
    await page.getByRole('button', { name: 'Save the tariff' }).click();
    await expect(
      page
        .locator('#main')
        .getByText(/Band 2: the upper limit must be a whole number of cubic metres above 20/),
    ).toBeVisible();
  });

  test('the committee chair sees the dashboard with no customer names', async ({ page }) => {
    await signIn(page, 'chair');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    const text = await page.locator('main').innerText();
    expect(text).not.toMatch(/Wanjiru|Otieno|Amina|Kamau|0700/);
    await expect(page.getByRole('link', { name: 'Customers' })).toHaveCount(0);
  });

  test('a customer’s data can be exported and erased by the manager', async ({ page }) => {
    await signIn(page, 'manager', '/office/customers');
    await page.getByRole('link', { name: 'KJ-0101' }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export this household’s data' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('KJ-0101-data.json');
    await page.getByRole('button', { name: 'Erase name and phone' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Erase name and phone' }).click();
    await expect(page.locator('#main').getByText('Erased.')).toBeVisible();
    await expect(page.locator('#main').getByText('Erased customer').first()).toBeVisible();
  });
});
