import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import { balanceOf } from '../src/server/queries.ts';
import { ledgerIsSound, verifyLedger } from '../src/server/journal.ts';
import {
  getRequest,
  refreshRequest,
  startPayment,
} from '../src/server/services/customer.ts';
import { importStatement, listExceptions } from '../src/server/services/imports.ts';
import { billMonth, closeMonth, customerActor, fixture, type Fixture } from './helpers.ts';

const rejects = async (p: Promise<unknown>, code: string, re?: RegExp) =>
  assert.rejects(
    p,
    (e: unknown) => e instanceof AppError && e.code === code && (re ? re.test(e.message) : true),
  );

let k = 0;
const key = () => `test-key-${String(++k).padStart(6, '0')}`;
const PHONE = '0712 000 111';

async function owing(): Promise<Fixture> {
  const f = await fixture();
  billMonth(f, { 'KJ-0101': 10, 'KJ-0102': 10, 'KJ-0103': 10, 'KJ-0201': 10 }); // KJ-0101 owes 680
  return f;
}

const start = (f: Fixture, over: Record<string, unknown> = {}, account = 'KJ-0101') =>
  startPayment(f.ctx, customerActor(f, account), {
    amount: 300,
    phone: PHONE,
    provider: 'gateway_mock',
    createKey: key(),
    ...over,
  });

const succeed = (f: Fixture, over: Record<string, unknown> = {}) =>
  f.mock.settle(f.mock.last().id, {
    status: 'succeeded',
    mpesa_receipt: 'MOCKAB12CD',
    result_desc: 'ok',
    ...over,
  });

const sound = (f: Fixture) =>
  assert.ok(ledgerIsSound(verifyLedger(f.ctx)), JSON.stringify(verifyLedger(f.ctx)));

describe('paying by prompt: the happy path', () => {
  test('creates a request first, sends the account number as the reference, and records nothing until the gateway says succeeded', async () => {
    const f = await owing();
    const r = await start(f);
    assert.equal(r.state, 'awaiting');
    assert.equal(f.mock.created[0]?.input.reference, 'KJ-0101');
    assert.equal(f.mock.created[0]?.input.amount, 300);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
    f.clock.advance(2000);
    const again = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(again.state, 'awaiting'); // still pending at the gateway: "confirming", never "paid"
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
    succeed(f);
    f.clock.advance(2000);
    const done = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(done.state, 'recorded');
    assert.equal(done.receiptNumber, 1);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 380);
    sound(f);
    f.close();
  });

  test('polling more often than the gap does not ask the gateway again', async () => {
    const f = await owing();
    const r = await start(f);
    f.clock.advance(2000);
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    const polls = f.mock.polls;
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(f.mock.polls, polls);
    f.close();
  });

  test('honours Retry-After: no asks until it has passed', async () => {
    const f = await owing();
    const r = await start(f);
    f.mock.rateLimit = 30;
    f.clock.advance(2000);
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    const polls = f.mock.polls;
    f.clock.advance(10_000);
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(f.mock.polls, polls);
    f.mock.rateLimit = null;
    f.clock.advance(25_000);
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(f.mock.polls, polls + 1);
    f.close();
  });
});

describe('double submit, reload and replay', () => {
  test('the same create key is the same request: the gateway is called once', async () => {
    const f = await owing();
    const createKey = key();
    const a = await start(f, { createKey });
    const b = await start(f, { createKey });
    assert.equal(b.id, a.id);
    assert.equal(f.mock.created.length, 1);
    f.close();
  });

  test('another customer cannot reuse the key or read the request', async () => {
    const f = await owing();
    const createKey = key();
    const a = await start(f, { createKey });
    await rejects(start(f, { createKey }, 'KJ-0102'), 'conflict', /already in use/);
    assert.throws(() => getRequest(f.ctx, customerActor(f, 'KJ-0102'), a.id), AppError);
    f.close();
  });

  test('the same success seen twice is one payment (a reload, two tabs)', async () => {
    const f = await owing();
    const r = await start(f);
    succeed(f);
    f.clock.advance(2000);
    const a = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    f.clock.advance(2000);
    const b = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(a.receiptNumber, b.receiptNumber);
    assert.equal(f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM payments')?.n, 1);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 380);
    f.close();
  });

  test('an answer lost on the way back: the retry carries the same key and the gateway replays the same payment', async () => {
    const f = await owing();
    f.mock.dropResponse = true;
    const r = await start(f);
    assert.equal(r.state, 'sending');
    assert.equal(r.needsRetry, true);
    f.mock.dropResponse = false;
    const retried = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id, PHONE);
    assert.equal(retried.state, 'awaiting');
    assert.equal(f.mock.created.length, 1, 'one prompt only');
    f.close();
  });

  test('the gateway refusing a second prompt for the same account while one is pending is reported plainly', async () => {
    const f = await owing();
    f.mock.referencePending = true;
    const r = await start(f);
    assert.equal(r.state, 'failed');
    assert.match(r.resultText ?? '', /already waiting/);
    f.close();
  });
});

