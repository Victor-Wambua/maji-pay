import { validateTariff, type Band } from '../../domain/tariff.ts';
import { AppError } from '../../shared/errors.ts';
import { normalisePhone, maskPhone } from '../../shared/money.ts';
import { nairobiDate, nextPeriod } from '../../shared/time.ts';
import { audit } from '../audit.ts';
import { OFFICE, requireStaff, type Actor, type Ctx } from '../context.ts';
import { phoneHash } from './auth.ts';
import { cleanText, openPeriod, tariffFor, whole, type TariffRow } from '../queries.ts';
import type { Tariff } from '../../domain/tariff.ts';

export interface StructureView {
  scheme: { name: string };
  period: string;
  zones: { id: number; name: string }[];
  routes: { id: number; name: string; zone: string; connections: number }[];
  tariff: { row: TariffRow; tariff: Tariff };
  tariffHistory: { id: number; name: string; effectivePeriod: string }[];
  billedThisMonth: boolean;
}

export function listStructure(ctx: Ctx, actor: Actor): StructureView {
  requireStaff(actor, ['treasurer', 'manager', 'viewer']);
  const period = openPeriod(ctx);
  return {
    scheme: ctx.db.one<{ name: string }>('SELECT name FROM scheme WHERE id = 1') ?? { name: 'Water scheme' },
    period,
    zones: ctx.db.all('SELECT id, name FROM zones ORDER BY id'),
    routes: ctx.db.all(
      `SELECT r.id, r.name, z.name AS zone,
        (SELECT COUNT(*) FROM connections c WHERE c.route_id = r.id AND c.status = 'active') AS connections
       FROM routes r JOIN zones z ON z.id = r.zone_id ORDER BY r.id`,
    ),
    tariff: tariffFor(ctx, period),
    tariffHistory: ctx.db
      .all<{ id: number; name: string; effective_period: string }>(
        'SELECT id, name, effective_period FROM tariffs ORDER BY effective_period DESC',
      )
      .map((t) => ({ id: t.id, name: t.name, effectivePeriod: t.effective_period })),
    billedThisMonth: ctx.db.one('SELECT 1 FROM bill_runs WHERE period = ?', period) !== undefined,
  };
}

export interface TariffInput {
  name: unknown;
  standing: unknown;
  bands: unknown;
  reconnectionFee: unknown;
  dueDays: unknown;
  graceDays: unknown;
  disconnectThreshold: unknown;
}

/**
 * The manager sets a new tariff. It applies from the open month if that month has not been billed, otherwise from the
 * next month, and it is checked first: a gap, an overlap or an unordered band is refused with the band to blame.
 * Earlier tariffs stay, so every bill keeps pointing at the tariff it was made with.
 */
