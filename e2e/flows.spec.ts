import { customerSignIn, makeBills, readRoute1, ready, signIn, signOut } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test.describe('the guided path, start to finish', () => {
  test('read a route, review, bill, pay by prompt, import the statement, look at lost water, close the month', async ({
    page,
  }) => {
    // 1. The reader reads Route 1 and hands it in.
    await signIn(page, 'reader');
    await expect(page.getByRole('heading', { level: 1, name: 'Your routes' })).toBeVisible();
    await readRoute1(page);
    await signOut(page);

    // 2. The treasurer decides on what was flagged and makes the bills.
    await signIn(page, 'treasurer', '/office/readings');
    await makeBills(page);
    await page.getByRole('link', { name: 'See the bills' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Bills' })).toBeVisible();
    await page.getByRole('link', { name: /Open\s*KJ-0103/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Water bill' })).toBeVisible();
    await expect(page.locator('#main').getByText('Standing charge')).toBeVisible();
    await expect(page.locator('#main').getByText(/Total to pay/)).toBeVisible();
    await signOut(page);

    // 3. The household pays by mock prompt: "Confirming", then the receipt.
    await customerSignIn(page);
    await expect(page.locator('.balance-figure')).toContainText('KES');
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await expect(page.getByRole('heading', { name: 'Confirming' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Payment received' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('link', { name: /Open receipt R-\d{6}/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Receipt' })).toBeVisible();
    await page.goto('/#/pay/account');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Open my account' })).toBeVisible();

    // 4. The treasurer imports the sample statement and fixes the wrong account number.
    await signIn(page, 'treasurer', '/office/payments');
    await page.getByRole('button', { name: 'Load the sample statement' }).click();
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: /^Applied \d+\. Already recorded \d+\. To check \d+/ }),
    ).toBeVisible();
    await page.goto('/#/office/check');
    const card = page.locator('li.review-card').filter({ hasText: 'KJ-0280' });
    await expect(card.getByText('Two characters swapped')).toBeVisible();
    await card.getByRole('button', { name: 'Apply to KJ-0208' }).click();
    await expect(card).toHaveCount(0);

    // 5. The dashboard shows the water that was not billed.
    await page.goto('/#/office');
    await expect(page.getByRole('heading', { name: 'Non-revenue water' })).toBeVisible();
    await expect(
      page
        .locator('#main')
        .getByText(/m³ · \d+\.\d %/)
        .first(),
    ).toBeVisible();
    await expect(page.locator('#main').getByText(/The books agree/)).toBeVisible();
    await signOut(page);

    // 6. The manager closes the month.
    await signIn(page, 'manager', '/office/month');
    await page.getByRole('button', { name: 'Close the month' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close the month' }).click();
    await expect(page.locator('#main').getByText(/is closed\. .* is open\./)).toBeVisible();
    await ready(page);
  });
});
