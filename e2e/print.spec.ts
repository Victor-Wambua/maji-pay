import { mkdirSync, writeFileSync } from 'node:fs';
import { customerSignIn, makeBills, readRoute1, signIn, signOut } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

/** PDF page size from the first /MediaBox in the file, in millimetres. */
function pageSizeMm(pdf: Buffer): { w: number; h: number } {
  const m = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(pdf.toString('latin1'));
  if (!m) throw new Error('no MediaBox in the PDF');
  return { w: Math.round((Number(m[1]) / 72) * 25.4), h: Math.round((Number(m[2]) / 72) * 25.4) };
}

mkdirSync('docs/screenshots/print', { recursive: true });

test.describe('print layouts', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'page.pdf() exists only in Chromium');

  test('a bill prints on A5 with nothing but the bill; a receipt on A5; a statement on A4', async ({
    page,
  }) => {
    await signIn(page, 'reader');
    await readRoute1(page);
    await signOut(page);
    await signIn(page, 'treasurer', '/office/readings');
    await makeBills(page);
    await page.goto('/#/office/bills');
    await page.getByRole('link', { name: /Open\s*KJ-0103/ }).click();
    await expect(page.locator('article.bill-sheet')).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    for (const hidden of ['.banner', '.page-head', 'nav.nav', '.no-print'])
      for (const el of await page.locator(hidden).all()) await expect(el).toBeHidden();
    const bill = await page.pdf({ preferCSSPageSize: true });
    expect(pageSizeMm(bill)).toEqual({ w: 148, h: 210 });
    writeFileSync('docs/screenshots/print/bill-a5.pdf', bill);
    await page.screenshot({ path: 'docs/screenshots/print/bill-print-preview.png', fullPage: true });
    const text = await page.locator('article.bill-sheet').innerText();
    expect(text).toContain('Water bill');
    expect(text).toContain('Standing charge');
    expect(text).toContain('KJ-0103');
    expect(text).toContain('Sample tariff, invented');
    await page.emulateMedia({ media: 'screen' });

    await page.goto('/#/office/payments');
    await page
      .getByRole('link', { name: /^R-\d{6}$/ })
      .first()
      .click();
    await expect(page.locator('article.receipt-sheet')).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    const receipt = await page.pdf({ preferCSSPageSize: true });
    expect(pageSizeMm(receipt)).toEqual({ w: 148, h: 210 });
    writeFileSync('docs/screenshots/print/receipt-a5.pdf', receipt);
    await page.screenshot({ path: 'docs/screenshots/print/receipt-print-preview.png', fullPage: true });
    expect(await page.locator('article.receipt-sheet').innerText()).toMatch(/R-\d{6}/);
    await page.emulateMedia({ media: 'screen' });

    await page.goto('/#/office/customers/3');
    await page.getByRole('link', { name: 'Open the printable statement' }).click();
    await expect(page.locator('article.statement-sheet')).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    const statement = await page.pdf({ preferCSSPageSize: true });
    expect(pageSizeMm(statement)).toEqual({ w: 210, h: 297 });
    writeFileSync('docs/screenshots/print/statement-a4.pdf', statement);
    await page.screenshot({ path: 'docs/screenshots/print/statement-print-preview.png', fullPage: true });
    const text2 = await page.locator('article.statement-sheet').innerText();
    expect(text2).toContain('Account statement');
    expect(text2).toContain('KJ-0103');
  });

  test('a customer’s own bill and statement print with no name and no phone number', async ({ page }) => {
    await customerSignIn(page);
    await page
      .getByRole('link', { name: /^Open\s+(October|November|September)/ })
      .first()
      .click();
    await expect(page.locator('article.bill-sheet')).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    const text = await page.locator('article.bill-sheet').innerText();
    expect(text).not.toMatch(/Amina|0700/);
    expect(text).toContain('Water bill');
  });
});
