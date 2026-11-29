/**
 * The schema. Money and meter rules live here as constraints and triggers so that a bug in the application layer
 * cannot break them: append-only tables, a reading that cannot go backwards, one reading per meter per month, a journal
 * entry that cannot exceed its total, gapless receipt numbers, a closed month that cannot change, and a second person
 * for every credit.
 *
 * Amounts are whole shillings (INTEGER). Volumes are whole cubic metres. Times are UTC epoch milliseconds. Dates are
 * `YYYY-MM-DD` in Nairobi and a billing period is `YYYY-MM`.
 */
export const SCHEMA_VERSION = 1;

/** Tables nobody may UPDATE or DELETE. A correction is a new row that points at what it corrects. */
const APPEND_ONLY = [
  'readings',
  'production_readings',
  'reading_reviews',
  'round_submissions',
  'meter_replacements',
  'tariffs',
  'tariff_bands',
  'bill_runs',
  'bills',
  'bill_lines',
  'payments',
  'allocations',
  'receipts',
  'sandbox_receipts',
  'journal_entries',
  'journal_lines',
  'audit_log',
  'disconnections',
  'reconnections',
  'imports',
  'import_rows',
  'meters',
];

const appendOnlyTriggers = APPEND_ONLY.map(
  (t) => `
CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only: record a correction as a new row'); END;
CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only: record a correction as a new row'); END;`,
).join('\n');