describe('failure paths', () => {
  test('gateway unreachable at the start: nothing was sent and the request can be retried', async () => {
    const f = await owing();
    f.mock.down = true;
    await rejects(start(f), 'gateway_unreachable', /Nothing was sent/);
    assert.equal(f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM payment_requests')?.n, 0);
    f.close();
  });

  test('an amount over the gateway’s cap is refused with what to do, before anything is stored', async () => {
    const f = await owing();
    f.mock.cap = 1_000;
    await rejects(start(f, { amount: 1_500 }), 'validation', /up to KES 1,000.*another payment/);
    assert.equal(f.mock.created.length, 0);
    f.close();
  });

  test('declined, cancelled and timed out end the request without touching the balance', async () => {
    for (const [status, state] of [
      ['failed', 'failed'],
      ['cancelled', 'cancelled'],
      ['timed_out', 'timed_out'],
    ] as const) {
      const f = await owing();
      const r = await start(f);
      f.mock.settle(f.mock.last().id, { status, result_desc: 'x' });
      f.clock.advance(2000);
      const done = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
      assert.equal(done.state, state);
      assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
      f.close();
    }
  });

  test('a request that never reached the gateway is given up on after the window, with nothing charged', async () => {
    const f = await owing();
    f.mock.dropResponse = true;
    const r = await start(f);
    f.mock.dropResponse = false;
    f.mock.down = true;
    f.clock.advance(16 * 60_000);
    const done = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id, PHONE);
    assert.equal(done.state, 'timed_out');
    assert.match(done.resultText ?? '', /Nothing was charged/);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
    f.close();
  });

  test('needs_review is never applied: it goes to the exceptions queue with next steps', async () => {
    const f = await owing();
    const r = await start(f);
    f.mock.settle(f.mock.last().id, {
      status: 'needs_review',
      flags: ['callback_query_mismatch'],
      mpesa_receipt: 'MOCKRV0001',
    });
    f.clock.advance(2000);
    const done = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(done.state, 'needs_review');
    assert.equal(done.inReview, true);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
    const ex = listExceptions(f.ctx, f.treasurer);
    assert.equal(ex[0]?.kind, 'gateway_review');
    assert.match(ex[0]?.detail ?? '', /Check the paybill statement.*MOCKRV0001/);
    f.close();
  });

  test('a late success is never applied automatically, but importing the statement then records it once', async () => {
    const f = await owing();
    const r = await start(f);
    f.mock.settle(f.mock.last().id, {
      status: 'needs_review',
      flags: ['late_success'],
      mpesa_receipt: 'MOCKLATE01',
    });
    f.clock.advance(2000);
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(listExceptions(f.ctx, f.treasurer)[0]?.kind, 'late_success');
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
    importStatement(f.ctx, f.treasurer, {
      filename: 's.csv',
      text: 'Receipt No.,Completion Time,Paid In,A/C No.\nMOCKLATE01,2026-11-20 10:05,300,KJ-0101\n',
    });
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 380);
    sound(f);
    f.close();
  });

  test('a success after our own timeout is held for a person, not applied', async () => {
    const f = await owing();
    const r = await start(f);
    f.mock.settle(f.mock.last().id, { status: 'timed_out' });
    f.clock.advance(2000);
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(getRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id).state, 'timed_out');
    // the gateway later reports a success for the same payment
    succeed(f);
    f.clock.advance(3_000);
    const late = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(late.state, 'needs_review');
    assert.equal(listExceptions(f.ctx, f.treasurer)[0]?.kind, 'late_success');
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
    f.close();
  });

  test('a success that disagrees with the request (amount, reference, no receipt) is a mismatch, not a payment', async () => {
    for (const patch of [
      { amount: 999 },
      { reference: 'KJ-0102' },
      { mpesa_receipt: undefined },
      { currency: 'USD' },
    ]) {
      const f = await owing();
      const r = await start(f);
      succeed(f, patch);
      f.clock.advance(2000);
      const done = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
      assert.equal(done.state, 'mismatch', JSON.stringify(patch));
      assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
      assert.equal(listExceptions(f.ctx, f.treasurer)[0]?.kind, 'gateway_mismatch');
      f.close();
    }
  });
});

