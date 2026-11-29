import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createSimulator, SCENARIOS } from '../src/server/gateway/simulator.ts';
import type { GatewayError } from '../src/server/gateway/types.ts';
import { ManualClock } from '../src/shared/time.ts';
import { T0 } from './helpers.ts';

const input = (scenario?: string) => ({
  amount: 50_000,
  phone: '254712000111',
  reference: 'AFAAAAAAAA',
  ...(scenario ? { scenario } : {}),
});

describe('the in-page simulator', () => {
  test('success: pending, then succeeded with a SIM receipt; the receipt is not shown before success', async () => {
    const clock = new ManualClock(T0);
    const g = createSimulator(clock);
    const { payment } = await g.createPayment(input(), 'key-000000001');
    assert.equal(payment.status, 'pending');
    assert.equal(payment.mpesa_receipt, undefined);
    assert.equal(payment.phone_masked, '2547****111');
    clock.advance(3000);
    const done = await g.getPayment(payment.id);
    assert.equal(done.status, 'succeeded');
    assert.match(done.mpesa_receipt ?? '', /^SIM[0-9A-F]{7}$/);
  });

  test('every scenario ends where the gateway documents it', async () => {
    const expected: Record<string, string> = {
      success: 'succeeded',
      insufficient_funds: 'failed',
      wrong_pin: 'failed',
      cancelled_by_user: 'cancelled',
      callback_then_query_disagree: 'needs_review',
    };
    for (const s of SCENARIOS.filter((x) => x !== 'timeout_no_callback')) {
      const clock = new ManualClock(T0);
      const g = createSimulator(clock);
      const { payment } = await g.createPayment(input(s), `key-${s}-0001`);
      clock.advance(3500);
      assert.equal((await g.getPayment(payment.id)).status, expected[s], s);
    }
    const clock = new ManualClock(T0);
    const g = createSimulator(clock);
    const { payment } = await g.createPayment(input('timeout_no_callback'), 'key-timeout-0001');
    clock.advance(60_000);
    assert.equal((await g.getPayment(payment.id)).status, 'pending');
    clock.advance(31_000);
    assert.equal((await g.getPayment(payment.id)).status, 'timed_out');
  });

  test("has the real gateway's idempotency rule, and no amount cap", async () => {
    const g = createSimulator(new ManualClock(T0));
    const a = await g.createPayment(input(), 'key-000000001');
    const b = await g.createPayment(input(), 'key-000000001');
    assert.equal(b.replayed, true);
    assert.equal(b.payment.id, a.payment.id);
    assert.equal(g.size(), 1);
    await assert.rejects(
      g.createPayment({ ...input(), amount: 1 }, 'key-000000001'),
      (e: GatewayError) => e.kind === 'idempotency_conflict',
    );
    await assert.rejects(
      g.createPayment(input('nonsense'), 'key-000000002'),
      (e: GatewayError) => e.kind === 'validation',
    );
    await assert.rejects(g.getPayment('nope'), (e: GatewayError) => e.kind === 'not_found');
    const cfg = await g.config();
    assert.equal(cfg.moves_real_money, false);
    assert.ok(cfg.limits.publishable_key_max_amount >= 1_000_000);
  });
});
