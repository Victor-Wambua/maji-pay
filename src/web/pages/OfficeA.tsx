import { useState, type FormEvent, type ReactNode } from 'react';
import { FLAG_TEXT } from '../../domain/usage.ts';
import type { BillView, BillRunView } from '../../server/services/billing.ts';
import type { Dashboard } from '../../server/services/reports.ts';
import type { ReviewQueue } from '../../server/services/readings.ts';
import { formatTenths } from '../../shared/money.ts';
import { formatPeriod } from '../../shared/time.ts';
import { staff } from '../api.ts';
import { OfficeNav } from '../components/Frame.tsx';
import { BillSheet } from '../components/Sheets.tsx';
import { dateOnly, dateTime, kes, num, pct } from '../format.ts';
import { useRequireStaff } from '../guards.ts';
import { Link, useLocation, usePageTitle } from '../router.tsx';
import type { StaffUser } from '../session.ts';
import { S } from '../strings.ts';
import {
  Alert,
  Async,
  fieldErrors,
  FormError,
  H1,
  SelectField,
  Status,
  Table,
  TBody,
  Td,
  TextField,
  Th,
  THead,
  Tr,
  useAnnounce,
  useResource,
} from '../ui.tsx';

type Role = StaffUser['role'];
export const OFFICE_ROLES: Role[] = ['treasurer', 'manager'];
export const SEE_ROLES: Role[] = ['treasurer', 'manager', 'viewer'];

/** Every office page sits in the same frame: the menu beside (or above) the content. Signed-out visitors are sent to sign in. */
export function OfficePage({
  children,
  title,
  roles = OFFICE_ROLES,
}: {
  children: (user: StaffUser) => ReactNode;
  title: string;
  roles?: Role[];
}) {
  const { path } = useLocation();
  usePageTitle(title, path);
  const user = useRequireStaff(roles, 'treasurer');
  if (!user) return null;
  return (
    <div className="page">
      <div className="shell">
        <OfficeNav />
        <main id="main" tabIndex={-1} className="stack-lg">
          {children(user)}
        </main>
      </div>
    </div>
  );
}

const shortDate = (ms: number) => dateTime(ms);

// ---- dashboard ---------------------------------------------------------------------------------------------------

function summaryText(d: Dashboard): string {
  const f = d.figures;
  const lines = [
    `${d.scheme}: ${formatPeriod(d.period)}`,
    `Billed ${kes(f.billed)}, collected ${kes(f.collected)}${f.collectionTenths === null ? '' : ` (collection rate ${formatTenths(f.collectionTenths)})`}.`,
    `Still owed by ${d.ageing.accountsOwing} accounts: ${kes(d.ageing.owed)}, of which ${kes(d.ageing.d31to60 + d.ageing.d61to90 + d.ageing.over90)} is more than 30 days late.`,
  ];
  if (f.nrw)
    lines.push(
      `Water produced ${num(f.nrw.producedM3)} m³, billed ${num(f.nrw.billedM3)} m³. Not billed: ${num(f.nrw.lossM3)} m³ (${formatTenths(f.nrw.lossTenths)}). This includes leaks, unmetered use and estimates.`,
    );
  lines.push(`Open problems: ${d.counts.openFaults}. Payments to check: ${d.counts.openExceptions}.`);
  lines.push('Sample data, invented tariff.');
  return lines.join('\n');
}

