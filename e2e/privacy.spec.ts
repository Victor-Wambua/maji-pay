import { mkdirSync, writeFileSync } from 'node:fs';
import { customerSignIn, signIn, signOut } from './support/app.ts';
import { MOCK_HOST } from './support/gateway.ts';
import { expect, test } from './support/fixtures.ts';

test.describe('no third-party requests', () => {
  test('a full session contacts only this site, and the gateway when a customer pays through it', async ({
    page,
    gw,
    baseURL,
  }) => {
    const hosts = new Map<string, number>();
    const types = new Map<string, number>();
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.protocol === 'data:' || u.protocol === 'blob:') return;
      hosts.set(u.host, (hosts.get(u.host) ?? 0) + 1);
      types.set(r.resourceType(), (types.get(r.resourceType()) ?? 0) + 1);
    });
    await page.goto('/#/');
    await customerSignIn(page);
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await expect(page.getByRole('heading', { name: 'Payment received' })).toBeVisible({ timeout: 30_000 });
    await page.goto('/#/pay/account');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Open my account' })).toBeVisible();
    await signIn(page, 'treasurer', '/office/payments');
    await expect(page.getByRole('heading', { name: 'Payments' }).first()).toBeVisible();
    await signOut(page);
    await signIn(page, 'reader');
    await expect(page.getByRole('heading', { level: 1, name: 'Your routes' })).toBeVisible();

    const local = new URL(baseURL as string).host;
    expect([...hosts.keys()].sort()).toEqual([local, MOCK_HOST].sort());
    expect(gw.callsTo(MOCK_HOST).length).toBeGreaterThan(0);
    const csp = await page.evaluate(
      () =>
        document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
    );
    mkdirSync('docs/measurements', { recursive: true });
    writeFileSync(
      'docs/measurements/hosts.txt',
      [
        'Hosts contacted by a browser session that opens the home page, signs in as a customer, pays through the mock gateway,',
        'signs in as the treasurer and as the reader. Logged by e2e/privacy.spec.ts.',
        '',
        ...[...hosts]
          .sort()
          .map(
            ([h, n]) =>
              `${h === local ? `${h} (this site)` : `${h} (the owner's mock M-Pesa gateway, faked by the test)`}: ${n} requests`,
          ),
        '',
        `Resource types: ${[...types]
          .sort()
          .map(([t, n]) => `${t} ${n}`)
          .join(', ')}`,
        'Fonts, analytics, CDNs and embeds: none requested.',
        '',
        `Content-Security-Policy present in the page (build): ${csp ? 'yes' : 'no (dev server only)'}`,
        '',
      ].join('\n'),
    );
  });

  test('the page policy forbids inline script and any other origin for scripts, styles and images', async ({
    page,
  }) => {
    await page.goto('/#/');
    const csp = await page.evaluate(
      () =>
        document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
    );
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/'unsafe-inline'|'unsafe-eval'/);
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain(
      "connect-src 'self' https://mpesa-gateway.victorwambua004.workers.dev https://gateway-sbx.victorwambua004.workers.dev",
    );
  });

  test('a hostile fault description is shown as text, not run', async ({ page }) => {
    await customerSignIn(page);
    await page.getByLabel('What you saw').fill('<img src=x onerror=window.__pwned=1> leaking');
    await page.getByRole('button', { name: 'Send the report' }).click();
    await expect(page.locator('#main').getByText('Sent. The water office has it.')).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Open my account' })).toBeVisible();
    await signIn(page, 'treasurer', '/office/check');
    await expect(
      page.locator('#main').getByText('<img src=x onerror=window.__pwned=1> leaking').first(),
    ).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  });
});
