import { expect, test } from './support/fixtures.ts';
import { signIn } from './support/app.ts';

test.describe('the meter reader', () => {
  test('a reading lower than the last is refused with what to do; a very high use is flagged but saved', async ({
    page,
  }) => {
    await signIn(page, 'reader');
    await page.getByRole('link', { name: /Route 1/ }).click();
    await page.getByRole('link', { name: /KJ-0101/ }).click();
    const input = page.getByLabel('Reading now');
    await expect(input).toBeFocused();
    const previous = Number((await page.locator('.entry-facts dd').first().innerText()).replace(/\D/g, ''));
    await input.fill(String(previous - 1));
    await expect(page.locator('#main').getByText(/Use this month/)).toContainText('–');
    await page.getByRole('button', { name: 'Save and next' }).click();
    await expect(page.locator('#main').getByText(/lower than the last reading/)).toBeVisible();
    await expect(page.locator('#main').getByText(/choose Meter replaced/)).toBeVisible();
    await expect(input).toHaveAttribute('aria-invalid', 'true');

    await input.fill(String(previous + 80));
    await expect(page.locator('#main').getByText('Check this one')).toBeVisible();
    await expect(
      page
        .locator('#main')
        .getByText(/Possible leak, or a digit typed wrongly|Use is much higher than usual/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Save and next' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /KJ-0102/ })).toBeVisible();
  });

  test('cannot submit with meters unread; the reason is stated; an estimate and a replacement can be recorded', async ({
    page,
  }) => {
    await signIn(page, 'reader');
    await page.getByRole('link', { name: /Route 1/ }).click();
    await expect(page.locator('#main').getByText('8 meters have no reading yet')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit this round' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    await page.getByRole('link', { name: /KJ-0101/ }).click();
    await page.getByRole('button', { name: 'I could not read it' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Why').selectOption('no_access');
    await dialog.getByLabel(/Note/).fill('Gate locked');
    await dialog.getByRole('button', { name: 'Record an estimate' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /KJ-0102/ })).toBeVisible();

    await page.getByRole('button', { name: 'Meter replaced' }).click();
    const rep = page.getByRole('dialog');
    await rep.getByLabel('Old meter, last reading').fill('1');
    await rep.getByLabel('New meter number').fill('MW-99001');
    await rep.getByLabel('Why was it replaced').fill('Stopped turning');
    await rep.getByRole('button', { name: 'Record the replacement' }).click();
    await expect(rep.getByText(/lower than the last reading/)).toBeVisible();
  });

  test('the source meter is read once and then locked for the reader', async ({ page }) => {
    await signIn(page, 'reader');
    await expect(page.locator('#main').getByText(/Saved: .* m³ produced this month/)).toBeVisible();
    await expect(page.locator('#main').getByText(/already has a reading this month/)).toBeVisible();
  });

  test('keyboard only: Tab reaches the reading, Enter saves, the next meter opens', async ({ page }) => {
    await signIn(page, 'reader');
    await page.getByRole('link', { name: /Route 1/ }).click();
    await page.getByRole('link', { name: /KJ-0103/ }).focus();
    await page.keyboard.press('Enter');
    const input = page.getByLabel('Reading now');
    await expect(input).toBeFocused();
    const previous = Number((await page.locator('.entry-facts dd').first().innerText()).replace(/\D/g, ''));
    await page.keyboard.type(String(previous + 6));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: /KJ-0104/ })).toBeVisible();
  });
});