/** True for a reading row that nothing has superseded. Used inside several triggers and queries. */
const EFFECTIVE = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM readings s WHERE s.supersedes_id = ${alias}.id)`;

export const SCHEMA = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE scheme (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'KES' CHECK (currency = 'KES')
) STRICT;

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('reader', 'treasurer', 'manager', 'viewer')),
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  lock_level INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
) STRICT;

CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  phone_hash TEXT NOT NULL,
  phone_masked TEXT NOT NULL,
  erased INTEGER NOT NULL DEFAULT 0 CHECK (erased IN (0, 1)),
  left_on TEXT
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('staff', 'customer')),
  user_id INTEGER REFERENCES users(id),
  connection_id INTEGER REFERENCES connections(id),
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK ((kind = 'staff' AND user_id IS NOT NULL) OR (kind = 'customer' AND connection_id IS NOT NULL))
) STRICT;

CREATE TABLE rate_events (key TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
CREATE INDEX rate_events_key ON rate_events(key, at);

CREATE TABLE periods (
  id INTEGER PRIMARY KEY,
  period TEXT NOT NULL UNIQUE CHECK (period GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'),
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  closed_by INTEGER REFERENCES users(id),
  summary TEXT
) STRICT;
CREATE UNIQUE INDEX one_open_period ON periods(status) WHERE status = 'open';

CREATE TABLE zones (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE) STRICT;

CREATE TABLE routes (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  zone_id INTEGER NOT NULL REFERENCES zones(id)
) STRICT;

CREATE TABLE connections (
  id INTEGER PRIMARY KEY,
  account_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  route_id INTEGER NOT NULL REFERENCES routes(id),
  route_seq INTEGER NOT NULL CHECK (route_seq > 0),
  landmark TEXT NOT NULL CHECK (length(landmark) BETWEEN 1 AND 80),
  connected_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed'))
) STRICT;
CREATE UNIQUE INDEX connections_route_seq ON connections(route_id, route_seq);

CREATE TABLE meters (
  id INTEGER PRIMARY KEY,
  connection_id INTEGER NOT NULL REFERENCES connections(id),
  meter_no TEXT NOT NULL UNIQUE CHECK (length(meter_no) BETWEEN 3 AND 20),
  installed_on TEXT NOT NULL
) STRICT;

CREATE TABLE meter_replacements (
  id INTEGER PRIMARY KEY,
  connection_id INTEGER NOT NULL REFERENCES connections(id),
  old_meter_id INTEGER NOT NULL UNIQUE REFERENCES meters(id),
  new_meter_id INTEGER NOT NULL UNIQUE REFERENCES meters(id),
  period TEXT NOT NULL,
  final_reading INTEGER NOT NULL CHECK (final_reading >= 0),
  opening_reading INTEGER NOT NULL CHECK (opening_reading >= 0),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 200),
  recorded_by INTEGER NOT NULL REFERENCES users(id),
  recorded_at INTEGER NOT NULL
) STRICT;

CREATE TABLE readings (
  id INTEGER PRIMARY KEY,
  meter_id INTEGER NOT NULL REFERENCES meters(id),
  period TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('actual', 'estimate', 'opening', 'final')),
  value INTEGER CHECK (value IS NULL OR (value >= 0 AND value <= 9999999)),
  use_m3 INTEGER CHECK (use_m3 IS NULL OR (use_m3 >= 0 AND use_m3 <= 10000)),
  periods_covered INTEGER NOT NULL DEFAULT 1 CHECK (periods_covered BETWEEN 1 AND 24),
  flags TEXT NOT NULL DEFAULT '[]',
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 3 AND 200),
  supersedes_id INTEGER REFERENCES readings(id),
  entered_by INTEGER NOT NULL REFERENCES users(id),
  entered_at INTEGER NOT NULL,
  CHECK ((kind = 'estimate' AND value IS NULL) OR (kind <> 'estimate' AND value IS NOT NULL)),
  CHECK ((kind = 'opening') = (use_m3 IS NULL)),
  CHECK (kind <> 'estimate' OR reason IS NOT NULL),
  CHECK (supersedes_id IS NULL OR reason IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX readings_superseded_once ON readings(supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX readings_meter ON readings(meter_id, period);

CREATE TABLE reading_reviews (
  id INTEGER PRIMARY KEY,
  reading_id INTEGER NOT NULL UNIQUE REFERENCES readings(id),
  note TEXT NOT NULL CHECK (length(note) BETWEEN 3 AND 200),
  reviewed_by INTEGER NOT NULL REFERENCES users(id),
  reviewed_at INTEGER NOT NULL
) STRICT;

CREATE TABLE round_submissions (
  id INTEGER PRIMARY KEY,
  route_id INTEGER NOT NULL REFERENCES routes(id),
  period TEXT NOT NULL,
  submitted_by INTEGER NOT NULL REFERENCES users(id),
  submitted_at INTEGER NOT NULL,
  UNIQUE (route_id, period)
) STRICT;

CREATE TABLE production_readings (
  id INTEGER PRIMARY KEY,
  period TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('opening', 'actual')),
  value INTEGER NOT NULL CHECK (value >= 0 AND value <= 99999999),
  produced_m3 INTEGER CHECK (produced_m3 IS NULL OR produced_m3 >= 0),
  supersedes_id INTEGER REFERENCES production_readings(id),
  reason TEXT,
  entered_by INTEGER NOT NULL REFERENCES users(id),
  entered_at INTEGER NOT NULL,
  CHECK ((kind = 'opening') = (produced_m3 IS NULL)),
  CHECK (supersedes_id IS NULL OR reason IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX production_superseded_once ON production_readings(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TABLE tariffs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  effective_period TEXT NOT NULL UNIQUE,
  standing INTEGER NOT NULL CHECK (standing >= 0 AND standing <= 50000),
  reconnection_fee INTEGER NOT NULL CHECK (reconnection_fee >= 0 AND reconnection_fee <= 50000),
  due_days INTEGER NOT NULL CHECK (due_days BETWEEN 1 AND 90),
  grace_days INTEGER NOT NULL CHECK (grace_days BETWEEN 0 AND 90),
  disconnect_threshold INTEGER NOT NULL CHECK (disconnect_threshold >= 0 AND disconnect_threshold <= 100000),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE tariff_bands (
  id INTEGER PRIMARY KEY,
  tariff_id INTEGER NOT NULL REFERENCES tariffs(id),
  seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 6),
  up_to INTEGER CHECK (up_to IS NULL OR (up_to > 0 AND up_to <= 10000)),
  rate INTEGER NOT NULL CHECK (rate >= 0 AND rate <= 900),
  UNIQUE (tariff_id, seq)
) STRICT;

CREATE TABLE bill_runs (
  id INTEGER PRIMARY KEY,
  period TEXT NOT NULL UNIQUE,
  tariff_id INTEGER NOT NULL REFERENCES tariffs(id),
  bill_date TEXT NOT NULL,
  bills_count INTEGER NOT NULL,
  total_billed INTEGER NOT NULL,
  billed_m3 INTEGER NOT NULL,
  estimated_m3 INTEGER NOT NULL,
  run_by INTEGER NOT NULL REFERENCES users(id),
  run_at INTEGER NOT NULL
) STRICT;

CREATE TABLE bills (
  id INTEGER PRIMARY KEY,
  connection_id INTEGER NOT NULL REFERENCES connections(id),
  period TEXT NOT NULL,
  bill_run_id INTEGER NOT NULL REFERENCES bill_runs(id),
  tariff_id INTEGER NOT NULL REFERENCES tariffs(id),
  bill_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  use_m3 INTEGER NOT NULL CHECK (use_m3 >= 0 AND use_m3 <= 10000),
  movement_m3 INTEGER NOT NULL CHECK (movement_m3 >= 0),
  estimated INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0, 1)),
  trueup_estimated_after INTEGER NOT NULL DEFAULT 0 CHECK (trueup_estimated_after >= 0),
  trueup_credit_after INTEGER NOT NULL DEFAULT 0 CHECK (trueup_credit_after >= 0),
  total INTEGER NOT NULL CHECK (total >= 0 AND total <= 10000000),
  previous_balance INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (connection_id, period)
) STRICT;

CREATE TABLE bill_lines (
  id INTEGER PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id),
  kind TEXT NOT NULL CHECK (kind IN ('standing', 'band')),
  seq INTEGER NOT NULL,
  from_m3 INTEGER,
  to_m3 INTEGER,
  m3 INTEGER NOT NULL CHECK (m3 >= 0),
  rate INTEGER NOT NULL CHECK (rate >= 0),
  amount INTEGER NOT NULL CHECK (amount >= 0)
) STRICT;
CREATE INDEX bill_lines_bill ON bill_lines(bill_id);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('prompt', 'paybill')),
  provider TEXT NOT NULL CHECK (provider IN ('gateway_mock', 'simulator', 'statement')),
  amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= 10000000),
  currency TEXT NOT NULL DEFAULT 'KES' CHECK (currency = 'KES'),
  external_id TEXT,
  mpesa_receipt TEXT NOT NULL,
  payer_masked TEXT,
  account_ref TEXT,
  connection_id INTEGER REFERENCES connections(id),
  request_id INTEGER,
  import_id INTEGER,
  period TEXT NOT NULL,
  note TEXT,
  received_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX payments_receipt_unique ON payments(mpesa_receipt);
CREATE UNIQUE INDEX payments_external_unique ON payments(external_id) WHERE external_id IS NOT NULL;
CREATE INDEX payments_period ON payments(period);

CREATE TABLE allocations (
  id INTEGER PRIMARY KEY,
  payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id),
  connection_id INTEGER NOT NULL REFERENCES connections(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX allocations_connection ON allocations(connection_id);

CREATE TABLE receipts (
  id INTEGER PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id),
  issued_at INTEGER NOT NULL,
  snapshot TEXT NOT NULL
) STRICT;

CREATE TABLE sandbox_receipts (
  id INTEGER PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  request_id INTEGER NOT NULL UNIQUE,
  mpesa_receipt TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount = 1),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE adjustments (
  id INTEGER PRIMARY KEY,
  connection_id INTEGER NOT NULL REFERENCES connections(id),
  bill_id INTEGER REFERENCES bills(id),
  direction TEXT NOT NULL CHECK (direction IN ('credit', 'charge')),
  kind TEXT NOT NULL CHECK (kind IN ('waiver', 'dispute', 'correction', 'reconnection_fee')),
  amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= 10000000),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 200),
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected')),
  requested_by INTEGER REFERENCES users(id),
  requested_at INTEGER NOT NULL,
  decided_by INTEGER REFERENCES users(id),
  decided_at INTEGER,
  decision_note TEXT,
  period TEXT,
  CHECK (kind <> 'reconnection_fee' OR direction = 'charge'),
  CHECK (kind = 'reconnection_fee' OR requested_by IS NOT NULL),
  CHECK (kind = 'reconnection_fee' OR decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((status = 'requested' AND decided_by IS NULL AND period IS NULL)
      OR (status = 'approved' AND decided_by IS NOT NULL AND period IS NOT NULL)
      OR (status = 'rejected' AND decided_by IS NOT NULL AND period IS NULL))
) STRICT;
CREATE INDEX adjustments_connection ON adjustments(connection_id);

CREATE TABLE disputes (
  id INTEGER PRIMARY KEY,
  connection_id INTEGER NOT NULL REFERENCES connections(id),
  bill_id INTEGER NOT NULL REFERENCES bills(id),
  note TEXT NOT NULL CHECK (length(note) BETWEEN 5 AND 300),
  opened_by TEXT NOT NULL CHECK (opened_by IN ('customer', 'staff')),
  opened_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution TEXT,
  resolved_by INTEGER REFERENCES users(id),
  resolved_at INTEGER,
  adjustment_id INTEGER REFERENCES adjustments(id),
  CHECK ((status = 'open' AND resolved_by IS NULL) OR (status = 'resolved' AND resolved_by IS NOT NULL AND resolution IS NOT NULL))
) STRICT;

CREATE TABLE disconnections (
  id INTEGER PRIMARY KEY,
  connection_id INTEGER NOT NULL REFERENCES connections(id),
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'deferred')),
  defer_until TEXT,
  overdue_amount INTEGER NOT NULL CHECK (overdue_amount >= 0),
  fee_adjustment_id INTEGER REFERENCES adjustments(id),
  note TEXT NOT NULL CHECK (length(note) BETWEEN 3 AND 200),
  decided_by INTEGER NOT NULL REFERENCES users(id),
  decided_at INTEGER NOT NULL,
  CHECK ((decision = 'deferred') = (defer_until IS NOT NULL))
) STRICT;

CREATE TABLE reconnections (
  id INTEGER PRIMARY KEY,
  disconnection_id INTEGER NOT NULL UNIQUE REFERENCES disconnections(id),
  note TEXT NOT NULL CHECK (length(note) BETWEEN 3 AND 200),
  decided_by INTEGER NOT NULL REFERENCES users(id),
  decided_at INTEGER NOT NULL
) STRICT;

CREATE TABLE faults (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('leak', 'burst', 'no_water', 'meter_fault', 'illegal_connection', 'other')),
  zone_id INTEGER REFERENCES zones(id),
  connection_id INTEGER REFERENCES connections(id),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 3 AND 300),
  reported_by TEXT NOT NULL CHECK (reported_by IN ('customer', 'staff')),
  reported_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolved_by INTEGER REFERENCES users(id),
  resolved_at INTEGER,
  resolution TEXT
) STRICT;

CREATE TABLE accounts (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'income', 'expense')),
  normal TEXT NOT NULL CHECK (normal IN ('debit', 'credit'))
) STRICT;

CREATE TABLE journal_entries (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  memo TEXT NOT NULL,
  total INTEGER NOT NULL CHECK (total > 0),
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL
) STRICT;

CREATE TABLE journal_lines (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  account TEXT NOT NULL REFERENCES accounts(code),
  debit INTEGER NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit INTEGER NOT NULL DEFAULT 0 CHECK (credit >= 0),
  currency TEXT NOT NULL DEFAULT 'KES' CHECK (currency = 'KES'),
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
) STRICT;
CREATE INDEX journal_lines_entry ON journal_lines(entry_id);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('staff', 'customer', 'system')),
  actor_id INTEGER,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  detail TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
) STRICT;

CREATE TABLE imports (
  id INTEGER PRIMARY KEY,
  filename TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  uploaded_at INTEGER NOT NULL,
  rows_total INTEGER NOT NULL,
  rows_applied INTEGER NOT NULL,
  rows_duplicate INTEGER NOT NULL,
  rows_exception INTEGER NOT NULL,
  rows_skipped INTEGER NOT NULL,
  rows_invalid INTEGER NOT NULL
) STRICT;

CREATE TABLE import_rows (
  id INTEGER PRIMARY KEY,
  import_id INTEGER NOT NULL REFERENCES imports(id),
  line_no INTEGER NOT NULL,
  receipt TEXT,
  amount INTEGER,
  account_raw TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'duplicate', 'exception', 'skipped', 'invalid')),
  payment_id INTEGER REFERENCES payments(id),
  note TEXT
) STRICT;

CREATE TABLE exceptions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('unmatched_account', 'invalid_row', 'gateway_review', 'gateway_mismatch', 'late_success')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'parked', 'dismissed')),
  payment_id INTEGER REFERENCES payments(id),
  request_id INTEGER,
  import_id INTEGER REFERENCES imports(id),
  receipt TEXT,
  amount INTEGER,
  account_raw TEXT,
  detail TEXT NOT NULL,
  suggestions TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  decided_by INTEGER REFERENCES users(id),
  decided_at INTEGER,
  note TEXT,
  connection_id INTEGER REFERENCES connections(id)
) STRICT;
CREATE INDEX exceptions_status ON exceptions(status);

CREATE TABLE payment_requests (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  connection_id INTEGER NOT NULL REFERENCES connections(id),
  provider TEXT NOT NULL CHECK (provider IN ('gateway_mock', 'gateway_sandbox', 'simulator')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  charge INTEGER NOT NULL CHECK (charge > 0),
  is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0, 1)),
  phone_masked TEXT NOT NULL,
  create_key TEXT NOT NULL UNIQUE,
  gateway_key TEXT NOT NULL UNIQUE,
  gateway_payment_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('created', 'sending', 'awaiting', 'recorded', 'failed', 'cancelled', 'timed_out', 'needs_review', 'mismatch', 'test_succeeded')),
  result_text TEXT,
  mpesa_receipt TEXT,
  payment_id INTEGER REFERENCES payments(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_polled_at INTEGER NOT NULL DEFAULT 0,
  retry_after_until INTEGER NOT NULL DEFAULT 0
) STRICT;

-- ---- views: the derived figures every report and trigger uses -------------------------------------------------

CREATE VIEW connection_balances AS
SELECT c.id AS connection_id,
  COALESCE((SELECT SUM(b.total) FROM bills b WHERE b.connection_id = c.id), 0) AS billed,
  COALESCE((SELECT SUM(a.amount) FROM adjustments a WHERE a.connection_id = c.id AND a.status = 'approved' AND a.direction = 'charge'), 0) AS charges,
  COALESCE((SELECT SUM(a.amount) FROM adjustments a WHERE a.connection_id = c.id AND a.status = 'approved' AND a.direction = 'credit'), 0) AS credits,
  COALESCE((SELECT SUM(l.amount) FROM allocations l WHERE l.connection_id = c.id), 0) AS paid
FROM connections c;

CREATE VIEW account_balances AS
SELECT a.code, a.name, a.type, a.normal,
  COALESCE(SUM(j.debit), 0) AS debit, COALESCE(SUM(j.credit), 0) AS credit
FROM accounts a LEFT JOIN journal_lines j ON j.account = a.code
GROUP BY a.code;

-- ---- triggers: the rules the application layer cannot be trusted to keep alone ------------------------------

CREATE TRIGGER journal_line_within_total BEFORE INSERT ON journal_lines
WHEN (SELECT COALESCE(SUM(debit), 0) FROM journal_lines WHERE entry_id = NEW.entry_id) + NEW.debit
       > (SELECT total FROM journal_entries WHERE id = NEW.entry_id)
  OR (SELECT COALESCE(SUM(credit), 0) FROM journal_lines WHERE entry_id = NEW.entry_id) + NEW.credit
       > (SELECT total FROM journal_entries WHERE id = NEW.entry_id)
BEGIN SELECT RAISE(ABORT, 'a journal entry cannot take more than its total on either side'); END;

CREATE TRIGGER receipts_gapless BEFORE INSERT ON receipts
WHEN NEW.number <> (SELECT COALESCE(MAX(number), 0) + 1 FROM receipts)
BEGIN SELECT RAISE(ABORT, 'receipt numbers must follow on without a gap'); END;

CREATE TRIGGER receipts_need_allocation BEFORE INSERT ON receipts
WHEN NOT EXISTS (SELECT 1 FROM allocations WHERE payment_id = NEW.payment_id)
BEGIN SELECT RAISE(ABORT, 'invariant: a receipt needs a payment that has been allocated to an account'); END;

CREATE TRIGGER sandbox_receipts_gapless BEFORE INSERT ON sandbox_receipts
WHEN NEW.number <> (SELECT COALESCE(MAX(number), 0) + 1 FROM sandbox_receipts)
BEGIN SELECT RAISE(ABORT, 'test receipt numbers must follow on without a gap'); END;

CREATE TRIGGER allocations_equal_payment BEFORE INSERT ON allocations
WHEN NEW.amount <> (SELECT amount FROM payments WHERE id = NEW.payment_id)
BEGIN SELECT RAISE(ABORT, 'invariant: an allocation must equal its payment'); END;

CREATE TRIGGER payments_period_open BEFORE INSERT ON payments
WHEN COALESCE((SELECT status FROM periods WHERE period = NEW.period), 'closed') <> 'open'
BEGIN SELECT RAISE(ABORT, 'period_closed: money is booked in the open month'); END;

CREATE TRIGGER readings_period_open BEFORE INSERT ON readings
WHEN COALESCE((SELECT status FROM periods WHERE period = NEW.period), 'closed') <> 'open'
BEGIN SELECT RAISE(ABORT, 'period_closed: this month is closed'); END;

CREATE TRIGGER readings_not_billed BEFORE INSERT ON readings
WHEN NEW.kind <> 'opening' AND EXISTS (SELECT 1 FROM bill_runs WHERE period = NEW.period)
BEGIN SELECT RAISE(ABORT, 'billed: readings are frozen once the bills for the month are made'); END;

CREATE TRIGGER readings_one_per_month BEFORE INSERT ON readings
WHEN NEW.supersedes_id IS NULL
  AND ((NEW.kind IN ('actual', 'estimate', 'final')
        AND EXISTS (SELECT 1 FROM readings r WHERE r.meter_id = NEW.meter_id AND r.period = NEW.period
                     AND r.kind IN ('actual', 'estimate', 'final') AND ${EFFECTIVE('r')}))
    OR (NEW.kind = 'opening' AND EXISTS (SELECT 1 FROM readings r WHERE r.meter_id = NEW.meter_id AND r.kind = 'opening')))
BEGIN SELECT RAISE(ABORT, 'duplicate_reading: this meter already has a reading for the month'); END;

CREATE TRIGGER readings_supersede_same_slot BEFORE INSERT ON readings
WHEN NEW.supersedes_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM readings r WHERE r.id = NEW.supersedes_id AND r.meter_id = NEW.meter_id
                   AND r.period = NEW.period
                   AND (r.kind = NEW.kind OR (r.kind IN ('actual', 'estimate') AND NEW.kind IN ('actual', 'estimate'))))
BEGIN SELECT RAISE(ABORT, 'a correction must replace a reading of the same meter and month'); END;

CREATE TRIGGER readings_not_backwards BEFORE INSERT ON readings
WHEN NEW.value IS NOT NULL AND NEW.kind IN ('actual', 'final')
  AND NEW.value < COALESCE((SELECT MAX(r.value) FROM readings r
                             WHERE r.meter_id = NEW.meter_id AND r.value IS NOT NULL AND ${EFFECTIVE('r')}
                               AND (r.period < NEW.period OR r.kind = 'opening')), 0)
BEGIN SELECT RAISE(ABORT, 'backwards: a reading cannot be lower than the previous one; record a meter replacement'); END;

CREATE TRIGGER production_period_open BEFORE INSERT ON production_readings
WHEN COALESCE((SELECT status FROM periods WHERE period = NEW.period), 'closed') <> 'open'
BEGIN SELECT RAISE(ABORT, 'period_closed: this month is closed'); END;

CREATE TRIGGER production_one_per_month BEFORE INSERT ON production_readings
WHEN NEW.supersedes_id IS NULL AND NEW.kind = 'actual'
  AND EXISTS (SELECT 1 FROM production_readings r WHERE r.period = NEW.period AND r.kind = 'actual'
               AND NOT EXISTS (SELECT 1 FROM production_readings s WHERE s.supersedes_id = r.id))
BEGIN SELECT RAISE(ABORT, 'duplicate_reading: the source meter already has a reading for the month'); END;

CREATE TRIGGER production_not_backwards BEFORE INSERT ON production_readings
WHEN NEW.value < COALESCE((SELECT MAX(r.value) FROM production_readings r
                            WHERE r.period < NEW.period
                              AND NOT EXISTS (SELECT 1 FROM production_readings s WHERE s.supersedes_id = r.id)), 0)
BEGIN SELECT RAISE(ABORT, 'backwards: the source meter cannot read lower than before'); END;

CREATE TRIGGER round_submission_period_open BEFORE INSERT ON round_submissions
WHEN COALESCE((SELECT status FROM periods WHERE period = NEW.period), 'closed') <> 'open'
BEGIN SELECT RAISE(ABORT, 'period_closed: this month is closed'); END;

CREATE TRIGGER bills_period_open BEFORE INSERT ON bills
WHEN COALESCE((SELECT status FROM periods WHERE period = NEW.period), 'closed') <> 'open'
BEGIN SELECT RAISE(ABORT, 'period_closed: this month is closed'); END;

CREATE TRIGGER bill_runs_period_open BEFORE INSERT ON bill_runs
WHEN COALESCE((SELECT status FROM periods WHERE period = NEW.period), 'closed') <> 'open'
BEGIN SELECT RAISE(ABORT, 'period_closed: this month is closed'); END;

CREATE TRIGGER bill_lines_within_total BEFORE INSERT ON bill_lines
WHEN (SELECT COALESCE(SUM(amount), 0) FROM bill_lines WHERE bill_id = NEW.bill_id) + NEW.amount
       > (SELECT total FROM bills WHERE id = NEW.bill_id)
BEGIN SELECT RAISE(ABORT, 'invariant: bill lines cannot add up to more than the bill total'); END;

CREATE TRIGGER tariffs_after_billing BEFORE INSERT ON tariffs
WHEN EXISTS (SELECT 1 FROM bill_runs WHERE period >= NEW.effective_period)
  OR COALESCE((SELECT status FROM periods WHERE period = NEW.effective_period), 'open') = 'closed'
BEGIN SELECT RAISE(ABORT, 'a tariff must start in a month that has not been billed'); END;

CREATE TRIGGER adjustments_period_open BEFORE UPDATE OF status ON adjustments
WHEN NEW.status = 'approved' AND COALESCE((SELECT status FROM periods WHERE period = NEW.period), 'closed') <> 'open'
BEGIN SELECT RAISE(ABORT, 'period_closed: this month is closed'); END;

CREATE TRIGGER adjustments_insert_period_open BEFORE INSERT ON adjustments
WHEN NEW.status = 'approved' AND COALESCE((SELECT status FROM periods WHERE period = NEW.period), 'closed') <> 'open'
BEGIN SELECT RAISE(ABORT, 'period_closed: this month is closed'); END;

CREATE TRIGGER adjustments_decide_once BEFORE UPDATE ON adjustments
WHEN OLD.status <> 'requested'
  OR NEW.connection_id <> OLD.connection_id OR COALESCE(NEW.bill_id, 0) <> COALESCE(OLD.bill_id, 0)
  OR NEW.amount <> OLD.amount OR NEW.direction <> OLD.direction OR NEW.kind <> OLD.kind
  OR NEW.reason <> OLD.reason OR NEW.requested_by IS NOT OLD.requested_by OR NEW.requested_at <> OLD.requested_at
BEGIN SELECT RAISE(ABORT, 'an adjustment can be decided once and its request cannot be changed'); END;
CREATE TRIGGER adjustments_no_delete BEFORE DELETE ON adjustments BEGIN SELECT RAISE(ABORT, 'adjustments cannot be deleted'); END;

CREATE TRIGGER disputes_resolve_once BEFORE UPDATE ON disputes
WHEN OLD.status <> 'open' OR NEW.connection_id <> OLD.connection_id OR NEW.bill_id <> OLD.bill_id OR NEW.note <> OLD.note
BEGIN SELECT RAISE(ABORT, 'a dispute is resolved once and its note cannot be changed'); END;
CREATE TRIGGER disputes_no_delete BEFORE DELETE ON disputes BEGIN SELECT RAISE(ABORT, 'disputes cannot be deleted'); END;

CREATE TRIGGER faults_resolve_once BEFORE UPDATE ON faults
WHEN OLD.status <> 'open' OR NEW.description <> OLD.description OR NEW.kind <> OLD.kind
BEGIN SELECT RAISE(ABORT, 'a fault is resolved once and its report cannot be changed'); END;
CREATE TRIGGER faults_no_delete BEFORE DELETE ON faults BEGIN SELECT RAISE(ABORT, 'faults cannot be deleted'); END;

CREATE TRIGGER periods_close_once BEFORE UPDATE ON periods
WHEN OLD.status = 'closed' OR NEW.period <> OLD.period OR NEW.status <> 'closed'
BEGIN SELECT RAISE(ABORT, 'period_closed: a closed month cannot be changed or reopened'); END;
CREATE TRIGGER periods_no_delete BEFORE DELETE ON periods BEGIN SELECT RAISE(ABORT, 'periods cannot be deleted'); END;
${appendOnlyTriggers}

INSERT INTO accounts (code, name, type, normal) VALUES
  ('1000', 'M-Pesa clearing', 'asset', 'debit'),
  ('1100', 'Water receivable (net of customer credits)', 'asset', 'debit'),
  ('2100', 'Unidentified receipts', 'liability', 'credit'),
  ('4000', 'Water sales', 'income', 'credit'),
  ('4100', 'Reconnection fees', 'income', 'credit'),
  ('5000', 'Adjustments and waivers', 'expense', 'debit');
`;
