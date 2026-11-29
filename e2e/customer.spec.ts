import { MOCK_HOST } from './support/gateway.ts';
import { customerSignIn } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test.describe('the household', () => {
  test('a wrong phone number says the same thing as a wrong account', async ({ page }) => {
    await page.goto('/#/pay');
    await page.getByLabel('Account number').fill('KJ-0103');
    await page.getByLabel('Registered phone number').fill('0712 999 999');
    await page.getByRole('button', { name: 'Open my account' }).click();
    await expect(
      page.locator('#main').getByText('We could not match that account number and phone number.'),
    ).toBeVisible();
    await page.getByLabel('Account number').fill('KJ-9999');
    await page.getByRole('button', { name: 'Open my account' }).click();
    await expect(
      page.locator('#main').getByText('We could not match that account number and phone number.'),
    ).toBeVisible();
  });

  test('pays by mock prompt: the request carries the account number as the reference and an idempotency key', async ({
    page,
    gw,
  }) => {
    await customerSignIn(page);
    await page.getByLabel('Amount (KES)').fill('300');
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await expect(page.getByRole('heading', { name: 'Confirming' })).toBeVisible();
    await expect(page.locator('#main').getByText(/Nothing is counted as paid until then/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Payment received' })).toBeVisible({ timeout: 30_000 });
    const create = gw.callsTo(MOCK_HOST).find((c) => c.method === 'POST');
    expect(create?.body?.reference).toBe('KJ-0103');
    expect(create?.body?.amount).toBe(300);
    expect(create?.headers['idempotency-key']).toMatch(/^maji-MP/);
  });

  test('after the prompt is sent the status panel is in view and holds focus, on a phone', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await customerSignIn(page);
    await page.getByLabel('Amount (KES)').fill('300');
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    const panel = page.locator('#h-track');
    await expect(panel).toBeFocused();
    await expect(panel).toBeInViewport();
    await expect(page.getByRole('heading', { name: 'Payment received' })).toBeVisible({ timeout: 30_000 });
    await expect(panel).toBeFocused();
    await expect(panel).toBeInViewport();
  });

  test('a cancelled prompt is not a payment; an amount over the mock cap is refused with what to do', async ({
    page,
  }) => {
    await customerSignIn(page);
    await page.getByLabel('What the phone does (demo only)').selectOption('cancelled_by_user');
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await expect(page.getByRole('heading', { name: 'Cancelled' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByLabel('Amount (KES)').fill('5000');
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await expect(
      page.locator('#main').getByText(/The mock gateway takes up to KES 1,000 for one prompt/),
    ).toBeVisible();
  });

  test('a late success is not applied: the household is told the office will check', async ({ page }) => {
    await customerSignIn(page);
    await page.getByLabel('What the phone does (demo only)').selectOption('late_success');
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await expect(page.getByRole('heading', { name: 'The water office will check this' })).toBeVisible({
      timeout: 30_000,
    });
  });

  test('the sandbox needs the acknowledgement every time, and is never prefilled with a phone', async ({
    page,
    gw,
  }) => {
    await customerSignIn(page);
    await page.getByLabel('Safaricom sandbox (real prompt)').check();
    await expect(page.getByLabel('Phone number for the prompt')).toHaveValue('');
    await page.getByLabel('Phone number for the prompt').fill('0712 000 111');
    await page.getByRole('button', { name: 'Send a KES 1 test prompt' }).click();
    await expect(
      page.locator('#main').getByText('Tick the box to confirm. It is asked every time.'),
    ).toBeVisible();
    await page.getByLabel(/I understand this sends a real prompt/).check();
    await page.getByRole('button', { name: 'Send a KES 1 test prompt' }).click();
    await expect(page.getByRole('heading', { name: 'Test succeeded' })).toBeVisible({ timeout: 30_000 });
    expect(gw.calls.filter((c) => c.method === 'POST' && c.host !== MOCK_HOST)[0]?.body?.amount).toBe(1);
    await page.getByRole('button', { name: 'Make another payment' }).click();
    await page.getByLabel('Safaricom sandbox (real prompt)').check();
    await expect(page.getByLabel(/I understand this sends a real prompt/)).not.toBeChecked();
  });

  test('the offline simulator takes a larger payment, and the household can report a fault', async ({
    page,
  }) => {
    await customerSignIn(page);
    await page.getByLabel('Offline simulator').check();
    await page.getByLabel('Amount (KES)').fill('2500');
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await expect(page.getByRole('heading', { name: 'Payment received' })).toBeVisible({ timeout: 30_000 });
    await page.goto('/#/pay/account');
    await page.getByLabel('What you saw').fill('The tap at the gate is dripping all day');
    await page.getByRole('button', { name: 'Send the report' }).click();
    await expect(page.locator('#main').getByText('Sent. The water office has it.')).toBeVisible();
  });
});
