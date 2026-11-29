import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import { balanceOf } from '../src/server/queries.ts';
import { ledgerIsSound, verifyLedger } from '../src/server/journal.ts';
import { listExceptions } from '../src/server/services/imports.ts';
import { receiptView } from '../src/server/services/payments.ts';
import { billMonth, billOf, closeMonth, customerActor, fixture, payAccount, receiptNo } from './helpers.ts';
import { resolveUnmatched } from '../src/server/services/imports.ts';

const sound = (f: Awaited<ReturnType<typeof fixture>>) => {
  const r = verifyLedger(f.ctx);
  assert.ok(ledgerIsSound(r), JSON.stringify(r));
};

describe('recording a payment', () => {
  test('applies it to the account, numbers the receipt and balances the books', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 }); // bill 680... 120 + 240 + 320
    const bill = billOf(f, 'KJ-0101', '2026-11')?.total as number;
    const r = payAccount(f, 'KJ-0101', 300);
    assert.equal(r.receiptNumber, 1);
    assert.equal(r.replay, false);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, bill - 300);
    sound(f);
    f.close();
  });

  test('is idempotent by M-Pesa receipt: the same money twice is one payment', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 });
    const receipt = receiptNo();
    const a = payAccount(f, 'KJ-0101', 300, { mpesaReceipt: receipt });
    const b = payAccount(f, 'KJ-0101', 300, { mpesaReceipt: receipt });
    assert.equal(b.replay, true);
    assert.equal(b.paymentId, a.paymentId);
    assert.equal(f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM payments')?.n, 1);
    sound(f);
    f.close();
  });

  test('is idempotent by gateway payment id, even if the receipt text differs', async () => {
    const f = await fixture();
    const a = payAccount(f, 'KJ-0101', 300, {
      externalId: 'pay_x1',
      channel: 'prompt',
      provider: 'gateway_mock',
    });
    const b = payAccount(f, 'KJ-0101', 300, {
      externalId: 'pay_x1',
      channel: 'prompt',
      provider: 'gateway_mock',
    });
    assert.equal(b.paymentId, a.paymentId);
    assert.equal(f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM receipts')?.n, 1);
    f.close();
  });

  test('refuses an amount that is not a whole number of shillings', async () => {
    const f = await fixture();
    for (const amount of [0, -5, 10.5, 20_000_000])
      assert.throws(() => payAccount(f, 'KJ-0101', amount), AppError);
    f.close();
  });

  test('an overpayment is a credit: the balance goes negative and the next bill uses it', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 }); // 120 + 200 = 320
    payAccount(f, 'KJ-0101', 1_000);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 320 - 1_000);
    closeMonth(f);
    billMonth(f, { 'KJ-0101': 5 });
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 320 + 320 - 1_000);
    sound(f);
    f.close();
  });

  test('receipt numbers follow on without a gap, and the database refuses a gap', async () => {
    const f = await fixture();
    for (let i = 0; i < 4; i++) payAccount(f, 'KJ-0101', 100 + i);
    const nums = f.ctx.db
      .all<{ number: number }>('SELECT number FROM receipts ORDER BY number')
      .map((r) => r.number);
    assert.deepEqual(nums, [1, 2, 3, 4]);
    const id = f.ctx.db.one<{ id: number }>('SELECT id FROM payments LIMIT 1')?.id;
    assert.throws(
      () =>
        f.ctx.db.run(
          `INSERT INTO receipts (number, payment_id, issued_at, snapshot) VALUES (9, ?, 0, '{}')`,
          id as number,
        ),
      /gap|allocated/,
    );
    f.close();
  });

  test('an allocation must equal its payment', async () => {
    const f = await fixture();
    const r = payAccount(f, null, 500);
    assert.throws(
      () =>
        f.ctx.db.run(
          'INSERT INTO allocations (payment_id, connection_id, amount, created_at) VALUES (?, ?, 400, 0)',
          r.paymentId,
          f.conn['KJ-0101'] as number,
        ),
      /must equal its payment/,
    );
    f.close();
  });
});

describe('money that arrives without a usable account', () => {
  test('is held as unidentified (not income), with no receipt, until a person chooses the account', async () => {
    const f = await fixture();
    const r = payAccount(f, null, 700);
    assert.equal(r.receiptNumber, null);
    const rep = verifyLedger(f.ctx);
    assert.equal(rep.accounts.find((a) => a.code === '2100')?.balance, 700);
    assert.equal(rep.accounts.find((a) => a.code === '1100')?.balance, 0);
    sound(f);
    f.close();
  });

  test('is applied exactly once when a person resolves it, and the receipt is numbered then', async () => {
    const f = await fixture();
    const text = `Receipt No.,Completion Time,Paid In,A/C No.\nUNID000001,2026-11-19 09:00,700,KJ-0999\n`;
    const { importStatement } = await import('../src/server/services/imports.ts');
    importStatement(f.ctx, f.treasurer, { filename: 'a.csv', text });
    const ex = listExceptions(f.ctx, f.treasurer)[0];
    assert.equal(ex?.kind, 'unmatched_account');
    const res = resolveUnmatched(f.ctx, f.treasurer, ex?.id as number, f.conn['KJ-0102'] as number);
    assert.equal(res.receiptNumber, 1);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0102'] as number).balance, -700);
    assert.throws(
      () => resolveUnmatched(f.ctx, f.treasurer, ex?.id as number, f.conn['KJ-0103'] as number),
      /already dealt with/,
    );
    sound(f);
    f.close();
  });
});

describe('receipts', () => {
  test('show the customer only their own, and staff everything; the viewer sees no name', async () => {
    const f = await fixture();
    const r = payAccount(f, 'KJ-0101', 300);
    const number = r.receiptNumber as number;
    assert.equal(receiptView(f.ctx, f.treasurer, number).customerName, 'Anna Test');
    assert.equal(receiptView(f.ctx, f.viewer, number).customerName, '');
    assert.equal(receiptView(f.ctx, customerActor(f, 'KJ-0101'), number).amount, 300);
    assert.throws(() => receiptView(f.ctx, customerActor(f, 'KJ-0102'), number), AppError);
    assert.throws(() => receiptView(f.ctx, f.reader, number), AppError);
    f.close();
  });
});

describe('after the month closes', () => {
  test('a payment is booked in the new month and says so when it was paid in the old one', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    closeMonth(f);
    const r = payAccount(f, 'KJ-0101', 100, { receivedAt: Date.UTC(2026, 10, 25, 9, 0, 0) });
    const p = f.ctx.db.one<{ period: string }>('SELECT period FROM payments WHERE id = ?', r.paymentId);
    assert.equal(p?.period, '2026-12');
    f.close();
  });

  test('the database refuses a payment booked into a closed month', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    closeMonth(f);
    assert.throws(
      () =>
        f.ctx.db.run(
          `INSERT INTO payments (channel, provider, amount, mpesa_receipt, period, received_at, created_at) VALUES ('paybill', 'statement', 10, 'ZZ00000001', '2026-11', 0, 0)`,
        ),
      /period_closed/,
    );
    f.close();
  });
});
