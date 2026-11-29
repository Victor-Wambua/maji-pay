import type { BrowserContext, Route } from '@playwright/test';

/**
 * A fake of the two M-Pesa gateways, answering the page's calls from inside the browser context. The real hosts
 * are never contacted: every request to them is fulfilled here, and every other off-site request is aborted.
 * Behaviour follows the gateway's docs/API.md; outcomes follow the scenario the page asks for.
 */
export const MOCK_HOST = 'mpesa-gateway.victorwambua004.workers.dev';
export const SANDBOX_HOST = 'gateway-sbx.victorwambua004.workers.dev';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization,content-type,idempotency-key',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-expose-headers': 'Retry-After',
};

export interface GatewayCall {
  host: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

interface Stored {
  id: string;
  reference: string;
  amount: number;
  scenario: string;
  polls: number;
  receipt: string;
  override?: string;
}

const FINAL: Record<string, string> = {
  success: 'succeeded',
  cancelled_by_user: 'cancelled',
  wrong_pin: 'failed',
  insufficient_funds: 'failed',
  callback_then_query_disagree: 'needs_review',
  late_success: 'needs_review',
};

export class FakeGateways {
  readonly calls: GatewayCall[] = [];
  readonly hostsSeen = new Set<string>();
  private readonly payments = new Map<string, Stored>();
  private readonly byKey = new Map<string, Stored>();
  private n = 0;
  /** Polls before a payment leaves `pending`. Two keeps "confirming" on screen long enough to see. */
  pollsBeforeAnswer = 2;
  private isDown = false;
  everDown = false;
  get down(): boolean {
    return this.isDown;
  }
  set down(v: boolean) {
    this.isDown = v;
    if (v) this.everDown = true;
  }

  callsTo(host: string): GatewayCall[] {
    return this.calls.filter((c) => c.host === host);
  }

  /** Force the state of the most recent payment, as the gateway would after a late callback. */
  settleLast(status: string): void {
    const last = [...this.payments.values()].at(-1);
    if (last) last.override = status;
  }

  async install(context: BrowserContext, local: string): Promise<void> {
    const localOrigin = new URL(local).origin;
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === localOrigin || url.protocol === 'data:' || url.protocol === 'blob:')
        return route.fallback();
      this.hostsSeen.add(url.host);
      if (url.host === MOCK_HOST || url.host === SANDBOX_HOST) return this.handle(route, url);
      return route.abort();
    });
  }

  private async handle(route: Route, url: URL): Promise<void> {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const mock = url.host === MOCK_HOST;
    const body = req.postData() ? (JSON.parse(req.postData() as string) as Record<string, unknown>) : null;
    this.calls.push({
      host: url.host,
      method: req.method(),
      path: url.pathname,
      headers: req.headers(),
      body,
    });
    const reply = (status: number, data: unknown, extra: Record<string, string> = {}) =>
      route.fulfill({
        status,
        headers: { ...CORS, 'content-type': 'application/json', ...extra },
        body: JSON.stringify(data),
      });
    if (this.down) return route.abort('failed');

    if (req.method() === 'GET' && url.pathname === '/v1/config') {
      return reply(200, {
        data: {
          mode: mock ? 'mock' : 'sandbox',
          moves_real_money: mock ? false : null,
          limits: { publishable_key_max_amount: mock ? 1000 : 100 },
          scenarios: Object.keys(FINAL),
        },
      });
    }
    if (req.method() === 'POST' && url.pathname === '/v1/payments') {
      const key = req.headers()['idempotency-key'] as string;
      const prior = this.byKey.get(key);
      if (prior) return reply(200, { data: this.view(prior) });
      const amount = Number(body?.amount);
      if (amount > (mock ? 1000 : 100))
        return reply(422, { error: { code: 'amount_exceeds_key_cap', message: 'Over the cap.' } });
      this.n += 1;
      const stored: Stored = {
        id: `pay_e2e${this.n}`,
        reference: String(body?.reference),
        amount,
        scenario: mock ? String(body?.scenario ?? 'success') : 'success',
        polls: 0,
        receipt: `E2E${String(this.n).padStart(7, '0')}`,
      };
      this.payments.set(stored.id, stored);
      this.byKey.set(key, stored);
      return reply(202, { data: this.view(stored) });
    }
    const m = /^\/v1\/payments\/([^/]+)$/.exec(url.pathname);
    if (req.method() === 'GET' && m) {
      const p = this.payments.get(decodeURIComponent(m[1] as string));
      if (!p) return reply(404, { error: { code: 'not_found', message: 'No such payment.' } });
      p.polls += 1;
      return reply(200, { data: this.view(p) });
    }
    return reply(404, { error: { code: 'not_found', message: 'No such route.' } });
  }

  private view(p: Stored) {
    const final =
      p.override ??
      (p.scenario === 'timeout_no_callback'
        ? 'pending'
        : p.polls >= this.pollsBeforeAnswer
          ? (FINAL[p.scenario] ?? 'succeeded')
          : 'pending');
    const now = new Date().toISOString();
    return {
      id: p.id,
      reference: p.reference,
      amount: p.amount,
      currency: 'KES',
      phone_masked: '2547****007',
      status: final,
      ...(final === 'succeeded'
        ? { mpesa_receipt: p.receipt, result_desc: 'The service request is processed successfully.' }
        : {}),
      ...(final === 'needs_review' ? { mpesa_receipt: p.receipt } : {}),
      ...(final === 'cancelled' ? { result_desc: 'Request cancelled by user.' } : {}),
      created_at: now,
      updated_at: now,
      expires_at: now,
      flags:
        final === 'needs_review'
          ? [p.scenario === 'late_success' ? 'late_success' : 'callback_query_mismatch']
          : [],
    };
  }
}