export function setTariff(
  ctx: Ctx,
  actor: Actor,
  input: TariffInput,
): { id: number; effectivePeriod: string } {
  const staff = requireStaff(actor, ['manager']);
  const name = cleanText(input.name, 3, 60, 'name', 'The tariff name');
  const standing = whole(input.standing, 'standing', 'The standing charge', 0, 50_000);
  const reconnectionFee = whole(input.reconnectionFee, 'reconnectionFee', 'The reconnection fee', 0, 50_000);
  const dueDays = whole(input.dueDays, 'dueDays', 'Days to pay', 1, 90);
  const graceDays = whole(input.graceDays, 'graceDays', 'Grace days', 0, 90);
  const threshold = whole(
    input.disconnectThreshold,
    'disconnectThreshold',
    'The arrears threshold',
    0,
    100_000,
  );
  if (!Array.isArray(input.bands))
    throw new AppError('validation', 'A tariff needs bands.', { field: 'bands' });
  const bands: Band[] = (input.bands as { upTo?: unknown; rate?: unknown }[]).map((b) => ({
    upTo: b.upTo === null || b.upTo === undefined ? null : (b.upTo as number),
    rate: b.rate as number,
  }));
  const problems = validateTariff({ standing, bands });
  if (problems.length > 0) throw new AppError('validation', problems[0] as string, { field: 'bands' });
  return ctx.db.tx(() => {
    const open = openPeriod(ctx);
    const billed = ctx.db.one('SELECT 1 FROM bill_runs WHERE period = ?', open) !== undefined;
    const effectivePeriod = billed ? nextPeriod(open) : open;
    const clash = ctx.db.one('SELECT 1 FROM tariffs WHERE effective_period = ?', effectivePeriod);
    if (clash) {
      throw new AppError(
        'conflict',
        'A tariff is already set for that month. It can only be replaced from the month after.',
      );
    }
    const id = ctx.db.run(
      `INSERT INTO tariffs (name, effective_period, standing, reconnection_fee, due_days, grace_days, disconnect_threshold, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      name,
      effectivePeriod,
      standing,
      reconnectionFee,
      dueDays,
      graceDays,
      threshold,
      staff.id,
      ctx.clock.now(),
    ).lastId;
    bands.forEach((b, i) =>
      ctx.db.run(
        'INSERT INTO tariff_bands (tariff_id, seq, up_to, rate) VALUES (?, ?, ?, ?)',
        id,
        i + 1,
        b.upTo,
        b.rate,
      ),
    );
    audit(ctx, actor, 'tariff.set', 'tariff', id, { effectivePeriod, standing, bands });
    return { id, effectivePeriod };
  });
}

export interface CustomerInput {
  name: unknown;
  phone: unknown;
  routeId: unknown;
  landmark: unknown;
  meterNo: unknown;
  openingReading: unknown;
}

/** Adds a household: a person, an account on a route, and a meter with its opening reading. Account numbers are issued here. */
export function addCustomer(
  ctx: Ctx,
  actor: Actor,
  input: CustomerInput,
): { connectionId: number; accountNo: string } {
  requireStaff(actor, OFFICE);
  const name = cleanText(input.name, 2, 60, 'name', 'The name');
  const landmark = cleanText(input.landmark, 3, 80, 'landmark', 'The plot description');
  const phone = typeof input.phone === 'string' ? normalisePhone(input.phone) : null;
  if (!phone) {
    throw new AppError('validation', 'Enter a Kenyan mobile number, for example 0712 000 111.', {
      field: 'phone',
    });
  }
  const meterNo = cleanText(input.meterNo, 3, 20, 'meterNo', 'The meter number').toUpperCase();
  if (!/^[A-Z0-9-]+$/.test(meterNo)) {
    throw new AppError('validation', 'A meter number is letters, digits and dashes only.', {
      field: 'meterNo',
    });
  }
  const opening = whole(input.openingReading, 'openingReading', 'The opening reading', 0, 9_999_999);
  const routeId = whole(input.routeId, 'routeId', 'The route', 1, 1_000_000);
  return ctx.db.tx(() => {
    const route = ctx.db.one<{ id: number }>('SELECT id FROM routes WHERE id = ?', routeId);
    if (!route) throw new AppError('validation', 'Choose a route.', { field: 'routeId' });
    if (ctx.db.one('SELECT 1 FROM meters WHERE meter_no = ?', meterNo)) {
      throw new AppError('conflict', 'A meter with that number already exists.', { field: 'meterNo' });
    }
    const seq =
      ctx.db.one<{ n: number }>(
        'SELECT COALESCE(MAX(route_seq), 0) + 1 AS n FROM connections WHERE route_id = ?',
        routeId,
      )?.n ?? 1;
    const accountNo = `KJ-${String(routeId).padStart(2, '0')}${String(seq).padStart(2, '0')}`;
    const customerId = ctx.db.run(
      'INSERT INTO customers (name, phone_hash, phone_masked) VALUES (?, ?, ?)',
      name,
      phoneHash(ctx, phone),
      maskPhone(phone),
    ).lastId;
    const connectionId = ctx.db.run(
      'INSERT INTO connections (account_no, customer_id, route_id, route_seq, landmark, connected_on) VALUES (?, ?, ?, ?, ?, ?)',
      accountNo,
      customerId,
      routeId,
      seq,
      landmark,
      nairobiDate(ctx.clock.now()),
    ).lastId;
    const meterId = ctx.db.run(
      'INSERT INTO meters (connection_id, meter_no, installed_on) VALUES (?, ?, ?)',
      connectionId,
      meterNo,
      nairobiDate(ctx.clock.now()),
    ).lastId;
    ctx.db.run(
      `INSERT INTO readings (meter_id, period, kind, value, use_m3, periods_covered, flags, reason, entered_by, entered_at)
       VALUES (?, ?, 'opening', ?, NULL, 1, '[]', ?, ?, ?)`,
      meterId,
      openPeriod(ctx),
      opening,
      'Opening reading of a new connection',
      (actor as { id: number }).id,
      ctx.clock.now(),
    );
    audit(ctx, actor, 'customer.added', 'connection', connectionId, { accountNo, routeId });
    return { connectionId, accountNo };
  });
}
