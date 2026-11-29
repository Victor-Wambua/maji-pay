import {
  GatewayError,
  type CreatePaymentInput,
  type GatewayClient,
  type GatewayConfig,
  type GatewayPayment,
} from './types.ts';

/** The owner's gateways. The key is the gateway's *publishable* demo key: public by design, capped and rate limited. */
export const MOCK_GATEWAY_URL = 'https://mpesa-gateway.victorwambua004.workers.dev';
export const SANDBOX_GATEWAY_URL = 'https://gateway-sbx.victorwambua004.workers.dev';
export const PUBLISHABLE_DEMO_KEY = 'pk_sandbox_duka_demo_4f9c2a7e';

export interface HttpGatewayOptions {
  baseUrl: string;
  key?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Retry-After is seconds or an HTTP date; clamp it to something a person will wait for. */
export function parseRetryAfter(header: string | null, nowMs: number): number | null {
  if (!header) return null;
  const t = header.trim();
  let sec: number;
  if (/^\d+$/.test(t)) sec = Number(t);
  else {
    const at = Date.parse(t);
    if (Number.isNaN(at)) return null;
    sec = Math.ceil((at - nowMs) / 1000);
  }
  return Math.min(600, Math.max(1, sec));
}

export function createHttpGateway(opts: HttpGatewayOptions, now: () => number = Date.now): GatewayClient {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const key = opts.key ?? PUBLISHABLE_DEMO_KEY;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const doFetch = (url: string, init: RequestInit) =>
    (opts.fetch ?? globalThis.fetch.bind(globalThis))(url, init);

  async function call(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string>; auth?: boolean } = {},
  ) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method: init.method ?? 'GET',
        signal: ctrl.signal,
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          ...(init.auth === false ? {} : { Authorization: `Bearer ${key}` }),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...init.headers,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch {
      throw new GatewayError('unreachable', 'Could not reach the payment gateway.');
    } finally {
      clearTimeout(timer);
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* not JSON: handled below */
    }
    const body = (typeof json === 'object' && json !== null ? json : {}) as {
      data?: unknown;
      error?: { code?: string; message?: string };
    };
    if (res.ok && body.data !== undefined) return { status: res.status, data: body.data };
    const code = body.error?.code ?? '';
    const message = body.error?.message || `The gateway answered with HTTP ${res.status}.`;
    if (res.status === 429)
      throw new GatewayError(
        'rate_limited',
        message,
        parseRetryAfter(res.headers.get('Retry-After'), now()) ?? 30,
      );
    if (code === 'phone_not_approved') throw new GatewayError('phone_not_approved', message);
    if (code === 'amount_exceeds_key_cap') throw new GatewayError('over_cap', message);
    if (code === 'idempotency_conflict') throw new GatewayError('idempotency_conflict', message);
    if (code === 'reference_pending') throw new GatewayError('reference_pending', message);
    if (res.status === 401) throw new GatewayError('unauthorized', message);
    if (res.status === 404) throw new GatewayError('not_found', message);
    if (res.status === 400 || res.status === 422) throw new GatewayError('validation', message);
    throw new GatewayError('server', message);
  }

  return {
    async config() {
      return (await call('/v1/config', { auth: false })).data as GatewayConfig;
    },
    async createPayment(input: CreatePaymentInput, idempotencyKey: string) {
      const r = await call('/v1/payments', {
        method: 'POST',
        body: input,
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      return { payment: r.data as GatewayPayment, replayed: r.status === 200 };
    },
    async getPayment(id: string) {
      return (await call(`/v1/payments/${encodeURIComponent(id)}`)).data as GatewayPayment;
    },
  };
}
