import {
  assessReading,
  averageUse,
  estimateUse,
  FLAG_TEXT,
  type Assessment,
  type ReadingFlag,
} from '../../domain/usage.ts';
import { AppError } from '../../shared/errors.ts';
import { roundHalfUp } from '../../shared/money.ts';
import { audit } from '../audit.ts';
import { FIELD, OFFICE, requireStaff, type Actor, type Ctx, type StaffActor } from '../context.ts';
import {
  cleanText,
  currentMeter,
  isDisconnected,
  meterById,
  openPeriod,
  requireConnection,
  whole,
  type MeterRow,
} from '../queries.ts';

export const ESTIMATE_REASONS = {
  no_access: 'No access to the meter',
  meter_faulty: 'Meter faulty or stuck',
  meter_missing: 'Meter missing',
  meter_buried: 'Meter buried or flooded',
  other: 'Another reason',
} as const;
export type EstimateReason = keyof typeof ESTIMATE_REASONS;

export interface ReadingRow {
  id: number;
  meter_id: number;
  period: string;
  kind: 'actual' | 'estimate' | 'opening' | 'final';
  value: number | null;
  use_m3: number | null;
  periods_covered: number;
  flags: string;
  reason: string | null;
  supersedes_id: number | null;
  entered_by: number;
  entered_at: number;
}

const EFFECTIVE = 'NOT EXISTS (SELECT 1 FROM readings s WHERE s.supersedes_id = r.id)';

/** The reading that stands for a meter in a month: the one nothing has replaced. */
export function effectiveReading(ctx: Ctx, meterId: number, period: string): ReadingRow | undefined {
  return ctx.db.one<ReadingRow>(
    `SELECT r.* FROM readings r WHERE r.meter_id = ? AND r.period = ? AND r.kind IN ('actual', 'estimate', 'final') AND ${EFFECTIVE}`,
    meterId,
    period,
  );
}

export function previousReal(
  ctx: Ctx,
  meterId: number,
  period: string,
): { value: number; period: string } | null {
  const r = ctx.db.one<{ value: number; period: string }>(
    `SELECT r.value, r.period FROM readings r
     WHERE r.meter_id = ? AND r.value IS NOT NULL AND ${EFFECTIVE} AND (r.period < ? OR r.kind = 'opening')
     ORDER BY r.value DESC, r.id DESC LIMIT 1`,
    meterId,
    period,
  );
  return r ?? null;
}

/** Monthly uses of an account from real readings before `period`, newest first (estimates are left out). */
export function recentUses(ctx: Ctx, connectionId: number, period: string): number[] {
  return ctx.db
    .all<{ use: number; covered: number }>(
      `SELECT SUM(r.use_m3) AS use, MAX(r.periods_covered) AS covered
       FROM readings r JOIN meters m ON m.id = r.meter_id
       WHERE m.connection_id = ? AND r.kind IN ('actual', 'final') AND r.period < ? AND ${EFFECTIVE}
       GROUP BY r.period ORDER BY r.period DESC LIMIT 3`,
      connectionId,
      period,
    )
    .map((r) => roundHalfUp(r.use, r.covered));
}

