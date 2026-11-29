/** The gateway's public payment states. `payment.status` is the only truth about a payment. */
export type GatewayStatus = 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out' | 'needs_review';

export interface GatewayPayment {
  id: string;
  reference: string;
  amount: number;
  currency: string;
  phone_masked: string;
  status: GatewayStatus;
  result_desc?: string;
  mpesa_receipt?: string;
  created_at: string;
  updated_at: string;
  expires_at: string;
  flags: string[];
}

export interface CreatePaymentInput {
  amount: number;
  phone: string;
  reference: string;
  description?: string;
  /** Mock mode only: the sandbox gateway rejects a scenario. */
  scenario?: string;
}

export interface GatewayConfig {
  mode: string;
  moves_real_money: boolean | null;
  limits: { publishable_key_max_amount: number };
  scenarios: string[];
}

export type GatewayErrorKind =
  | 'unreachable'
  | 'rate_limited'
  | 'over_cap'
  | 'phone_not_approved'
  | 'validation'
  | 'idempotency_conflict'
  | 'reference_pending'
  | 'unauthorized'
  | 'not_found'
  | 'server';

export class GatewayError extends Error {
  readonly kind: GatewayErrorKind;
  readonly retryAfterSec: number | null;
  constructor(kind: GatewayErrorKind, message: string, retryAfterSec: number | null = null) {
    super(message);
    this.name = 'GatewayError';
    this.kind = kind;
    this.retryAfterSec = retryAfterSec;
  }
}

/** Which gateway a request goes to. `simulator` is the in-page stand-in; it never touches the network. */
export type GatewayMode = 'gateway_mock' | 'gateway_sandbox' | 'simulator';

export interface GatewayClient {
  config(): Promise<GatewayConfig>;
  /** The Idempotency-Key is required; the same key and body return the same payment and send nothing new. */
  createPayment(
    input: CreatePaymentInput,
    idempotencyKey: string,
  ): Promise<{ payment: GatewayPayment; replayed: boolean }>;
  getPayment(id: string): Promise<GatewayPayment>;
}
