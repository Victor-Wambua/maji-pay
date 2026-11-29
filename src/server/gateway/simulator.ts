import { hmacHex } from '../crypto.ts';
import type { Clock } from '../../shared/time.ts';
import {
  GatewayError,
  type CreatePaymentInput,
  type GatewayClient,
  type GatewayConfig,
  type GatewayPayment,
  type GatewayStatus,
} from './types.ts';

/**
 * A stand-in for the gateway that runs inside the page: same interface, same payment states, no network, no cap.
 * It is deterministic: the outcome depends only on the scenario and the time elapsed on the injected clock.
 * Receipts it makes start with SIM and are not real M-Pesa receipts. Its own idempotency rule matches the real
 * gateway's: the same key with the same body returns the same payment; a different body is a conflict.
 */
export const SCENARIOS = [
  'success',
  'insufficient_funds',
  'wrong_pin',
  'cancelled_by_user',
  'timeout_no_callback',
  'callback_then_query_disagree',
] as const;

interface Stored {
  payment: GatewayPayment;
  scenario: string;
  at: number;
  body: string;
  receipt: string;
}

const ANSWER_AFTER_MS = 3_000;
const TIMEOUT_AFTER_MS = 90_000;

export function createSimulator(clock: Clock, seed = 'maji-simulator'): GatewayClient & { size(): number } {
  const byId = new Map<string, Stored>();
  const byKey = new Map<string, Stored>();
  let counter = 0;

  const view = (s: Stored): GatewayPayment => {
    const age = clock.now() - s.at;
    let status: GatewayStatus = 'pending';
    let desc: string | undefined;
    if (s.scenario === 'timeout_no_callback') {
      if (age >= TIMEOUT_AFTER_MS) [status, desc] = ['timed_out', 'No answer from the phone.'];
    } else if (age >= ANSWER_AFTER_MS) {
      const done: Record<string, [GatewayStatus, string]> = {
        success: ['succeeded', 'The service request is processed successfully.'],
        insufficient_funds: ['failed', 'The balance is insufficient for the transaction.'],
        wrong_pin: ['failed', 'The wrong PIN was entered.'],
        cancelled_by_user: ['cancelled', 'Request cancelled by the user.'],
        callback_then_query_disagree: ['needs_review', 'The callback and the status query disagree.'],
      };
      [status, desc] = done[s.scenario] ?? done.success!;
    }
    const base = { ...s.payment, status, updated_at: new Date(clock.now()).toISOString() };
    return {
      ...base,
      ...(desc ? { result_desc: desc } : {}),
      ...(status === 'succeeded' ? { mpesa_receipt: s.receipt } : {}),
      flags: status === 'needs_review' ? ['callback_query_mismatch'] : [],
    };
  };

  return {
    size: () => byId.size,
    async config(): Promise<GatewayConfig> {
      return {
        mode: 'simulator',
        moves_real_money: false,
        limits: { publishable_key_max_amount: 10_000_000 },
        scenarios: [...SCENARIOS],
      };
    },
    async createPayment(input: CreatePaymentInput, key: string) {
      const body = JSON.stringify([input.amount, input.phone, input.reference, input.scenario ?? 'success']);
      const prior = byKey.get(key);
      if (prior) {
        if (prior.body !== body)
          throw new GatewayError(
            'idempotency_conflict',
            'That Idempotency-Key was used with a different request.',
          );
        return { payment: view(prior), replayed: true };
      }
      const scenario = input.scenario ?? 'success';
      if (!(SCENARIOS as readonly string[]).includes(scenario))
        throw new GatewayError('validation', 'Unknown scenario.');
      counter += 1;
      const id = `sim_${hmacHex(seed, `${counter}:${input.reference}`).slice(0, 20)}`;
      const created = new Date(clock.now()).toISOString();
      const stored: Stored = {
        scenario,
        at: clock.now(),
        body,
        receipt: `SIM${hmacHex(seed, id).slice(0, 7).toUpperCase()}`,
        payment: {
          id,
          reference: input.reference,
          amount: input.amount,
          currency: 'KES',
          phone_masked: `${input.phone.slice(0, 4)}****${input.phone.slice(-3)}`,
          status: 'pending',
          created_at: created,
          updated_at: created,
          expires_at: new Date(clock.now() + TIMEOUT_AFTER_MS).toISOString(),
          flags: [],
        },
      };
      byId.set(id, stored);
      byKey.set(key, stored);
      return { payment: view(stored), replayed: false };
    },
    async getPayment(id: string) {
      const s = byId.get(id);
      if (!s) throw new GatewayError('not_found', 'No such payment.');
      return view(s);
    },
  };
}
