/**
 * One walk through every view of the app, in the order the guided path takes, reporting each view by name. The axe run
 * and the screenshot run both use it, so what is scanned is what is photographed. It drives the real pages in a real
 * browser; the only thing faked is the M-Pesa gateway (e2e/support/gateway.ts).
 */
import type { Page } from '@playwright/test';
import { customerSignIn, makeBills, readRoute1, signIn, signOut } from '../e2e/support/app.ts';
import { BASE } from './serve.ts';

export type Visit = (name: string) => Promise<void>;

/** Waits for the page heading and for any "Loading" line to go, so a scan or a photograph shows content, not a spinner. */
export async function settle(page: Page): Promise<void> {
  await page.waitForSelector('#page-title');
  await page.waitForFunction(() => !document.querySelector('[role="status"] .spinner'));
  await page.waitForTimeout(250);
}

async function go(page: Page, hash: string): Promise<void> {
  await page.goto(`${BASE}/#${hash}`);
  await page.waitForSelector('#page-title');
  await page.waitForTimeout(250);
}

export async function tour(page: Page, visit: Visit): Promise<void> {
  const view: Visit = async (name) => {
    await settle(page);
    await visit(name);
  };
  // ---- public -----------------------------------------------------------------------------------------------
  for (const [name, hash] of [
    ['home', '/'],
    ['guide', '/guide'],
    ['signin', '/signin?role=treasurer'],
    ['customer-signin', '/pay'],
  ] as const) {
    await go(page, hash);
    await view(name);
  }
  await go(page, '/pay');
  await page.getByRole('button', { name: 'Open my account' }).click();
  await view('customer-signin-errors');

  // ---- the reader -----------------------------------------------------------------------------------------------
  await signIn(page, 'reader');
  await page.waitForSelector('#page-title');
  await view('reader-routes');
  await go(page, '/reader');
  await page.getByRole('link', { name: /Route 1/ }).click();
  await page.waitForSelector('#page-title');
  await view('reader-round-empty');
  await page.getByRole('link', { name: /KJ-0103/ }).click();
  const previous = Number((await page.locator('.entry-facts dd').first().innerText()).replace(/\D/g, ''));
  await page.getByLabel('Reading now').fill(String(previous + 70));
  await view('reader-entry-flagged');
  await page.getByLabel('Reading now').fill(String(previous - 3));
  await page.getByRole('button', { name: 'Save and next' }).click();
  await view('reader-entry-error');
  await page.getByRole('button', { name: 'I could not read it' }).click();
  await view('reader-estimate-dialog');
  await page.keyboard.press('Escape');
  // One meter read properly, so the round shows a partial state.
  await page.getByLabel('Reading now').fill(String(previous + 6));
  await page.getByRole('button', { name: 'Save and next' }).click();
  await page.waitForSelector('h1:has-text("KJ-0104")');
  await page.getByRole('link', { name: 'Back to route' }).click();
  await page.waitForSelector('text=1 of 8 meters read');
  await view('reader-round-partial');
  await readRoute1(page);
  await view('reader-round-submitted');
  await signOut(page);

  // ---- the treasurer ---------------------------------------------------------------------------------------------
  await signIn(page, 'treasurer', '/office');
  await page.waitForSelector('#page-title');
  await view('office-dashboard-before-bills');
  await go(page, '/office/readings');
  await view('office-readings');
  await makeBills(page);
  await view('office-readings-billed');
  for (const [name, hash] of [
    ['office-bills', '/office/bills'],
    ['office-dashboard', '/office'],
    ['office-customers', '/office/customers'],
    ['office-payments', '/office/payments'],
  ] as const) {
    await go(page, hash);
    await view(name);
  }
  await page
    .getByRole('link', { name: /Open\s*KJ-0103/ })
    .waitFor({ state: 'hidden' })
    .catch(() => undefined);
  await go(page, '/office/bills');
  await page.getByRole('link', { name: /Open\s*KJ-0103/ }).click();
  await page.waitForSelector('article.bill-sheet');
  await view('office-bill');
  await go(page, '/office/customers');
  await page.getByLabel('Search by account, name or plot').fill('zzzz');
  await page.waitForSelector('text=No accounts match.');
  await view('office-customers-empty');
  await page.getByLabel('Search by account, name or plot').fill('');
  await page.getByRole('link', { name: 'KJ-0103' }).click();
  await page.waitForSelector('#page-title');
  await view('office-customer');
  await go(page, '/office/payments');
  await page.getByRole('button', { name: 'Load the sample statement' }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.waitForSelector('text=/Applied \\d+/');
  await view('office-payments-imported');
  await go(page, '/office/check');
  await view('office-check');
  await go(page, '/office/disconnections');
  await view('office-disconnections');
  await go(page, '/office/month');
  await view('office-month');
  await signOut(page);
  await page.waitForSelector('#page-title');
  await view('signin-after-signout');

  // ---- the household -----------------------------------------------------------------------------------------------
  await customerSignIn(page);
  await view('customer-account');
  await page.getByLabel('Amount (KES)').fill('300');
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  await page.waitForSelector('text=Nothing is counted as paid until then');
  await view('customer-confirming');
  await page.waitForSelector('text=Payment received', { timeout: 30_000 });
  await view('customer-paid');
  const receipt = await page.getByRole('link', { name: /Open receipt R-/ }).getAttribute('href');
  if (receipt) {
    await go(page, receipt.replace(/^#/, ''));
    await view('customer-receipt');
  }
  await go(page, '/pay/statement');
  await view('customer-statement');
  await go(page, '/pay/account');
  await page
    .getByRole('link', { name: /^Open\s+November/ })
    .first()
    .click();
  await page.waitForSelector('article.bill-sheet');
  await view('customer-bill');
  await go(page, '/pay/account');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForSelector('text=Open my account');

  // ---- the manager and the committee ---------------------------------------------------------------------------------
  await signIn(page, 'manager', '/office/month');
  await view('manager-month');
  await go(page, '/office/check');
  await view('manager-check');
  await go(page, '/office/activity');
  await view('manager-activity');
  await signOut(page);
  await signIn(page, 'chair');
  await page.waitForSelector('#page-title');
  await view('committee-dashboard');

  // ---- a session that the server no longer knows: the next click says so, and nothing is lost silently -------------------
  await page.evaluate(() =>
    fetch('./api/auth/logout', { method: 'POST', headers: { 'X-Requested-With': 'maji-pay' } }),
  );
  await page.getByLabel('Show month').selectOption({ index: 1 });
  await page.waitForSelector('text=Your session ended. Sign in again.');
  await view('signin-session-ended');
}