describe('a callback that arrives after the month was closed', () => {
  test('the month cannot be closed while a prompt is still waiting for the gateway', async () => {
    const f = await owing();
    await start(f);
    assert.throws(
      () => closeMonth(f),
      (e: unknown) => e instanceof AppError && /still waiting/.test(e.message),
    );
    f.close();
  });

  test('a prompt that had timed out and then succeeds goes to a person; recording it later books it in the open month, with a note', async () => {
    const f = await owing();
    const r = await start(f, { amount: 300 });
    f.mock.settle(f.mock.last().id, { status: 'timed_out' });
    f.clock.advance(2000);
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    closeMonth(f); // November is closed
    succeed(f);
    f.clock.advance(3_000);
    const late = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(late.state, 'needs_review');
    assert.equal(listExceptions(f.ctx, f.treasurer)[0]?.kind, 'late_success');
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
    importStatement(f.ctx, f.treasurer, {
      filename: 's.csv',
      text: 'Receipt No.,Completion Time,Paid In,A/C No.\nMOCKAB12CD,2026-11-20 10:05,300,KJ-0101\n',
    });
    const p = f.ctx.db.one<{ period: string; note: string }>('SELECT period, note FROM payments');
    assert.equal(p?.period, '2026-12');
    assert.match(
      p?.note ?? '',
      /Paid in November 2026; booked in December 2026 because the earlier month is closed/,
    );
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 380);
    sound(f);
    f.close();
  });
});

describe('paying for an account from the statement as well', () => {
  test('a prompt that also appears on the statement is one payment', async () => {
    const f = await owing();
    const r = await start(f);
    succeed(f);
    f.clock.advance(2000);
    await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    const s = importStatement(f.ctx, f.treasurer, {
      filename: 's.csv',
      text: 'Receipt No.,Completion Time,Paid In,A/C No.\nMOCKAB12CD,2026-11-20 10:05,300,KJ-0101\n',
    });
    assert.equal(s.duplicate, 1);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 380);
    f.close();
  });

  test('a statement that parked the money first: the prompt knows whose it was and applies it, once', async () => {
    const f = await owing();
    importStatement(f.ctx, f.treasurer, {
      filename: 's.csv',
      text: 'Receipt No.,Completion Time,Paid In,A/C No.\nMOCKAB12CD,2026-11-20 10:05,300,\n',
    });
    assert.equal(listExceptions(f.ctx, f.treasurer)[0]?.kind, 'unmatched_account');
    const r = await start(f);
    succeed(f);
    f.clock.advance(2000);
    const done = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(done.state, 'recorded');
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 380);
    assert.equal(listExceptions(f.ctx, f.treasurer).length, 0);
    sound(f);
    f.close();
  });
});

describe('the sandbox: opt-in, acknowledged every time, KES 1, kept out of balances', () => {
  test('refused without the acknowledgement', async () => {
    const f = await owing();
    await rejects(start(f, { provider: 'gateway_sandbox' }), 'validation', /Confirm that you understand/);
    assert.equal(f.sandbox.created.length, 0);
    f.close();
  });

  test('charges KES 1 whatever was asked, and a success is a test receipt that touches no balance', async () => {
    const f = await owing();
    const r = await start(f, { provider: 'gateway_sandbox', amount: 500, acknowledgedSandbox: true });
    assert.equal(f.sandbox.created[0]?.input.amount, 1);
    f.sandbox.settle(f.sandbox.last().id, { status: 'succeeded', mpesa_receipt: 'SBXTEST001' });
    f.clock.advance(2000);
    const done = await refreshRequest(f.ctx, customerActor(f, 'KJ-0101'), r.id);
    assert.equal(done.state, 'test_succeeded');
    assert.equal(done.testReceiptNumber, 1);
    assert.equal(done.isTest, true);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 680);
    assert.equal(f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM payments')?.n, 0);
    f.close();
  });

  test('a stricter reading of the acknowledgement: anything but true is refused', async () => {
    const f = await owing();
    for (const ack of ['yes', 1, 'true', undefined]) {
      await rejects(start(f, { provider: 'gateway_sandbox', acknowledgedSandbox: ack }), 'validation');
    }
    f.close();
  });
});

describe('input', () => {
  test('a phone that is not a Kenyan mobile, an unknown provider, a missing key and a fractional amount are all refused', async () => {
    const f = await owing();
    await rejects(start(f, { phone: '12345' }), 'validation', /Kenyan mobile/);
    await rejects(start(f, { provider: 'paypal' }), 'validation', /Choose how to pay/);
    await rejects(start(f, { createKey: 'x' }), 'validation', /safety key/);
    await rejects(start(f, { amount: 10.5 }), 'validation');
    await rejects(start(f, { amount: 0 }), 'validation');
    f.close();
  });

  test('the stored request keeps only a masked phone number', async () => {
    const f = await owing();
    await start(f);
    const row = f.ctx.db.one<{ phone_masked: string }>('SELECT phone_masked FROM payment_requests');
    assert.equal(row?.phone_masked, '2547****111');
    assert.doesNotMatch(JSON.stringify(f.ctx.db.all('SELECT * FROM payment_requests')), /712000111/);
    f.close();
  });
});
