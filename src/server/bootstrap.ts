import type { Hono } from 'hono';
import type { Clock } from '../shared/time.ts';
import { DEFAULT_CONFIG, type Config, type Ctx, type GatewayRegistry } from './context.ts';
import type { Db } from './db/types.ts';
import { createHttpGateway, MOCK_GATEWAY_URL, SANDBOX_GATEWAY_URL } from './gateway/http.ts';
import { createSimulator } from './gateway/simulator.ts';
import { createApp, type AppEnv, type AppOptions } from './http/app.ts';
import type { CookieMode } from './http/cookies.ts';

export interface ServerOptions {
  db: Db;
  clock: Clock;
  cfg?: Partial<Config>;
  gateways?: Partial<GatewayRegistry>;
  cookieMode?: CookieMode;
  log?: AppOptions['log'];
  /** Used by the real HTTP gateways. Tests pass a stub; the browser passes its own `fetch`. */
  fetch?: typeof fetch;
}

/** Builds the server: the same code a Node or Worker deployment runs, given a database, a clock and gateways. */
export function createServer(opts: ServerOptions): { ctx: Ctx; app: Hono<AppEnv> } {
  const cfg: Config = { ...DEFAULT_CONFIG, ...opts.cfg };
  const f = opts.fetch;
  const gateways: GatewayRegistry = {
    gateway_mock:
      opts.gateways?.gateway_mock ??
      createHttpGateway({ baseUrl: MOCK_GATEWAY_URL, ...(f ? { fetch: f } : {}) }, () => opts.clock.now()),
    gateway_sandbox:
      opts.gateways?.gateway_sandbox ??
      createHttpGateway({ baseUrl: SANDBOX_GATEWAY_URL, ...(f ? { fetch: f } : {}) }, () => opts.clock.now()),
    simulator: opts.gateways?.simulator ?? createSimulator(opts.clock),
  };
  const ctx: Ctx = { db: opts.db, clock: opts.clock, cfg, gateways };
  const app = createApp({
    ctx,
    ...(opts.cookieMode ? { cookieMode: opts.cookieMode } : {}),
    ...(opts.log ? { log: opts.log } : {}),
  });
  return { ctx, app };
}