function estimatesSince(ctx: Ctx, meterId: number, period: string, lastRealPeriod: string): number {
  return (
    ctx.db.one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM readings r
       WHERE r.meter_id = ? AND r.kind = 'estimate' AND ${EFFECTIVE} AND r.period < ? AND r.period > ?`,
      meterId,
      period,
      lastRealPeriod,
    )?.n ?? 0
  );
}

function previousWasEstimate(ctx: Ctx, meterId: number, period: string): boolean {
  const r = ctx.db.one<{ kind: string }>(
    `SELECT r.kind FROM readings r
     WHERE r.meter_id = ? AND r.kind IN ('actual', 'estimate', 'final') AND ${EFFECTIVE} AND r.period < ?
     ORDER BY r.period DESC LIMIT 1`,
    meterId,
    period,
  );
  return r?.kind === 'estimate';
}

interface Context {
  previous: { value: number; period: string } | null;
  uses: number[];
  covered: number;
  wasEstimate: boolean;
}

function readingContext(ctx: Ctx, meter: MeterRow, period: string): Context {
  const previous = previousReal(ctx, meter.id, period);
  return {
    previous,
    uses: recentUses(ctx, meter.connection_id, period),
    covered: 1 + (previous ? estimatesSince(ctx, meter.id, period, previous.period) : 0),
    wasEstimate: previousWasEstimate(ctx, meter.id, period),
  };
}

const fmt = (n: number) => n.toLocaleString('en-KE');

function refusal(a: Extract<Assessment, { ok: false }>, field = 'value'): AppError {
  switch (a.reason) {
    case 'not_whole':
      return new AppError('validation', 'Enter the reading as a whole number, for example 1234.', {
        field: 'value',
      });
    case 'out_of_range':
      return new AppError('validation', 'That reading is not possible for a meter. Check the digits.', {
        field: 'value',
      });
    case 'lower_than_previous':
      return new AppError(
        'validation',
        `That is lower than the last reading (${fmt(a.previous ?? 0)}). Check the digits. If the meter was replaced, choose Meter replaced.`,
        { field },
      );
    case 'too_much':
      return new AppError(
        'validation',
        'That is more than 10,000 m³ since the last reading. Check the digits.',
        {
          field: 'value',
        },
      );
  }
}

export function routeSubmitted(ctx: Ctx, routeId: number, period: string): boolean {
  return (
    ctx.db.one('SELECT 1 FROM round_submissions WHERE route_id = ? AND period = ?', routeId, period) !==
    undefined
  );
}

/** What a reader may and may not do to a meter this month, in one place. */
function guardEntry(ctx: Ctx, staff: StaffActor, meter: MeterRow, period: string): void {
  if (ctx.db.one('SELECT 1 FROM bill_runs WHERE period = ?', period)) {
    throw new AppError(
      'conflict',
      'The bills for this month are already made, so readings are frozen. Record a correction as an adjustment.',
    );
  }
  const connection = requireConnection(ctx, meter.connection_id);
  if (connection.status !== 'active') throw new AppError('conflict', 'This account is closed.');
  if (isDisconnected(ctx, connection.id)) {
    throw new AppError('conflict', 'This account is disconnected, so it needs no reading this month.');
  }
  const current = currentMeter(ctx, connection.id);
  if (current.id !== meter.id && !hasFinalThisMonth(ctx, meter.id, period)) {
    throw new AppError('conflict', 'That meter has been replaced. Read the new meter.');
  }
  if (staff.role === 'reader' && routeSubmitted(ctx, connection.route_id, period)) {
    throw new AppError(
      'conflict',
      'This round was already submitted. Ask the treasurer to correct a reading.',
    );
  }
}

function hasFinalThisMonth(ctx: Ctx, meterId: number, period: string): boolean {
  return (
    ctx.db.one(
      `SELECT 1 FROM readings r WHERE r.meter_id = ? AND r.period = ? AND r.kind = 'final' AND ${EFFECTIVE}`,
      meterId,
      period,
    ) !== undefined
  );
}

export interface RecordResult {
  readingId: number;
  use: number;
  flags: ReadingFlag[];
  /** The same value was already recorded: nothing was written. */
  replay: boolean;
  /** An earlier entry for this month was replaced (it stays in the history). */
  replaced: boolean;
}

function insertReading(
  ctx: Ctx,
  staff: StaffActor,
  row: {
    meterId: number;
    period: string;
    kind: ReadingRow['kind'];
    value: number | null;
    use: number | null;
    covered: number;
    flags: ReadingFlag[];
    reason: string | null;
    supersedes: number | null;
  },
): number {
  return ctx.db.run(
    `INSERT INTO readings (meter_id, period, kind, value, use_m3, periods_covered, flags, reason, supersedes_id, entered_by, entered_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.meterId,
    row.period,
    row.kind,
    row.value,
    row.use,
    row.covered,
    JSON.stringify(row.flags),
    row.reason,
    row.supersedes,
    staff.id,
    ctx.clock.now(),
  ).lastId;
}

/**
 * Records the reading a person keyed for a meter. Refused when it is lower than the last one (the only way down is a
 * recorded meter replacement) or absurd. Keying the same value again changes nothing; keying a different value before
 * the round is submitted replaces the earlier entry, which stays in the history. After the round is submitted only
 * the office can change a reading, with a reason (`correctReading`).
 */
export function recordReading(
  ctx: Ctx,
  actor: Actor,
  input: { meterId: number; value: unknown },
): RecordResult {
  const staff = requireStaff(actor, FIELD);
  return ctx.db.tx(() => {
    const period = openPeriod(ctx);
    const meter = meterById(ctx, input.meterId);
    guardEntry(ctx, staff, meter, period);
    const rc = readingContext(ctx, meter, period);
    const a = assessReading({
      value: input.value,
      previous: rc.previous?.value ?? null,
      recentUses: rc.uses,
      periodsCovered: rc.covered,
      previousWasEstimate: rc.wasEstimate,
    });
    if (!a.ok) throw refusal(a);
    const value = input.value as number;

    const existing = effectiveReading(ctx, meter.id, period);
    if (existing && existing.kind === 'actual' && existing.value === value) {
      return { readingId: existing.id, use: a.use, flags: a.flags, replay: true, replaced: false };
    }
    if (existing && existing.kind === 'final') {
      throw new AppError('conflict', 'This meter was replaced this month. Read the new meter.');
    }
    const readingId = insertReading(ctx, staff, {
      meterId: meter.id,
      period,
      kind: 'actual',
      value,
      use: a.use,
      covered: rc.covered,
      flags: a.flags,
      reason: existing ? 'Re-entered before the round was submitted' : null,
      supersedes: existing?.id ?? null,
    });
    audit(ctx, actor, existing ? 'reading.replaced' : 'reading.recorded', 'reading', readingId, {
      meterId: meter.id,
      period,
      value,
      use: a.use,
      flags: a.flags,
      ...(existing ? { supersedes: existing.id } : {}),
    });
    return { readingId, use: a.use, flags: a.flags, replay: false, replaced: existing !== undefined };
  });
}

/**
 * Records that a meter could not be read, with a reason, and bills an estimate: the average of the latest three real
 * uses, rounded half up. The bill says "estimated" and the next real reading trues it up (docs/DECISIONS.md ADR-05).
 * A treasurer may state the estimate by hand when there is no history to average.
 */
export function recordEstimate(
  ctx: Ctx,
  actor: Actor,
  input: { meterId: number; reason: unknown; note?: unknown; useM3?: unknown },
): RecordResult {
  const staff = requireStaff(actor, FIELD);
  const reasonKey = input.reason as EstimateReason;
  if (!(reasonKey in ESTIMATE_REASONS)) {
    throw new AppError('validation', 'Choose why the meter could not be read.', { field: 'reason' });
  }
  const note =
    input.note === undefined || input.note === '' ? null : cleanText(input.note, 3, 120, 'note', 'The note');
  return ctx.db.tx(() => {
    const period = openPeriod(ctx);
    const meter = meterById(ctx, input.meterId);
    guardEntry(ctx, staff, meter, period);
    if (hasReplacementIn(ctx, meter.connection_id, period)) {
      throw new AppError(
        'conflict',
        'This meter was replaced this month, so it cannot be estimated. Read the new meter.',
      );
    }
    const rc = readingContext(ctx, meter, period);
    let use: number | null;
    if (input.useM3 !== undefined) {
      if (staff.role === 'reader')
        throw new AppError('forbidden', 'Only the office can state an estimate by hand.');
      use = whole(input.useM3, 'useM3', 'The estimate', 0, 10_000);
    } else {
      use = estimateUse(rc.uses);
    }
    if (use === null) {
      throw new AppError(
        'conflict',
        'There is no earlier use to base an estimate on. Read this meter, or ask the treasurer to state one.',
      );
    }
    const existing = effectiveReading(ctx, meter.id, period);
    if (existing && existing.kind === 'estimate' && existing.use_m3 === use) {
      return {
        readingId: existing.id,
        use,
        flags: JSON.parse(existing.flags) as ReadingFlag[],
        replay: true,
        replaced: false,
      };
    }
    if (existing && existing.kind === 'actual' && staff.role === 'reader') {
      throw new AppError('conflict', 'This meter already has a reading this month.');
    }
    const flags: ReadingFlag[] = rc.wasEstimate ? ['consecutive_estimates'] : [];
    const text = `${ESTIMATE_REASONS[reasonKey]}${note ? `: ${note}` : ''}`;
    const readingId = insertReading(ctx, staff, {
      meterId: meter.id,
      period,
      kind: 'estimate',
      value: null,
      use,
      covered: 1,
      flags,
      reason: text,
      supersedes: existing?.id ?? null,
    });
    audit(ctx, actor, 'reading.estimated', 'reading', readingId, {
      meterId: meter.id,
      period,
      use,
      reason: reasonKey,
      byHand: input.useM3 !== undefined,
    });
    return { readingId, use, flags, replay: false, replaced: existing !== undefined };
  });
}

function hasReplacementIn(ctx: Ctx, connectionId: number, period: string): boolean {
  return (
    ctx.db.one(
      'SELECT 1 FROM meter_replacements WHERE connection_id = ? AND period = ?',
      connectionId,
      period,
    ) !== undefined
  );
}

/**
 * Meter replaced. Records the old meter's final reading and the new meter's opening reading together, so use for the
 * month is the sum of the two stretches and a reading can go "down" only here, on the record, with a reason that
 * the treasurer sees in the review queue.
 */
export function replaceMeter(
  ctx: Ctx,
  actor: Actor,
  input: {
    meterId: number;
    finalReading: unknown;
    newMeterNo: unknown;
    openingReading: unknown;
    reason: unknown;
  },
): { newMeterId: number; use: number } {
  const staff = requireStaff(actor, FIELD);
  const reason = cleanText(input.reason, 5, 200, 'reason', 'The reason');
  const newNo = cleanText(input.newMeterNo, 3, 20, 'newMeterNo', 'The new meter number').toUpperCase();
  if (!/^[A-Z0-9-]+$/.test(newNo)) {
    throw new AppError('validation', 'A meter number is letters, digits and dashes only.', {
      field: 'newMeterNo',
    });
  }
  const opening = whole(input.openingReading, 'openingReading', 'The new meter reading', 0, 9_999_999);
  return ctx.db.tx(() => {
    const period = openPeriod(ctx);
    const old = meterById(ctx, input.meterId);
    guardEntry(ctx, staff, old, period);
    if (ctx.db.one('SELECT 1 FROM meter_replacements WHERE old_meter_id = ?', old.id)) {
      throw new AppError('conflict', 'That meter has already been replaced.');
    }
    if (ctx.db.one('SELECT 1 FROM meters WHERE meter_no = ?', newNo)) {
      throw new AppError('conflict', 'A meter with that number already exists.', { field: 'newMeterNo' });
    }
    const existing = effectiveReading(ctx, old.id, period);
    if (existing) {
      throw new AppError(
        'conflict',
        'The old meter already has a reading this month. Ask the treasurer to correct it before recording a replacement.',
      );
    }
    const rc = readingContext(ctx, old, period);
    const a = assessReading({
      value: input.finalReading,
      previous: rc.previous?.value ?? null,
      recentUses: [],
      periodsCovered: rc.covered,
      previousWasEstimate: false,
    });
    if (!a.ok) throw refusal(a, 'finalReading');
    const finalValue = input.finalReading as number;
    const newMeterId = ctx.db.run(
      'INSERT INTO meters (connection_id, meter_no, installed_on) VALUES (?, ?, ?)',
      old.connection_id,
      newNo,
      new Date(ctx.clock.now() + 3 * 3_600_000).toISOString().slice(0, 10),
    ).lastId;
    const finalId = insertReading(ctx, staff, {
      meterId: old.id,
      period,
      kind: 'final',
      value: finalValue,
      use: a.use,
      covered: rc.covered,
      flags: [],
      reason: `Meter replaced: ${reason}`,
      supersedes: null,
    });
    insertReading(ctx, staff, {
      meterId: newMeterId,
      period,
      kind: 'opening',
      value: opening,
      use: null,
      covered: 1,
      flags: [],
      reason: `Opening reading of ${newNo}`,
      supersedes: null,
    });
    ctx.db.run(
      `INSERT INTO meter_replacements (connection_id, old_meter_id, new_meter_id, period, final_reading, opening_reading, reason, recorded_by, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      old.connection_id,
      old.id,
      newMeterId,
      period,
      finalValue,
      opening,
      reason,
      staff.id,
      ctx.clock.now(),
    );
    audit(ctx, actor, 'meter.replaced', 'meter', old.id, {
      connectionId: old.connection_id,
      period,
      finalReading: finalValue,
      openingReading: opening,
      oldMeter: old.meter_no,
      newMeter: newNo,
      reading: finalId,
    });
    return { newMeterId, use: a.use };
  });
}

/**
 * The office changes a reading that is already in (before the bills are made), with a reason. The earlier entry stays
 * in the history as superseded. It is checked by the same rules as any reading.
 */
export function correctReading(
  ctx: Ctx,
  actor: Actor,
  input: { meterId: number; value: unknown; reason: unknown },
): RecordResult {
  const staff = requireStaff(actor, OFFICE);
  const reason = cleanText(input.reason, 5, 200, 'reason', 'The reason');
  return ctx.db.tx(() => {
    const period = openPeriod(ctx);
    const meter = meterById(ctx, input.meterId);
    guardEntry(ctx, staff, meter, period);
    const existing = effectiveReading(ctx, meter.id, period);
    if (!existing) throw new AppError('not_found', 'There is no reading to correct. Record one instead.');
    if (existing.kind === 'final') {
      throw new AppError(
        'conflict',
        'This is the old meter of a replacement. Correct the replacement instead.',
      );
    }
    const rc = readingContext(ctx, meter, period);
    const a = assessReading({
      value: input.value,
      previous: rc.previous?.value ?? null,
      recentUses: rc.uses,
      periodsCovered: rc.covered,
      previousWasEstimate: rc.wasEstimate,
    });
    if (!a.ok) throw refusal(a);
    if (existing.kind === 'actual' && existing.value === input.value) {
      throw new AppError('conflict', 'That is the reading already recorded. Nothing to correct.');
    }
    const readingId = insertReading(ctx, staff, {
      meterId: meter.id,
      period,
      kind: 'actual',
      value: input.value as number,
      use: a.use,
      covered: rc.covered,
      flags: a.flags,
      reason,
      supersedes: existing.id,
    });
    audit(ctx, actor, 'reading.corrected', 'reading', readingId, {
      meterId: meter.id,
      period,
      from: existing.value,
      to: input.value,
      reason,
      supersedes: existing.id,
    });
    return { readingId, use: a.use, flags: a.flags, replay: false, replaced: true };
  });
}

// ---- rounds ---------------------------------------------------------------------------------------------------

export interface MeterLine {
  meterId: number;
  meterNo: string;
  connectionId: number;
  accountNo: string;
  landmark: string;
  routeSeq: number;
  disconnected: boolean;
  previousValue: number | null;
  /** Average monthly use of recent real readings: what "normal" is for this meter. */
  averageUse: number | null;
  /** The meter was replaced this month and the old meter's last reading is in. */
  replacedThisMonth: boolean;
  openingValue: number | null;
  reading: {
    id: number;
    kind: 'actual' | 'estimate' | 'final';
    value: number | null;
    use: number;
    flags: ReadingFlag[];
    reason: string | null;
    reviewed: boolean;
  } | null;
  /** 'todo' until something is entered; 'saved' when entered and the round is open; 'submitted' once the round is in. */
  state: 'todo' | 'saved' | 'submitted' | 'skipped';
}

export interface RoundView {
  route: { id: number; name: string; zone: string };
  period: string;
  submitted: boolean;
  submittedAt: number | null;
  counts: { total: number; done: number; flagged: number; estimated: number };
  meters: MeterLine[];
}

export function listRoutes(ctx: Ctx, actor: Actor) {
  requireStaff(actor, FIELD);
  const period = openPeriod(ctx);
  return ctx.db
    .all<{ id: number; name: string; zone: string }>(
      'SELECT r.id, r.name, z.name AS zone FROM routes r JOIN zones z ON z.id = r.zone_id ORDER BY r.id',
    )
    .map((r) => {
      const round = buildRound(ctx, r.id, period);
      return {
        ...r,
        period,
        total: round.counts.total,
        done: round.counts.done,
        flagged: round.counts.flagged,
        submitted: round.submitted,
      };
    });
}

export function roundView(ctx: Ctx, actor: Actor, routeId: number): RoundView {
  requireStaff(actor, FIELD);
  return buildRound(ctx, routeId, openPeriod(ctx));
}

function buildRound(ctx: Ctx, routeId: number, period: string): RoundView {
  const route = ctx.db.one<{ id: number; name: string; zone: string }>(
    'SELECT r.id, r.name, z.name AS zone FROM routes r JOIN zones z ON z.id = r.zone_id WHERE r.id = ?',
    routeId,
  );
  if (!route) throw new AppError('not_found', 'There is no such route.');
  const sub = ctx.db.one<{ submitted_at: number }>(
    'SELECT submitted_at FROM round_submissions WHERE route_id = ? AND period = ?',
    routeId,
    period,
  );
  const conns = ctx.db.all<{ id: number; account_no: string; landmark: string; route_seq: number }>(
    `SELECT id, account_no, landmark, route_seq FROM connections WHERE route_id = ? AND status = 'active' ORDER BY route_seq`,
    routeId,
  );
  const meters: MeterLine[] = conns.map((c) => {
    const meter = currentMeter(ctx, c.id);
    const disconnected = isDisconnected(ctx, c.id);
    const replaced = hasReplacementIn(ctx, c.id, period);
    const previous = previousReal(ctx, meter.id, period);
    const uses = recentUses(ctx, c.id, period);
    // After a replacement, the month's reading belongs to the new meter; the old meter's final reading counts as the first stretch.
    const row = effectiveReading(ctx, meter.id, period);
    const opening = replaced
      ? (ctx.db.one<{ value: number }>(
          `SELECT value FROM readings WHERE meter_id = ? AND kind = 'opening'`,
          meter.id,
        )?.value ?? null)
      : null;
    const reading = row
      ? {
          id: row.id,
          kind: row.kind as 'actual' | 'estimate' | 'final',
          value: row.value,
          use: row.use_m3 ?? 0,
          flags: JSON.parse(row.flags) as ReadingFlag[],
          reason: row.reason,
          reviewed: ctx.db.one('SELECT 1 FROM reading_reviews WHERE reading_id = ?', row.id) !== undefined,
        }
      : null;
    return {
      meterId: meter.id,
      meterNo: meter.meter_no,
      connectionId: c.id,
      accountNo: c.account_no,
      landmark: c.landmark,
      routeSeq: c.route_seq,
      disconnected,
      previousValue: previous?.value ?? null,
      averageUse: averageUse(uses),
      replacedThisMonth: replaced,
      openingValue: opening,
      reading,
      state: disconnected ? 'skipped' : reading ? (sub ? 'submitted' : 'saved') : 'todo',
    };
  });
  const active = meters.filter((m) => !m.disconnected);
  return {
    route,
    period,
    submitted: sub !== undefined,
    submittedAt: sub?.submitted_at ?? null,
    counts: {
      total: active.length,
      done: active.filter((m) => m.reading).length,
      flagged: active.filter((m) => (m.reading?.flags.length ?? 0) > 0).length,
      estimated: active.filter((m) => m.reading?.kind === 'estimate').length,
    },
    meters,
  };
}

/**
 * The reader hands the round in. Every meter that needs a reading must have one (a number, or an estimate with a
 * reason). Handing in twice is the same as once. In this demo the data never leaves the browser, so this marks the
 * round as complete; it is not a network sync (docs/DECISIONS.md ADR-12).
 */
export function submitRound(
  ctx: Ctx,
  actor: Actor,
  routeId: number,
): { submittedAt: number; replay: boolean } {
  const staff = requireStaff(actor, FIELD);
  return ctx.db.tx(() => {
    const period = openPeriod(ctx);
    const round = buildRound(ctx, routeId, period);
    if (round.submitted) return { submittedAt: round.submittedAt as number, replay: true };
    const missing = round.meters.filter((m) => !m.disconnected && !m.reading).length;
    if (missing > 0) {
      throw new AppError(
        'conflict',
        `${missing} ${missing === 1 ? 'meter has' : 'meters have'} no reading yet. Read ${missing === 1 ? 'it' : 'them'}, or record why you could not.`,
      );
    }
    const at = ctx.clock.now();
    ctx.db.run(
      'INSERT INTO round_submissions (route_id, period, submitted_by, submitted_at) VALUES (?, ?, ?, ?)',
      routeId,
      period,
      staff.id,
      at,
    );
    audit(ctx, actor, 'round.submitted', 'route', routeId, {
      period,
      meters: round.counts.total,
      flagged: round.counts.flagged,
      estimated: round.counts.estimated,
    });
    return { submittedAt: at, replay: false };
  });
}

// ---- the source meter --------------------------------------------------------------------------------------------

export interface ProductionView {
  period: string;
  openingValue: number | null;
  value: number | null;
  producedM3: number | null;
}

export function productionView(ctx: Ctx, actor: Actor): ProductionView {
  requireStaff(actor, FIELD);
  return productionFor(ctx, openPeriod(ctx));
}

export function productionFor(ctx: Ctx, period: string): ProductionView {
  const row = ctx.db.one<{ value: number; produced_m3: number }>(
    `SELECT r.value, r.produced_m3 FROM production_readings r
     WHERE r.period = ? AND r.kind = 'actual' AND NOT EXISTS (SELECT 1 FROM production_readings s WHERE s.supersedes_id = r.id)`,
    period,
  );
  const prev = previousProduction(ctx, period);
  return { period, openingValue: prev, value: row?.value ?? null, producedM3: row?.produced_m3 ?? null };
}

function previousProduction(ctx: Ctx, period: string): number | null {
  return (
    ctx.db.one<{ value: number }>(
      `SELECT r.value FROM production_readings r
       WHERE (r.period < ? OR r.kind = 'opening') AND NOT EXISTS (SELECT 1 FROM production_readings s WHERE s.supersedes_id = r.id)
       ORDER BY r.value DESC LIMIT 1`,
      period,
    )?.value ?? null
  );
}

/** The cumulative reading of the meter where the water enters the network (the borehole or the intake). */
export function recordProduction(
  ctx: Ctx,
  actor: Actor,
  input: { value: unknown; reason?: unknown },
): ProductionView {
  const staff = requireStaff(actor, FIELD);
  return ctx.db.tx(() => {
    const period = openPeriod(ctx);
    const value = whole(input.value, 'value', 'The source meter reading', 0, 99_999_999);
    const prev = previousProduction(ctx, period);
    if (prev !== null && value < prev) {
      throw new AppError(
        'validation',
        `That is lower than the last source reading (${fmt(prev)}). Check the digits.`,
        {
          field: 'value',
        },
      );
    }
    const produced = prev === null ? 0 : value - prev;
    const existing = ctx.db.one<{ id: number; value: number }>(
      `SELECT r.id, r.value FROM production_readings r
       WHERE r.period = ? AND r.kind = 'actual' AND NOT EXISTS (SELECT 1 FROM production_readings s WHERE s.supersedes_id = r.id)`,
      period,
    );
    if (existing?.value === value) return productionFor(ctx, period);
    let reason: string | null = null;
    if (existing) {
      if (staff.role === 'reader') {
        throw new AppError(
          'conflict',
          'The source meter already has a reading this month. Ask the treasurer to correct it.',
        );
      }
      reason = cleanText(input.reason, 5, 200, 'reason', 'The reason');
    }
    const id = ctx.db.run(
      `INSERT INTO production_readings (period, kind, value, produced_m3, supersedes_id, reason, entered_by, entered_at)
       VALUES (?, 'actual', ?, ?, ?, ?, ?, ?)`,
      period,
      value,
      produced,
      existing?.id ?? null,
      reason,
      staff.id,
      ctx.clock.now(),
    ).lastId;
    audit(ctx, actor, existing ? 'production.corrected' : 'production.recorded', 'production', id, {
      period,
      value,
      produced,
    });
    return productionFor(ctx, period);
  });
}

// ---- the treasurer's review --------------------------------------------------------------------------------------

export interface ReviewItem {
  readingId: number;
  meterId: number;
  meterNo: string;
  connectionId: number;
  accountNo: string;
  routeName: string;
  kind: 'actual' | 'estimate' | 'final';
  value: number | null;
  previousValue: number | null;
  use: number;
  averageUse: number | null;
  flags: ReadingFlag[];
  flagText: string[];
  why: string[];
  reason: string | null;
  reviewed: boolean;
  enteredBy: string;
  enteredAt: number;
}

export interface ReviewQueue {
  period: string;
  items: ReviewItem[];
  openCount: number;
  missing: { connectionId: number; meterId: number; accountNo: string; routeName: string }[];
  routes: { id: number; name: string; submitted: boolean; done: number; total: number }[];
  billed: boolean;
  ready: boolean;
}

/**
 * What the treasurer must look at before the bills can be made: flagged readings, every estimate and every meter
 * replacement. Each needs a one-line decision. Also lists meters with no reading and routes not yet submitted.
 */
export function reviewQueue(ctx: Ctx, actor: Actor): ReviewQueue {
  requireStaff(actor, OFFICE);
  const period = openPeriod(ctx);
  const rows = ctx.db.all<
    ReadingRow & {
      meter_no: string;
      connection_id: number;
      account_no: string;
      route_name: string;
      by: string;
    }
  >(
    `SELECT r.*, m.meter_no, m.connection_id, c.account_no, ro.name AS route_name, u.display_name AS by
     FROM readings r JOIN meters m ON m.id = r.meter_id JOIN connections c ON c.id = m.connection_id
     JOIN routes ro ON ro.id = c.route_id JOIN users u ON u.id = r.entered_by
     WHERE r.period = ? AND r.kind IN ('actual', 'estimate', 'final') AND ${EFFECTIVE}
     ORDER BY ro.id, c.route_seq`,
    period,
  );
  const items: ReviewItem[] = [];
  for (const r of rows) {
    const flags = JSON.parse(r.flags) as ReadingFlag[];
    const why: string[] = [];
    if (flags.length > 0) why.push('flagged');
    if (r.kind === 'estimate') why.push('estimate');
    if (r.kind === 'final') why.push('meter replaced');
    if (why.length === 0) continue;
    const previous = previousReal(ctx, r.meter_id, period);
    const uses = recentUses(ctx, r.connection_id, period);
    items.push({
      readingId: r.id,
      meterId: r.meter_id,
      meterNo: r.meter_no,
      connectionId: r.connection_id,
      accountNo: r.account_no,
      routeName: r.route_name,
      kind: r.kind as 'actual' | 'estimate' | 'final',
      value: r.value,
      previousValue: previous?.value ?? null,
      use: r.use_m3 ?? 0,
      averageUse: averageUse(uses),
      flags,
      flagText: flags.map((f) => FLAG_TEXT[f]),
      why,
      reason: r.reason,
      reviewed: ctx.db.one('SELECT 1 FROM reading_reviews WHERE reading_id = ?', r.id) !== undefined,
      enteredBy: r.by,
      enteredAt: r.entered_at,
    });
  }
  const routes = ctx.db
    .all<{ id: number; name: string }>('SELECT id, name FROM routes ORDER BY id')
    .map((r) => {
      const round = buildRound(ctx, r.id, period);
      return {
        id: r.id,
        name: r.name,
        submitted: round.submitted,
        done: round.counts.done,
        total: round.counts.total,
      };
    });
  const missing = ctx.db
    .all<{ id: number; account_no: string; route_name: string }>(
      `SELECT c.id, c.account_no, ro.name AS route_name FROM connections c JOIN routes ro ON ro.id = c.route_id
       WHERE c.status = 'active' ORDER BY ro.id, c.route_seq`,
    )
    .filter((c) => !isDisconnected(ctx, c.id))
    .map((c) => ({ c, meterId: currentMeter(ctx, c.id).id }))
    .filter(({ meterId }) => !effectiveReading(ctx, meterId, period))
    .map(({ c, meterId }) => ({
      connectionId: c.id,
      meterId,
      accountNo: c.account_no,
      routeName: c.route_name,
    }));
  const openCount = items.filter((i) => !i.reviewed).length;
  const billed = ctx.db.one('SELECT 1 FROM bill_runs WHERE period = ?', period) !== undefined;
  return {
    period,
    items,
    openCount,
    missing,
    routes,
    billed,
    ready: !billed && openCount === 0 && missing.length === 0 && routes.every((r) => r.submitted),
  };
}

export function reviewReading(ctx: Ctx, actor: Actor, readingId: number, note: unknown): void {
  const staff = requireStaff(actor, OFFICE);
  const text = cleanText(note, 3, 200, 'note', 'The note');
  ctx.db.tx(() => {
    const period = openPeriod(ctx);
    const r = ctx.db.one<ReadingRow>(`SELECT r.* FROM readings r WHERE r.id = ? AND ${EFFECTIVE}`, readingId);
    if (!r || r.period !== period) {
      throw new AppError(
        'not_found',
        'That reading is not one to review this month. It may have been replaced.',
      );
    }
    if (ctx.db.one('SELECT 1 FROM reading_reviews WHERE reading_id = ?', readingId)) return;
    ctx.db.run(
      'INSERT INTO reading_reviews (reading_id, note, reviewed_by, reviewed_at) VALUES (?, ?, ?, ?)',
      readingId,
      text,
      staff.id,
      ctx.clock.now(),
    );
    audit(ctx, actor, 'reading.reviewed', 'reading', readingId, { note: text });
  });
}