export function Overview() {
  const [month, setMonth] = useState('');
  const d = useResource(
    () => staff.get<Dashboard>(`dashboard${month ? `?period=${month}` : ''}`),
    `dash${month}`,
  );
  return (
    <OfficePage title={S.office.overviewTitle} roles={SEE_ROLES}>
      {(user) => (
        <>
          <div className="stack">
            <H1>{S.office.overviewTitle}</H1>
            <Async resource={d}>
              {(x) => (
                <>
                  <p className="muted">
                    {x.scheme} · {formatPeriod(x.period)}
                  </p>
                  {!x.open && <p className="hint">{S.office.closedFigures}</p>}
                  <div className="narrow">
                    <SelectField
                      label={S.office.monthSelect}
                      value={month || x.period}
                      onChange={(e) => setMonth(e.target.value)}
                    >
                      {[...x.trend].reverse().map((t) => (
                        <option key={t.period} value={t.period}>
                          {formatPeriod(t.period)}
                          {t.status === 'open' ? ' (open)' : ''}
                        </option>
                      ))}
                    </SelectField>
                  </div>
                </>
              )}
            </Async>
          </div>
          <Async resource={d}>
            {(x) => (
              <>
                <section className="section stack" aria-labelledby="h-fig">
                  <h2 className="vh" id="h-fig">
                    {S.office.billed}
                  </h2>
                  <dl className="figures">
                    <div className="big">
                      <dt>{S.office.billed}</dt>
                      <dd className="num">{kes(x.figures.billed)}</dd>
                    </div>
                    <div>
                      <dt>{S.office.collected}</dt>
                      <dd className="num">{kes(x.figures.collected)}</dd>
                    </div>
                    <div>
                      <dt>{S.office.collectionRate}</dt>
                      <dd className="num">
                        {x.figures.collectionTenths === null ? '–' : formatTenths(x.figures.collectionTenths)}
                      </dd>
                    </div>
                    <div>
                      <dt>{S.office.owed}</dt>
                      <dd className="num">
                        {kes(x.ageing.owed)}{' '}
                        <span className="muted small">
                          ({S.office.accountsOwing(x.ageing.accountsOwing)})
                        </span>
                      </dd>
                    </div>
                  </dl>
                  <p className="small muted">{S.office.collectionHelp(kes(x.figures.dueBase))}</p>
                  {x.figures.collected > x.figures.collectedIdentified && (
                    <p className="small muted">
                      {S.office.unidentified}: {kes(x.figures.collected - x.figures.collectedIdentified)}.
                    </p>
                  )}
                </section>

                <section className="section stack" aria-labelledby="h-nrw">
                  <h2 id="h-nrw">{S.office.nrwHead}</h2>
                  {x.figures.nrw ? (
                    <>
                      <dl className="figures">
                        <div>
                          <dt>{S.office.nrwProduced}</dt>
                          <dd className="num">{num(x.figures.nrw.producedM3)} m³</dd>
                        </div>
                        <div>
                          <dt>{S.office.nrwBilled}</dt>
                          <dd className="num">{num(x.figures.nrw.billedM3)} m³</dd>
                        </div>
                        <div className="big">
                          <dt>{S.office.nrwLoss}</dt>
                          <dd className="num">
                            {num(x.figures.nrw.lossM3)} m³ · {formatTenths(x.figures.nrw.lossTenths)}
                          </dd>
                        </div>
                      </dl>
                      <div
                        className="bar"
                        role="img"
                        aria-label={`${S.office.nrwBilled} ${pct(x.figures.nrw.billedM3, x.figures.nrw.producedM3)} %`}
                      >
                        <span
                          style={{ inlineSize: `${pct(x.figures.nrw.billedM3, x.figures.nrw.producedM3)}%` }}
                        />
                      </div>
                      {x.figures.nrw.lossM3 < 0 && <Alert tone="warn">{S.office.nrwNegative}</Alert>}
                      {x.figures.nrw.estimatedM3 > 0 && (
                        <p className="small">{S.office.nrwEstimated(x.figures.nrw.estimatedM3)}</p>
                      )}
                      <p className="small muted">{x.figures.nrw.caveat}</p>
                    </>
                  ) : (
                    <p className="muted">{S.office.nrwNone}</p>
                  )}
                </section>

                {user.role !== 'viewer' && <Attention d={x} />}

                <section className="section stack" aria-labelledby="h-age">
                  <h2 id="h-age">{S.office.ageingHead}</h2>
                  <Table caption={S.office.ageingCaption}>
                    <THead>
                      <Th num>{S.office.notDue}</Th>
                      <Th num>{S.office.d1to30}</Th>
                      <Th num>{S.office.d31to60}</Th>
                      <Th num>{S.office.d61to90}</Th>
                      <Th num>{S.office.over90}</Th>
                    </THead>
                    <TBody>
                      <Tr>
                        <Td label={S.office.notDue} num>
                          {kes(x.ageing.notDue)}
                        </Td>
                        <Td label={S.office.d1to30} num>
                          {kes(x.ageing.d1to30)}
                        </Td>
                        <Td label={S.office.d31to60} num>
                          {kes(x.ageing.d31to60)}
                        </Td>
                        <Td label={S.office.d61to90} num>
                          {kes(x.ageing.d61to90)}
                        </Td>
                        <Td label={S.office.over90} num>
                          {kes(x.ageing.over90)}
                        </Td>
                      </Tr>
                    </TBody>
                  </Table>
                </section>

                <div className="grid-2">
                  <section className="section stack" aria-labelledby="h-top">
                    <h2 id="h-top">{S.office.topHead}</h2>
                    {x.topConsumers.length === 0 ? (
                      <p className="muted">{S.office.billsNone}</p>
                    ) : (
                      <Table caption={S.office.topCaption}>
                        <THead>
                          <Th>{S.office.account}</Th>
                          <Th num>{S.office.billUse}</Th>
                          <Th num>{S.office.billTotal}</Th>
                        </THead>
                        <TBody>
                          {x.topConsumers.map((c) => (
                            <Tr key={c.accountNo}>
                              <Td label={S.office.account}>
                                <span className="mono">{c.accountNo}</span>
                                {c.estimated && (
                                  <span className="muted small">
                                    {' '}
                                    ({S.office.estimatedTag.toLowerCase()})
                                  </span>
                                )}
                              </Td>
                              <Td label={S.office.billUse} num>
                                {num(c.useM3)}
                              </Td>
                              <Td label={S.office.billTotal} num>
                                {kes(c.total)}
                              </Td>
                            </Tr>
                          ))}
                        </TBody>
                      </Table>
                    )}
                  </section>
                  <section className="section stack" aria-labelledby="h-faults">
                    <h2 id="h-faults">{S.office.faultsHead}</h2>
                    {x.recentFaults.length === 0 ? (
                      <p className="muted">{S.office.faultsNone}</p>
                    ) : (
                      <ul className="stack plain">
                        {x.recentFaults.map((f) => (
                          <li key={f.id}>
                            <strong>{S.faultKinds[f.kind] ?? f.kind}</strong>
                            {f.zone && ` · ${f.zone}`}
                            <br />
                            <span className="muted small">{f.description}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>

                <section className="section stack" aria-labelledby="h-trend">
                  <h2 id="h-trend">{S.office.trendHead}</h2>
                  <Table caption={S.office.trendCaption}>
                    <THead>
                      <Th>{S.office.month}</Th>
                      <Th num>{S.office.billed}</Th>
                      <Th num>{S.office.collected}</Th>
                      <Th num>{S.office.collectionRate}</Th>
                      <Th num>{S.office.nrwLoss}</Th>
                    </THead>
                    <TBody>
                      {x.trend.map((t) => (
                        <Tr key={t.period}>
                          <Td label={S.office.month}>
                            {formatPeriod(t.period)}
                            {t.status === 'open' && <span className="muted small"> (open)</span>}
                          </Td>
                          <Td label={S.office.billed} num>
                            {kes(t.billed)}
                          </Td>
                          <Td label={S.office.collected} num>
                            {kes(t.collected)}
                          </Td>
                          <Td label={S.office.collectionRate} num>
                            {t.collectionTenths === null ? '–' : formatTenths(t.collectionTenths)}
                          </Td>
                          <Td label={S.office.nrwLoss} num>
                            {t.nrw ? `${num(t.nrw.lossM3)} m³ · ${formatTenths(t.nrw.lossTenths)}` : '–'}
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </section>

                <p
                  className={x.ledgerSound ? 'small muted' : 'alert danger'}
                  role={x.ledgerSound ? undefined : 'alert'}
                >
                  {x.ledgerSound ? S.office.ledgerOk : S.office.ledgerBad}
                </p>

                <SummaryShare text={summaryText(x)} />
              </>
            )}
          </Async>
        </>
      )}
    </OfficePage>
  );
}

function SummaryShare({ text }: { text: string }) {
  const announce = useAnnounce();
  const [copied, setCopied] = useState(false);
  return (
    <section className="section stack no-print" aria-labelledby="h-share">
      <h2 id="h-share">{S.office.summaryHead}</h2>
      <p className="prose muted">{S.office.summaryBody}</p>
      <pre className="share-text">{text}</pre>
      <p>
        <button
          type="button"
          className="btn"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(
              () => {
                setCopied(true);
                announce.say(S.app.copied);
              },
              () => announce.alert(S.errors.generic),
            );
          }}
        >
          {copied ? S.app.copied : S.office.summaryCopy}
        </button>
      </p>
    </section>
  );
}

function Attention({ d }: { d: Dashboard }) {
  const c = d.counts;
  const items: { n: number; text: string; to: string }[] = [
    { n: c.unsubmittedRoutes, text: S.office.attention.routes(c.unsubmittedRoutes), to: '/office/readings' },
    { n: c.openExceptions, text: S.office.attention.exceptions(c.openExceptions), to: '/office/check' },
    {
      n: c.pendingAdjustments,
      text: S.office.attention.adjustments(c.pendingAdjustments),
      to: '/office/check',
    },
    { n: c.openDisputes, text: S.office.attention.disputes(c.openDisputes), to: '/office/check' },
    { n: c.openFaults, text: S.office.attention.faults(c.openFaults), to: '/office/check' },
    {
      n: c.onDisconnectionList,
      text: S.office.attention.disconnections(c.onDisconnectionList),
      to: '/office/disconnections',
    },
  ].filter((i) => i.n > 0);
  return (
    <section className="section stack" aria-labelledby="h-att">
      <h2 id="h-att">{S.office.attentionHead}</h2>
      {items.length === 0 ? (
        <p className="muted">{S.office.attention.none}</p>
      ) : (
        <ul className="plain stack">
          {items.map((i) => (
            <li key={i.text}>
              <Link to={i.to}>{i.text}</Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---- readings and bill run -----------------------------------------------------------------------------------------

export function Readings() {
  const q = useResource(() => staff.get<ReviewQueue>('review'), 'review');
  return (
    <OfficePage title={S.office.readingsTitle}>
      {() => (
        <>
          <div className="stack">
            <H1>{S.office.readingsTitle}</H1>
            <Async resource={q}>
              {(x) => <p className="lede">{S.office.readingsLede(formatPeriod(x.period))}</p>}
            </Async>
          </div>
          <Async resource={q}>
            {(x) => (
              <>
                <section className="section stack" aria-labelledby="h-routes">
                  <h2 id="h-routes">{S.office.routesHead}</h2>
                  <Table caption={S.office.routesCaption}>
                    <THead>
                      <Th>{S.office.routeName}</Th>
                      <Th num>{S.office.routeDone}</Th>
                      <Th>{S.office.routeState}</Th>
                    </THead>
                    <TBody>
                      {x.routes.map((r) => (
                        <Tr key={r.id}>
                          <Td label={S.office.routeName}>{r.name}</Td>
                          <Td label={S.office.routeDone} num>
                            {r.done} / {r.total}
                          </Td>
                          <Td label={S.office.routeState}>
                            <Status tone={r.submitted ? 'ok' : 'warn'}>
                              {r.submitted ? S.reader.submitted : S.reader.notSubmitted}
                            </Status>
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </section>

                <section className="section stack" aria-labelledby="h-review">
                  <h2 id="h-review">{S.office.toReviewHead}</h2>
                  {x.items.length === 0 ? (
                    <p className="muted">{S.office.toReviewNone}</p>
                  ) : (
                    <ul className="stack-lg plain">
                      {x.items.map((i) => (
                        <ReviewCard key={i.readingId} item={i} billed={x.billed} onChanged={q.reload} />
                      ))}
                    </ul>
                  )}
                </section>

                <section className="section stack" aria-labelledby="h-missing">
                  <h2 id="h-missing">{S.office.missingHead}</h2>
                  {x.missing.length === 0 ? (
                    <p className="muted">{S.office.missingNone}</p>
                  ) : (
                    <ul className="stack plain">
                      {x.missing.map((m) => (
                        <MissingRow
                          key={m.connectionId}
                          account={m.accountNo}
                          route={m.routeName}
                          meterId={m.meterId}
                          onChanged={q.reload}
                        />
                      ))}
                    </ul>
                  )}
                </section>

                <MakeBills queue={x} onDone={q.reload} />
              </>
            )}
          </Async>
        </>
      )}
    </OfficePage>
  );
}

type ReviewItemT = ReviewQueue['items'][number];

function ReviewCard({
  item,
  billed,
  onChanged,
}: {
  item: ReviewItemT;
  billed: boolean;
  onChanged: () => void;
}) {
  const announce = useAnnounce();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fix, setFix] = useState(false);
  const [value, setValue] = useState(item.value === null ? '' : String(item.value));
  const [reason, setReason] = useState('');
  const [fixError, setFixError] = useState('');
  async function accept(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await staff.post(`readings/${item.readingId}/review`, { note });
      announce.say(S.office.accepted);
      onChanged();
    } catch (err) {
      const f = fieldErrors(err);
      setError(f.fields.note || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  async function correct(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setFixError('');
    try {
      await staff.post('readings/correct', { meterId: item.meterId, value: Number(value), reason });
      announce.say(S.office.correctDo);
      setFix(false);
      onChanged();
    } catch (err) {
      const f = fieldErrors(err);
      setFixError(f.fields.value || f.fields.reason || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="review-card" aria-label={item.accountNo}>
      <div className="row between">
        <strong className="mono">{item.accountNo}</strong>
        <span className="row">
          {item.why.map((w) => (
            <Status key={w} tone={w === 'flagged' ? 'warn' : 'idle'}>
              {S.office.why[w] ?? w}
            </Status>
          ))}
          {item.reviewed && <Status tone="ok">{S.office.accepted}</Status>}
        </span>
      </div>
      <dl className="facts">
        <div>
          <dt>{S.office.meter}</dt>
          <dd className="mono">{item.meterNo}</dd>
        </div>
        <div>
          <dt>{S.office.last}</dt>
          <dd className="num">{item.previousValue === null ? '–' : num(item.previousValue)}</dd>
        </div>
        <div>
          <dt>{S.office.reading}</dt>
          <dd className="num">{item.value === null ? '–' : num(item.value)}</dd>
        </div>
        <div>
          <dt>{S.office.use}</dt>
          <dd className="num">{num(item.use)} m³</dd>
        </div>
        <div>
          <dt>{S.office.usual}</dt>
          <dd className="num">{item.averageUse === null ? '–' : `${num(item.averageUse)} m³`}</dd>
        </div>
        <div>
          <dt>{S.office.by}</dt>
          <dd>
            {item.enteredBy}, {shortDate(item.enteredAt)}
          </dd>
        </div>
      </dl>
      {item.flags.length > 0 && (
        <ul className="small">
          {item.flags.map((f) => (
            <li key={f}>{FLAG_TEXT[f]}</li>
          ))}
        </ul>
      )}
      {item.reason && <p className="small muted">{item.reason}</p>}
      {!item.reviewed && !billed && (
        <>
          <form className="row end" onSubmit={(e) => void accept(e)} noValidate>
            <div className="grow">
              <TextField
                label={S.office.note}
                hint={S.office.noteHint}
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
                error={error}
              />
            </div>
            <button type="submit" className="btn primary" disabled={busy} aria-disabled={busy}>
              {S.office.accept}
            </button>
          </form>
          {item.kind !== 'final' && (
            <>
              <button type="button" className="btn link" aria-expanded={fix} onClick={() => setFix(!fix)}>
                {S.office.correct}
              </button>
              {fix && (
                <form className="stack narrow" onSubmit={(e) => void correct(e)} noValidate>
                  <TextField
                    label={S.office.correctValue}
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={value}
                    onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))}
                    error={fixError}
                  />
                  <TextField
                    label={S.office.correctReason}
                    value={reason}
                    maxLength={200}
                    onChange={(e) => setReason(e.target.value)}
                  />
                  <button type="submit" className="btn" disabled={busy} aria-disabled={busy}>
                    {S.office.correctDo}
                  </button>
                </form>
              )}
            </>
          )}
        </>
      )}
    </li>
  );
}

function MissingRow({
  account,
  route,
  meterId,
  onChanged,
}: {
  account: string;
  route: string;
  meterId: number;
  onChanged: () => void;
}) {
  const announce = useAnnounce();
  const [use, setUse] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await staff.post('readings/estimate', {
        meterId,
        reason: 'no_access',
        ...(use !== '' ? { useM3: Number(use) } : {}),
      });
      announce.say(S.reader.estimated);
      onChanged();
    } catch (err) {
      const f = fieldErrors(err);
      setError(f.fields.useM3 || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="row end">
      <span>
        <strong className="mono">{account}</strong> <span className="muted small">{route}</span>
      </span>
      <form className="row end" onSubmit={(e) => void save(e)} noValidate>
        <TextField
          label={S.office.estimateByHand}
          optional
          inputMode="numeric"
          pattern="[0-9]*"
          value={use}
          onChange={(e) => setUse(e.target.value.replace(/\D/g, ''))}
          error={error}
        />
        <button type="submit" className="btn" disabled={busy} aria-disabled={busy}>
          {S.office.missingEstimate}
        </button>
      </form>
    </li>
  );
}

function MakeBills({ queue, onDone }: { queue: ReviewQueue; onDone: () => void }) {
  const announce = useAnnounce();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (queue.billed) {
    return (
      <section className="section stack" aria-labelledby="h-make">
        <h2 id="h-make">{S.office.makeBills}</h2>
        <Alert tone="ok">{S.office.billsAlready}</Alert>
        <p>
          <Link to="/office/bills" className="btn">
            {S.office.seeBills}
          </Link>
        </p>
      </section>
    );
  }
  async function run() {
    setBusy(true);
    setError('');
    try {
      const r = await staff.post<{ bills: number; totalBilled: number }>('bills/run');
      announce.say(S.office.billsMade(r.bills, kes(r.totalBilled)));
      onDone();
    } catch (err) {
      const msg = fieldErrors(err).form || S.errors.generic;
      setError(msg);
      announce.alert(msg);
    } finally {
      setBusy(false);
    }
  }
  const why: string[] = [];
  const unsub = queue.routes.filter((r) => !r.submitted).length;
  if (unsub > 0) why.push(S.office.attention.routes(unsub));
  if (queue.missing.length > 0) why.push(S.reader.submitMissing(queue.missing.length));
  if (queue.openCount > 0)
    why.push(`${queue.openCount} ${queue.openCount === 1 ? 'reading needs' : 'readings need'} a decision.`);
  return (
    <section className="section stack" aria-labelledby="h-make">
      <h2 id="h-make">{S.office.makeBills}</h2>
      <FormError message={error} />
      {!queue.ready && (
        <div className="stack">
          <p>{S.office.notReady}</p>
          <ul>
            {why.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <p>
        <button
          type="button"
          className="btn primary"
          disabled={busy}
          aria-disabled={busy || !queue.ready}
          onClick={() => (queue.ready ? void run() : announce.alert(S.office.notReady))}
        >
          {busy ? S.office.making : S.office.makeBills}
        </button>
      </p>
    </section>
  );
}

// ---- bills -----------------------------------------------------------------------------------------------------------

export function Bills() {
  const b = useResource(() => staff.get<{ run: BillRunView | null; bills: BillView[] }>('bills'), 'bills');
  return (
    <OfficePage title={S.office.billsTitle}>
      {() => (
        <>
          <div className="stack">
            <H1>{S.office.billsTitle}</H1>
            <Async resource={b}>
              {(x) =>
                x.run ? (
                  <p className="lede">
                    {S.office.billsLede(formatPeriod(x.run.period), dateOnly(x.run.billDate))}
                  </p>
                ) : (
                  <p className="lede">{S.office.billsNone}</p>
                )
              }
            </Async>
          </div>
          <Async resource={b}>
            {(x) =>
              x.run ? (
                <>
                  <p>
                    {S.office.runSummary(
                      x.run.bills,
                      x.run.billedM3,
                      kes(x.run.totalBilled),
                      x.run.estimatedM3,
                    )}
                  </p>
                  <Table caption={S.office.billsTitle}>
                    <THead>
                      <Th>{S.office.account}</Th>
                      <Th>{S.office.name}</Th>
                      <Th num>{S.office.billUse}</Th>
                      <Th num>{S.office.billTotal}</Th>
                      <Th num>{S.office.billForward}</Th>
                      <Th num>{S.office.billOwing}</Th>
                      <Th>
                        <span className="vh">{S.office.billNumber}</span>
                      </Th>
                    </THead>
                    <TBody>
                      {x.bills.map((bill) => (
                        <Tr key={bill.id}>
                          <Td label={S.office.account}>
                            <span className="mono">{bill.accountNo}</span>
                            {bill.estimated && (
                              <span className="muted small"> ({S.office.estimatedTag.toLowerCase()})</span>
                            )}
                          </Td>
                          <Td label={S.office.name}>{bill.customerName}</Td>
                          <Td label={S.office.billUse} num>
                            {num(bill.useM3)}
                          </Td>
                          <Td label={S.office.billTotal} num>
                            {kes(bill.total)}
                          </Td>
                          <Td label={S.office.billForward} num>
                            {bill.previousBalance < 0
                              ? `−${num(-bill.previousBalance)}`
                              : num(bill.previousBalance)}
                          </Td>
                          <Td label={S.office.billOwing} num>
                            {kes(bill.remaining)}
                          </Td>
                          <Td label={S.office.billNumber}>
                            <Link to={`/office/bills/${bill.id}`}>
                              {S.customer.view}
                              <span className="vh"> {bill.accountNo}</span>
                            </Link>
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </>
              ) : null
            }
          </Async>
        </>
      )}
    </OfficePage>
  );
}

export function BillPage({ id }: { id: string }) {
  const b = useResource(() => staff.get<BillView>(`bills/${id}`), `bill${id}`);
  const st = useResource(() => staff.get<{ scheme: { name: string } }>('structure'), 'structure');
  return (
    <OfficePage title={S.bill.heading} roles={SEE_ROLES}>
      {() => (
        <div className="stack">
          <div className="row no-print">
            <Link to="/office/bills">{S.app.back}</Link>
            <button type="button" className="btn" onClick={() => window.print()}>
              {S.bill.printBill}
            </button>
          </div>
          <Async resource={b}>
            {(bill) => <Async resource={st}>{(s) => <BillSheet bill={bill} scheme={s.scheme.name} />}</Async>}
          </Async>
        </div>
      )}
    </OfficePage>
  );
}
