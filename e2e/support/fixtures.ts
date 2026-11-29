import { expect, test as base } from '@playwright/test';
import { FakeGateways, MOCK_HOST, SANDBOX_HOST } from './gateway.ts';

/**
 * Every test gets a page whose off-site requests go to the fake gateways (or are blocked), and fails if the page
 * logs a console error, throws, or contacts any host it should not.
 */
export const test = base.extend<{ gw: FakeGateways }>({
  gw: async ({ context, baseURL }, use) => {
    const gw = new FakeGateways();
    await gw.install(context, baseURL as string);
    await use(gw);
  },
  page: async ({ page, gw }, use) => {
    const problems: string[] = [];
    page.on('console', (m) => {
      // The one expected failure: a documented gateway call a test deliberately cuts off.
      if (
        m.type() === 'error' &&
        !(gw.everDown && /net::ERR_FAILED|Cross-Origin Request Blocked/.test(m.text()))
      )
        problems.push(`console error: ${m.text()}`);
    });
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    await use(page);
    const unexpected = [...gw.hostsSeen].filter((h) => h !== MOCK_HOST && h !== SANDBOX_HOST);
    expect(unexpected, 'the page contacted a host it should not').toEqual([]);
    expect(problems).toEqual([]);
  },
});
export { expect };
