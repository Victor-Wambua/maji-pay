import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  createHttpGateway,
  MOCK_GATEWAY_URL,
  parseRetryAfter,
  PUBLISHABLE_DEMO_KEY,
  SANDBOX_GATEWAY_URL,
} from '../src/server/gateway/http.ts';
import type { GatewayError } from '../src/server/gateway/types.ts';

/**
 * Contract tests: the requests and responses are pinned to the shapes in the gateway's docs/API.md. The fetch is
 * a fake; nothing here touches the network.
 */
interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}
function fake(respond: (seen: Seen) => Response | Promise<Response>) {
  const calls: Seen[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const seen: Seen = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(seen);
    return respond(seen);
  }) as typeof fetch;
  return { f, calls };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const payment = {
  id: 'pay_1',
  reference: 'AFAAAAAAAA',
  amount: 1000,
  currency: 'KES',
  phone_masked: '2547****111',
  status: 'pending',
  created_at: 'a',
  updated_at: 'a',
  expires_at: 'a',
  flags: [],
};

describe('the gateway client', () => {
  test('creates a payment with the Idempotency-Key, the publishable key and the documented body', async () => {
    const { f, calls } = fake(() => json(202, { data: payment }));
    const g = createHttpGateway({ baseUrl: `${MOCK_GATEWAY_URL}/`, fetch: f });
    const r = await g.createPayment(
      {
        amount: 1000,
        phone: '254712000111',
        reference: 'AFAAAAAAAA',
        description: 'School fees',
        scenario: 'success',
      },
      'ada-key-12345678',
    );
    assert.equal(r.replayed, false);
    assert.equal(calls[0]?.url, `${MOCK_GATEWAY_URL}/v1/payments`);
    assert.equal(calls[0]?.method, 'POST');
    assert.equal(calls[0]?.headers.get('authorization'), `Bearer ${PUBLISHABLE_DEMO_KEY}`);
    assert.equal(calls[0]?.headers.get('idempotency-key'), 'ada-key-12345678');
    assert.equal(calls[0]?.headers.get('content-type'), 'application/json');
    assert.deepEqual(calls[0]?.body, {
      amount: 1000,
      phone: '254712000111',
      reference: 'AFAAAAAAAA',
      description: 'School fees',
      scenario: 'success',
    });
    assert.ok(PUBLISHABLE_DEMO_KEY.startsWith('pk_'), 'only a publishable key ever ships in the page');
  });

  test('HTTP 200 means the same Idempotency-Key was replayed', async () => {
    const { f } = fake(() => json(200, { data: payment }));
    const r = await createHttpGateway({ baseUrl: SANDBOX_GATEWAY_URL, fetch: f }).createPayment(
      { amount: 1, phone: '254712000111', reference: 'AFAAAAAAAA' },
      'ada-key-12345678',
    );
    assert.equal(r.replayed, true);
  });

  test('reads a payment by id, and reads the config without credentials', async () => {
    const { f, calls } = fake((s) =>
      s.url.endsWith('/v1/config')
        ? json(200, {
            data: {
              mode: 'mock',
              moves_real_money: false,
              limits: { publishable_key_max_amount: 1000 },
              scenarios: [],
            },
          })
        : json(200, { data: payment }),
    );
    const g = createHttpGateway({ baseUrl: MOCK_GATEWAY_URL, fetch: f });
    assert.equal((await g.getPayment('pay/1')).id, 'pay_1');
    assert.equal(calls[0]?.url, `${MOCK_GATEWAY_URL}/v1/payments/pay%2F1`);
    assert.equal(calls[0]?.headers.get('authorization'), `Bearer ${PUBLISHABLE_DEMO_KEY}`);
    assert.equal((await g.config()).limits.publishable_key_max_amount, 1000);
    assert.equal(calls[1]?.headers.get('authorization'), null);
  });

  test('maps each documented error to a kind', async () => {
    const cases: [number, string, string, string][] = [
      [422, 'amount_exceeds_key_cap', 'over_cap', 'x'],
      [403, 'phone_not_approved', 'phone_not_approved', 'x'],
      [409, 'idempotency_conflict', 'idempotency_conflict', 'x'],
      [409, 'reference_pending', 'reference_pending', 'x'],
      [401, 'unauthorized', 'unauthorized', 'x'],
      [404, 'not_found', 'not_found', 'x'],
      [422, 'validation_error', 'validation', 'x'],
      [400, 'invalid_json', 'validation', 'x'],
      [500, 'internal_error', 'server', 'x'],
      [503, 'not_configured', 'server', 'x'],
    ];
    for (const [status, code, kind] of cases) {
      const { f } = fake(() => json(status, { error: { code, message: 'm' } }));
      await assert.rejects(
        createHttpGateway({ baseUrl: MOCK_GATEWAY_URL, fetch: f }).getPayment('p'),
        (e: GatewayError) => e.kind === kind,
        `${status} ${code}`,
      );
    }
  });

  test('a 429 carries Retry-After in seconds or as a date; a network failure or timeout is "unreachable"', async () => {
    const { f } = fake(() =>
      json(429, { error: { code: 'rate_limited', message: 'slow' } }, { 'Retry-After': '17' }),
    );
    await assert.rejects(
      createHttpGateway({ baseUrl: MOCK_GATEWAY_URL, fetch: f }).getPayment('p'),
      (e: GatewayError) => e.kind === 'rate_limited' && e.retryAfterSec === 17,
    );
    const down = (async () => {
      throw new TypeError('network');
    }) as typeof fetch;
    await assert.rejects(
      createHttpGateway({ baseUrl: MOCK_GATEWAY_URL, fetch: down }).getPayment('p'),
      (e: GatewayError) => e.kind === 'unreachable',
    );
    const hang = ((_u: unknown, init?: RequestInit) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      )) as typeof fetch;
    await assert.rejects(
      createHttpGateway({ baseUrl: MOCK_GATEWAY_URL, fetch: hang, timeoutMs: 20 }).getPayment('p'),
      (e: GatewayError) => e.kind === 'unreachable',
    );
    const html = (async () => new Response('<html>oops</html>', { status: 502 })) as typeof fetch;
    await assert.rejects(
      createHttpGateway({ baseUrl: MOCK_GATEWAY_URL, fetch: html }).getPayment('p'),
      (e: GatewayError) => e.kind === 'server',
    );
  });

  test('parseRetryAfter clamps to something a person will wait for', () => {
    assert.equal(parseRetryAfter(null, 0), null);
    assert.equal(parseRetryAfter('abc', 0), null);
    assert.equal(parseRetryAfter('0', 0), 1);
    assert.equal(parseRetryAfter('99999', 0), 600);
    assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 0), 10);
  });

  test('the tests themselves cannot reach a live gateway', async () => {
    await assert.rejects(fetch(`${MOCK_GATEWAY_URL}/v1/health`), /must not use the network/);
    await assert.rejects(fetch(`${SANDBOX_GATEWAY_URL}/v1/health`), /must not use the network/);
  });
});
