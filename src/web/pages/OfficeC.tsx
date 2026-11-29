import { useRef, useState, type FormEvent } from 'react';
import { bandLabel, type Band } from '../../domain/tariff.ts';
import { parseAmountInput } from '../../shared/money.ts';
import { formatPeriod } from '../../shared/time.ts';
import type { AdjustmentView, DisputeView } from '../../server/services/adjustments.ts';
import type { DisconnectionView } from '../../server/services/disconnections.ts';
import type { ExceptionView } from '../../server/services/imports.ts';
import type { FaultView } from '../../server/services/faults.ts';
import type { ClosingSummary } from '../../server/services/periods.ts';
import type { StructureView } from '../../server/services/setup.ts';
import type { LedgerReport } from '../../server/journal.ts';
import { staff } from '../api.ts';
import { dateOnly, dateTime, kes, num } from '../format.ts';
import { Link } from '../router.tsx';
import { S } from '../strings.ts';
import {
  Alert,
  Async,
  Dialog,
  fieldErrors,
  focusFirstInvalid,
  FormError,
  H1,
  SelectField,
  Status,
  statusTone,
  Table,
  TBody,
  Td,
  TextAreaField,
  TextField,
  Th,
  THead,
  Tr,
  useAnnounce,
  useResource,
} from '../ui.tsx';
import { OfficePage } from './OfficeA.tsx';

// ---- to check -------------------------------------------------------------------------------------------------------

export function Check() {
  const ex = useResource(() => staff.get<ExceptionView[]>('exceptions'), 'ex');
  const adj = useResource(() => staff.get<AdjustmentView[]>('adjustments?status=requested'), 'adj');
  const dis = useResource(() => staff.get<DisputeView[]>('disputes'), 'dis');
  const faults = useResource(() => staff.get<FaultView[]>('faults'), 'faults');
  const customers = useResource(
    () => staff.get<{ connectionId: number; accountNo: string }[]>('customers'),
    'cust',
  );
  return (
    <OfficePage title={S.office.checkTitle}>
      {(user) => (
        <>
          <div className="stack">
            <H1>{S.office.checkTitle}</H1>
            <p className="lede">{S.office.checkLede}</p>
          </div>

          <section className="section stack" aria-labelledby="h-ex">
            <h2 id="h-ex">{S.office.exceptionsHead}</h2>
            <Async resource={ex}>
              {(rows) =>
                rows.length === 0 ? (
                  <p className="muted">{S.office.exceptionsNone}</p>
                ) : (
                  <ul className="stack-lg plain">
                    {rows.map((e) => (
                      <ExceptionCard key={e.id} e={e} accounts={customers.data ?? []} onChanged={ex.reload} />
                    ))}
                  </ul>
                )
              }
            </Async>
          </section>

          <section className="section stack" aria-labelledby="h-adj">
            <h2 id="h-adj">{S.office.adjustmentsHead}</h2>
            <Async resource={adj}>
              {(rows) =>
                rows.length === 0 ? (
                  <p className="muted">{S.office.adjustmentsNone}</p>
                ) : (
                  <ul className="stack-lg plain">
                    {rows.map((a) => (
                      <AdjustmentCard
                        key={a.id}
                        a={a}
                        isManager={user.role === 'manager'}
                        myName={user.name}
                        onChanged={adj.reload}
                      />
                    ))}
                  </ul>
                )
              }
            </Async>
          </section>

          <section className="section stack" aria-labelledby="h-dis">
            <h2 id="h-dis">{S.office.disputesHead}</h2>
            <Async resource={dis}>
              {(rows) =>
                rows.length === 0 ? (
                  <p className="muted">{S.office.disputesNone}</p>
                ) : (
                  <ul className="stack-lg plain">
                    {rows.map((d) => (
                      <DisputeCard
                        key={d.id}
                        d={d}
                        onChanged={() => {
                          dis.reload();
                          adj.reload();
                        }}
                      />
                    ))}
                  </ul>
                )
              }
            </Async>
          </section>

          <section className="section stack" aria-labelledby="h-faults">
            <h2 id="h-faults">{S.office.faultsOpenHead}</h2>
            <Async resource={faults}>
              {(rows) =>
                rows.length === 0 ? (
                  <p className="muted">{S.office.faultsNone}</p>
                ) : (
                  <Table caption={S.office.faultsCaption}>
                    <THead>
                      <Th>{S.office.reportKind}</Th>
                      <Th>{S.office.reportZone}</Th>
                      <Th>{S.office.reportDescription}</Th>
                      <Th>{S.office.when}</Th>
                      <Th>
                        <span className="vh">{S.office.faultResolve}</span>
                      </Th>
                    </THead>
                    <TBody>
                      {rows.map((f) => (
                        <FaultRow key={f.id} f={f} onChanged={faults.reload} />
                      ))}
                    </TBody>
                  </Table>
                )
              }
            </Async>
            <ReportFault onSent={faults.reload} />
          </section>
        </>
      )}
    </OfficePage>
  );
}

function ExceptionCard({
  e,
  accounts,
  onChanged,
}: {
  e: ExceptionView;
  accounts: { connectionId: number; accountNo: string }[];
  onChanged: () => void;
}) {
  const announce = useAnnounce();
  const [mode, setMode] = useState<'park' | 'dismiss' | null>(null);
  const [note, setNote] = useState('');
  const [choose, setChoose] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function act(path: string, body: unknown, say: string) {
    setBusy(true);
    setError('');
    try {
      await staff.post(`exceptions/${e.id}/${path}`, body);
      announce.say(say);
      onChanged();
    } catch (err) {
      const f = fieldErrors(err);
      setError(f.fields.note || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="review-card">
      <div className="row between">
        <strong>{S.exceptionKinds[e.kind] ?? e.kind}</strong>
        <span className="num">{e.amount === null ? '' : kes(e.amount)}</span>
      </div>
      <dl className="facts">
        {e.receipt && (
          <div>
            <dt>{S.office.mpesaRef}</dt>
            <dd className="mono">{e.receipt}</dd>
          </div>
        )}
        {e.accountRaw !== null && (
          <div>
            <dt>{S.office.typed}</dt>
            <dd className="mono">{e.accountRaw === '' ? '(blank)' : e.accountRaw}</dd>
          </div>
        )}
        <div>
          <dt>{S.office.when}</dt>
          <dd>{dateTime(e.createdAt)}</dd>
        </div>
      </dl>
      <p>{e.detail}</p>
      <p className="small muted">{S.office.nextSteps[e.kind]}</p>
      {error && <p className="error">{error}</p>}
      {e.kind === 'unmatched_account' && (
        <div className="stack">
          {e.suggestions.length > 0 ? (
            <>
              <p className="small">{S.office.suggestions}</p>
              <ul className="stack plain">
                {e.suggestions.map((s) => (
                  <li key={s.connectionId} className="row">
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => void act('resolve', { connectionId: s.connectionId }, 'Applied')}
                    >
                      {S.office.apply(s.account)}
                    </button>
                    <span className="small muted">
                      {s.landmark} · {S.suggestionReasons[s.reason] ?? s.reason}
                      {s.ambiguous ? ' · more than one is as close' : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="small">{S.office.suggestionsNone}</p>
          )}
          <div className="row end">
            <SelectField
              label={S.office.chooseAccount}
              value={choose}
              onChange={(ev) => setChoose(ev.target.value)}
            >
              <option value="">–</option>
              {accounts.map((a) => (
                <option key={a.connectionId} value={a.connectionId}>
                  {a.accountNo}
                </option>
              ))}
            </SelectField>
            <button
              type="button"
              className="btn"
              disabled={busy || !choose}
              onClick={() => void act('resolve', { connectionId: Number(choose) }, 'Applied')}
            >
              {S.office.apply(accounts.find((a) => String(a.connectionId) === choose)?.accountNo ?? '')}
            </button>
          </div>
        </div>
      )}
      <div className="row">
        {e.kind === 'unmatched_account' ? (
          <button type="button" className="btn quiet" onClick={() => setMode('park')}>
            {S.office.park}
          </button>
        ) : (
          <button type="button" className="btn quiet" onClick={() => setMode('dismiss')}>
            {S.office.dismiss}
          </button>
        )}
      </div>
      <Dialog
        open={mode !== null}
        onClose={() => setMode(null)}
        title={mode === 'park' ? S.office.park : S.office.dismiss}
      >
        <TextField
          label={mode === 'park' ? S.office.parkNote : S.office.dismissNote}
          value={note}
          maxLength={200}
          onChange={(ev) => setNote(ev.target.value)}
          error={error}
        />
        <div className="dialog-actions">
          <button type="button" className="btn quiet" onClick={() => setMode(null)}>
            {S.app.cancel}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void act(mode ?? 'dismiss', { note }, mode === 'park' ? 'Parked' : 'Dismissed')}
          >
            {mode === 'park' ? S.office.park : S.office.dismiss}
          </button>
        </div>
      </Dialog>
    </li>
  );
}

function AdjustmentCard({
  a,
  isManager,
  myName,
  onChanged,
}: {
  a: AdjustmentView;
  isManager: boolean;
  myName: string;
  onChanged: () => void;
}) {
  const announce = useAnnounce();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const own = a.requestedBy === myName;
  async function decide(decision: 'approve' | 'reject') {
    setBusy(true);
    setError('');
    try {
      await staff.post(`adjustments/${a.id}/decision`, { decision, note });
      announce.say(S.status[decision === 'approve' ? 'approved' : 'rejected'] ?? '');
      onChanged();
    } catch (err) {
      const f = fieldErrors(err);
      setError(f.fields.note || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="review-card">
      <div className="row between">
        <span>
          <strong className="mono">{a.accountNo}</strong> ·{' '}
          {a.direction === 'credit' ? S.office.credit : S.office.charge} · {S.office.kinds[a.kind] ?? a.kind}
        </span>
        <strong className="num">{kes(a.amount)}</strong>
      </div>
      <p>{a.reason}</p>
      <p className="small muted">
        {S.office.requestedBy}: {a.requestedBy}, {dateTime(a.requestedAt)}
        {a.billPeriod && ` · ${formatPeriod(a.billPeriod)}`}
      </p>
      {isManager ? (
        own ? (
          <p className="hint">{S.office.ownRequest}</p>
        ) : (
          <div className="row end">
            <div className="grow">
              <TextField
                label={S.office.decisionNote}
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
                error={error}
              />
            </div>
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void decide('approve')}
            >
              {S.office.approve}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void decide('reject')}>
              {S.office.reject}
            </button>
          </div>
        )
      ) : (
        <p className="hint">{S.office.managerOnly}</p>
      )}
    </li>
  );
}

function DisputeCard({ d, onChanged }: { d: DisputeView; onChanged: () => void }) {
  const announce = useAnnounce();
  const [note, setNote] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function resolve(outcome: 'no_change' | 'credit') {
    setBusy(true);
    setError('');
    try {
      await staff.post(`disputes/${d.id}/resolve`, {
        outcome,
        note,
        ...(outcome === 'credit' ? { amount: parseAmountInput(amount) ?? NaN } : {}),
      });
      announce.say(S.office.decisionDone);
      onChanged();
    } catch (err) {
      const f = fieldErrors(err);
      setError(f.fields.note || f.fields.amount || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="review-card">
      <div className="row between">
        <span>
          <strong className="mono">{d.accountNo}</strong> · {formatPeriod(d.billPeriod)}
        </span>
        <strong className="num">{kes(d.billTotal)}</strong>
      </div>
      <p>{d.note}</p>
      <p className="small muted">
        {S.office.openedBy[d.openedBy]}, {dateTime(d.openedAt)} ·{' '}
        <Link to={`/office/bills/${d.billId}`}>{S.customer.view}</Link>
      </p>
      <TextAreaField
        label={S.office.resolveNote}
        rows={2}
        maxLength={300}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        error={error}
      />
      <div className="row end">
        <TextField
          label={S.office.resolveAmount}
          inputMode="numeric"
          autoComplete="off"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <button type="button" className="btn" disabled={busy} onClick={() => void resolve('credit')}>
          {S.office.resolveCredit}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void resolve('no_change')}>
          {S.office.resolveNoChange}
        </button>
      </div>
    </li>
  );
}

function FaultRow({ f, onChanged }: { f: FaultView; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  async function resolve() {
    try {
      await staff.post(`faults/${f.id}/resolve`, { resolution: note });
      setOpen(false);
      onChanged();
    } catch (err) {
      setError(fieldErrors(err).fields.resolution || fieldErrors(err).form || S.errors.generic);
    }
  }
  return (
    <Tr>
      <Td label={S.office.reportKind}>{S.faultKinds[f.kind] ?? f.kind}</Td>
      <Td label={S.office.reportZone}>{f.zone ?? f.accountNo ?? '–'}</Td>
      <Td label={S.office.reportDescription}>{f.description}</Td>
      <Td label={S.office.when}>{dateTime(f.reportedAt)}</Td>
      <Td label={S.office.faultResolve}>
        <button type="button" className="btn link" onClick={() => setOpen(true)}>
          {S.office.faultResolve}
          <span className="vh"> {f.description}</span>
        </button>
        <Dialog open={open} onClose={() => setOpen(false)} title={S.office.faultResolve}>
          <TextField
            label={S.office.faultNote}
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            error={error}
          />
          <div className="dialog-actions">
            <button type="button" className="btn quiet" onClick={() => setOpen(false)}>
              {S.app.cancel}
            </button>
            <button type="button" className="btn primary" onClick={() => void resolve()}>
              {S.office.faultResolve}
            </button>
          </div>
        </Dialog>
      </Td>
    </Tr>
  );
}

function ReportFault({ onSent }: { onSent: () => void }) {
  const announce = useAnnounce();
  const zones = useResource(() => staff.get<StructureView>('structure'), 'zones');
  const [kind, setKind] = useState('leak');
  const [zoneId, setZoneId] = useState('1');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await staff.post('faults', { kind, zoneId: Number(zoneId), description });
      setDescription('');
      announce.say(S.office.reported);
      onSent();
    } catch (err) {
      const f = fieldErrors(err);
      setError(f.fields.description || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="stack narrow" onSubmit={(e) => void send(e)} noValidate>
      <h3>{S.office.reportHead}</h3>
      <SelectField label={S.office.reportKind} value={kind} onChange={(e) => setKind(e.target.value)}>
        {Object.entries(S.faultKinds).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </SelectField>
      <SelectField label={S.office.reportZone} value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
        {(zones.data?.zones ?? []).map((z) => (
          <option key={z.id} value={z.id}>
            {z.name}
          </option>
        ))}
      </SelectField>
      <TextAreaField
        label={S.office.reportDescription}
        rows={2}
        maxLength={300}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        error={error}
      />
      <button type="submit" className="btn" disabled={busy} aria-disabled={busy}>
        {S.office.reportDo}
      </button>
    </form>
  );
}

// ---- disconnections --------------------------------------------------------------------------------------------------

export function Disconnections() {
  const v = useResource(() => staff.get<DisconnectionView>('disconnections'), 'disc');
  const reminders = useResource(() => staff.get<Reminder[]>('reminders'), 'reminders');
  return (
    <OfficePage title={S.office.disconnectTitle}>
      {(user) => (
        <>
          <div className="stack">
            <H1>{S.office.disconnectTitle}</H1>
            <Async resource={v}>
              {(x) => (
                <p className="lede">{S.office.disconnectLede(x.rule.graceDays, kes(x.rule.threshold))}</p>
              )}
            </Async>
          </div>
          <Async resource={v}>
            {(x) => (
              <>
                <section className="section stack" aria-labelledby="h-cand">
                  <h2 id="h-cand">{S.office.candidatesHead}</h2>
                  {x.excludedForDispute > 0 && (
                    <p className="hint">{S.office.excludedDispute(x.excludedForDispute)}</p>
                  )}
                  {x.candidates.length === 0 ? (
                    <p className="muted">{S.office.candidatesNone}</p>
                  ) : (
                    <>
                      <p className="small muted">{S.office.feeNote(kes(x.rule.reconnectionFee))}</p>
                      <ul className="stack-lg plain">
                        {x.candidates.map((c) => (
                          <CandidateCard
                            key={c.connectionId}
                            c={c}
                            isManager={user.role === 'manager'}
                            onChanged={v.reload}
                          />
                        ))}
                      </ul>
                    </>
                  )}
                </section>

                <section className="section stack" aria-labelledby="h-def">
                  <h2 id="h-def">{S.office.deferredHead}</h2>
                  {x.deferred.length === 0 ? (
                    <p className="muted">{S.office.deferredNone}</p>
                  ) : (
                    <Table caption={S.office.deferredHead}>
                      <THead>
                        <Th>{S.office.account}</Th>
                        <Th>{S.office.until}</Th>
                        <Th>{S.office.note}</Th>
                      </THead>
                      <TBody>
                        {x.deferred.map((d) => (
                          <Tr key={d.connectionId}>
                            <Td label={S.office.account}>
                              <span className="mono">{d.accountNo}</span>
                            </Td>
                            <Td label={S.office.until}>{dateOnly(d.until)}</Td>
                            <Td label={S.office.note}>{d.note}</Td>
                          </Tr>
                        ))}
                      </TBody>
                    </Table>
                  )}
                </section>

                <section className="section stack" aria-labelledby="h-wait">
                  <h2 id="h-wait">{S.office.waitingHead}</h2>
                  {x.waitingForPayment.length === 0 ? (
                    <p className="muted">{S.office.waitingNone}</p>
                  ) : (
                    <Table caption={S.office.waitingHead}>
                      <THead>
                        <Th>{S.office.account}</Th>
                        <Th>{S.office.name}</Th>
                        <Th num>{S.office.toPay}</Th>
                        <Th>{S.office.since}</Th>
                      </THead>
                      <TBody>
                        {x.waitingForPayment.map((w) => (
                          <Tr key={w.connectionId}>
                            <Td label={S.office.account}>
                              <span className="mono">{w.accountNo}</span>
                            </Td>
                            <Td label={S.office.name}>{w.name}</Td>
                            <Td label={S.office.toPay} num>
                              {kes(w.toPay)}
                            </Td>
                            <Td label={S.office.since}>{dateTime(w.disconnectedAt)}</Td>
                          </Tr>
                        ))}
                      </TBody>
                    </Table>
                  )}
                </section>

                <section className="section stack" aria-labelledby="h-remind">
                  <h2 id="h-remind">{S.office.remindersHead}</h2>
                  <p className="prose muted">{S.office.remindersBody}</p>
                  <Async resource={reminders}>
                    {(rows) =>
                      rows.length === 0 ? (
                        <p className="muted">{S.office.remindersNone}</p>
                      ) : (
                        <Table caption={S.office.remindersCaption}>
                          <THead>
                            <Th>{S.office.account}</Th>
                            <Th>{S.office.name}</Th>
                            <Th num>{S.office.overdue}</Th>
                            <Th>
                              <span className="vh">{S.office.remindCopy}</span>
                            </Th>
                          </THead>
                          <TBody>
                            {rows.map((r) => (
                              <ReminderRow key={r.connectionId} r={r} />
                            ))}
                          </TBody>
                        </Table>
                      )
                    }
                  </Async>
                </section>

                <section className="section stack" aria-labelledby="h-ready">
                  <h2 id="h-ready">{S.office.readyHead}</h2>
                  {x.readyToReconnect.length === 0 ? (
                    <p className="muted">{S.office.readyNone}</p>
                  ) : (
                    <ul className="stack-lg plain">
                      {x.readyToReconnect.map((r) => (
                        <ReconnectCard
                          key={r.connectionId}
                          r={r}
                          isManager={user.role === 'manager'}
                          onChanged={v.reload}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}
          </Async>
        </>
      )}
    </OfficePage>
  );
}

interface Reminder {
  connectionId: number;
  accountNo: string;
  name: string;
  overdue: number;
  text: string;
}

function ReminderRow({ r }: { r: Reminder }) {
  const announce = useAnnounce();
  const [copied, setCopied] = useState(false);
  return (
    <Tr>
      <Td label={S.office.account}>
        <span className="mono">{r.accountNo}</span>
      </Td>
      <Td label={S.office.name}>{r.name}</Td>
      <Td label={S.office.overdue} num>
        {kes(r.overdue)}
      </Td>
      <Td label={S.office.remindCopy}>
        <button
          type="button"
          className="btn link"
          onClick={() => {
            void navigator.clipboard?.writeText(r.text).then(() => {
              setCopied(true);
              announce.say(S.office.remindCopied);
            });
          }}
        >
          {copied ? S.office.remindCopied : S.office.remindCopy}
          <span className="vh"> {r.accountNo}</span>
        </button>
      </Td>
    </Tr>
  );
}

function CandidateCard({
  c,
  isManager,
  onChanged,
}: {
  c: DisconnectionView['candidates'][number];
  isManager: boolean;
  onChanged: () => void;
}) {
  const announce = useAnnounce();
  const [note, setNote] = useState('');
  const [days, setDays] = useState('14');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function act(path: 'approve' | 'defer') {
    setBusy(true);
    setError('');
    try {
      await staff.post(
        `disconnections/${c.connectionId}/${path}`,
        path === 'defer' ? { days: Number(days), note } : { note },
      );
      announce.say(S.office.decisionDone);
      onChanged();
    } catch (err) {
      const f = fieldErrors(err);
      setError(f.fields.note || f.fields.days || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="review-card">
      <div className="row between">
        <span>
          <strong className="mono">{c.accountNo}</strong> · {c.name}
        </span>
        <strong className="num">{kes(c.balance)}</strong>
      </div>
      <dl className="facts">
        <div>
          <dt>{S.office.plot}</dt>
          <dd>{c.landmark}</dd>
        </div>
        <div>
          <dt>{S.office.overdue}</dt>
          <dd className="num">{kes(c.overdue)}</dd>
        </div>
        <div>
          <dt>{S.office.oldest}</dt>
          <dd className="num">{num(c.oldestDaysOverdue)}</dd>
        </div>
      </dl>
      {isManager ? (
        <div className="stack">
          <TextField
            label={S.office.decisionNote}
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            error={error}
          />
          <div className="row end">
            <button type="button" className="btn danger" disabled={busy} onClick={() => void act('approve')}>
              {S.office.approveDisconnect}
            </button>
            <TextField
              label={S.office.deferDays}
              inputMode="numeric"
              value={days}
              onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))}
            />
            <button type="button" className="btn" disabled={busy} onClick={() => void act('defer')}>
              {S.office.deferDisconnect}
            </button>
          </div>
        </div>
      ) : (
        <p className="hint">{S.office.managerOnly}</p>
      )}
    </li>
  );
}

function ReconnectCard({
  r,
  isManager,
  onChanged,
}: {
  r: DisconnectionView['readyToReconnect'][number];
  isManager: boolean;
  onChanged: () => void;
}) {
  const announce = useAnnounce();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  async function go() {
    try {
      await staff.post(`disconnections/${r.connectionId}/reconnect`, { note });
      announce.say(S.office.decisionDone);
      onChanged();
    } catch (err) {
      setError(fieldErrors(err).fields.note || fieldErrors(err).form || S.errors.generic);
    }
  }
  return (
    <li className="review-card">
      <div className="row between">
        <span>
          <strong className="mono">{r.accountNo}</strong> · {r.name}
        </span>
        <span className="muted small">
          {S.office.since} {dateTime(r.disconnectedAt)}
        </span>
      </div>
      {isManager ? (
        <div className="row end">
          <div className="grow">
            <TextField
              label={S.office.reconnectNote}
              value={note}
              maxLength={200}
              onChange={(e) => setNote(e.target.value)}
              error={error}
            />
          </div>
          <button type="button" className="btn primary" onClick={() => void go()}>
            {S.office.reconnect}
          </button>
        </div>
      ) : (
        <p className="hint">{S.office.managerOnly}</p>
      )}
    </li>
  );
}

// ---- month and set-up ---------------------------------------------------------------------------------------------------

export function Month() {
  const c = useResource(() => staff.get<ClosingSummary>('period'), 'period');
  const s = useResource(() => staff.get<StructureView>('structure'), 'structure');
  return (
    <OfficePage title={S.office.monthTitle}>
      {(user) => (
        <>
          <H1>{S.office.monthTitle}</H1>
          <Async resource={c}>
            {(x) => (
              <CloseMonth
                summary={x}
                isManager={user.role === 'manager'}
                onClosed={() => {
                  c.reload();
                  s.reload();
                }}
              />
            )}
          </Async>
          <Async resource={s}>
            {(x) => (
              <>
                <TariffView s={x} />
                {user.role === 'manager' && <TariffForm s={x} onSaved={s.reload} />}
                <section className="section stack" aria-labelledby="h-struct">
                  <h2 id="h-struct">{S.office.structureHead}</h2>
                  <Table caption={S.office.structureCaption}>
                    <THead>
                      <Th>{S.office.routeName}</Th>
                      <Th>Zone</Th>
                      <Th num>{S.office.connections}</Th>
                    </THead>
                    <TBody>
                      {x.routes.map((r) => (
                        <Tr key={r.id}>
                          <Td label={S.office.routeName}>{r.name}</Td>
                          <Td label="Zone">{r.zone}</Td>
                          <Td label={S.office.connections} num>
                            {r.connections}
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </section>
              </>
            )}
          </Async>
        </>
      )}
    </OfficePage>
  );
}

function CloseMonth({
  summary,
  isManager,
  onClosed,
}: {
  summary: ClosingSummary;
  isManager: boolean;
  onClosed: () => void;
}) {
  const announce = useAnnounce();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const f = summary.figures;
  async function close() {
    setBusy(true);
    setError('');
    try {
      const r = await staff.post<{ closed: string; opened: string }>('period/close');
      const msg = S.office.closeDone(formatPeriod(r.closed), formatPeriod(r.opened));
      setDone(msg);
      setConfirm(false);
      announce.say(msg);
      onClosed();
    } catch (err) {
      setConfirm(false);
      setError(fieldErrors(err).form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="section stack" aria-labelledby="h-close">
      <h2 id="h-close">{S.office.closeHead}</h2>
      <p className="prose">{S.office.closeBody}</p>
      <dl className="figures">
        <div>
          <dt>{S.office.month}</dt>
          <dd>{formatPeriod(f.period)}</dd>
        </div>
        <div>
          <dt>{S.office.billed}</dt>
          <dd className="num">{kes(f.billed)}</dd>
        </div>
        <div>
          <dt>{S.office.collected}</dt>
          <dd className="num">{kes(f.collected)}</dd>
        </div>
      </dl>
      {summary.blockers.length > 0 && (
        <Alert tone="danger" title={S.office.blockers}>
          <ul>
            {summary.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </Alert>
      )}
      {summary.warnings.length > 0 && (
        <Alert tone="warn" title={S.office.warnings}>
          <ul>
            {summary.warnings.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </Alert>
      )}
      <FormError message={error} />
      {done && <Alert tone="ok">{done}</Alert>}
      {isManager ? (
        <p>
          <button
            type="button"
            className="btn danger"
            disabled={!summary.canClose || busy}
            aria-disabled={!summary.canClose || busy}
            onClick={() => setConfirm(true)}
          >
            {S.office.closeDo}
          </button>
        </p>
      ) : (
        <p className="hint">{S.office.managerOnly}</p>
      )}
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={S.office.closeConfirm(formatPeriod(f.period))}
      >
        <p>{S.office.closeConfirmBody}</p>
        <div className="dialog-actions">
          <button type="button" className="btn quiet" onClick={() => setConfirm(false)}>
            {S.app.cancel}
          </button>
          <button type="button" className="btn danger" disabled={busy} onClick={() => void close()}>
            {S.office.closeDo}
          </button>
        </div>
      </Dialog>
    </section>
  );
}

function TariffView({ s }: { s: StructureView }) {
  let floor = 0;
  return (
    <section className="section stack" aria-labelledby="h-tariff">
      <h2 id="h-tariff">{S.office.tariffHead}</h2>
      <Alert tone="info">{S.office.tariffNote}</Alert>
      <p className="muted">
        {s.tariff.row.name}. {S.office.tariffEffective(formatPeriod(s.tariff.row.effective_period))}.
      </p>
      <Table caption={S.office.tariffHead}>
        <THead>
          <Th>{S.office.tariffBand}</Th>
          <Th num>{S.office.tariffRate}</Th>
        </THead>
        <TBody>
          <Tr>
            <Td label={S.office.tariffBand}>{S.office.tariffStanding}</Td>
            <Td label={S.office.tariffRate} num>
              {kes(s.tariff.tariff.standing)}
            </Td>
          </Tr>
          {s.tariff.tariff.bands.map((b, i) => {
            const label = bandLabel({ seq: i + 1, fromM3: floor + 1, toM3: b.upTo });
            floor = b.upTo ?? floor;
            return (
              <Tr key={i}>
                <Td label={S.office.tariffBand}>{label}</Td>
                <Td label={S.office.tariffRate} num>
                  {kes(b.rate)}
                </Td>
              </Tr>
            );
          })}
        </TBody>
      </Table>
      <dl className="figures">
        <div>
          <dt>{S.office.tariffFee}</dt>
          <dd className="num">{kes(s.tariff.row.reconnection_fee)}</dd>
        </div>
        <div>
          <dt>{S.office.tariffDue}</dt>
          <dd className="num">{s.tariff.row.due_days}</dd>
        </div>
        <div>
          <dt>{S.office.tariffGrace}</dt>
          <dd className="num">{s.tariff.row.grace_days}</dd>
        </div>
        <div>
          <dt>{S.office.tariffThreshold}</dt>
          <dd className="num">{kes(s.tariff.row.disconnect_threshold)}</dd>
        </div>
      </dl>
    </section>
  );
}

function TariffForm({ s, onSaved }: { s: StructureView; onSaved: () => void }) {
  const announce = useAnnounce();
  const ref = useRef<HTMLFormElement>(null);
  const t = s.tariff;
  const [name, setName] = useState('');
  const [standing, setStanding] = useState(String(t.tariff.standing));
  const [fee, setFee] = useState(String(t.row.reconnection_fee));
  const [dueDays, setDueDays] = useState(String(t.row.due_days));
  const [grace, setGrace] = useState(String(t.row.grace_days));
  const [threshold, setThreshold] = useState(String(t.row.disconnect_threshold));
  const [bands, setBands] = useState<{ upTo: string; rate: string }[]>(
    t.tariff.bands.map((b) => ({ upTo: b.upTo === null ? '' : String(b.upTo), rate: String(b.rate) })),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setForm('');
    setDone('');
    const body = {
      name,
      standing: Number(standing),
      reconnectionFee: Number(fee),
      dueDays: Number(dueDays),
      graceDays: Number(grace),
      disconnectThreshold: Number(threshold),
      bands: bands.map<Band>((b, i) => ({
        upTo: i === bands.length - 1 || b.upTo === '' ? null : Number(b.upTo),
        rate: Number(b.rate),
      })),
    };
    try {
      const r = await staff.put<{ effectivePeriod: string }>('tariff', body);
      const msg = S.office.tariffDone(formatPeriod(r.effectivePeriod));
      setDone(msg);
      announce.say(msg);
      onSaved();
    } catch (err) {
      const f = fieldErrors(err);
      setErrors(f.fields);
      setForm(f.form);
      focusFirstInvalid(ref.current);
    } finally {
      setBusy(false);
    }
  }
  const numeric = (v: string, set: (s: string) => void) => (e: { target: { value: string } }) =>
    set(e.target.value.replace(/\D/g, ''));
  return (
    <section className="section stack" aria-labelledby="h-tedit">
      <h2 id="h-tedit">{S.office.tariffEditHead}</h2>
      <p className="prose muted">{S.office.tariffEditBody}</p>
      <form ref={ref} className="stack narrow" onSubmit={(e) => void save(e)} noValidate>
        <FormError message={form} />
        {errors.bands && <p className="error">{errors.bands}</p>}
        <TextField
          label={S.office.tariffName}
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
        />
        <TextField
          label={S.office.tariffStanding}
          inputMode="numeric"
          value={standing}
          onChange={numeric(standing, setStanding)}
          error={errors.standing}
        />
        {bands.map((b, i) => (
          <fieldset key={i}>
            <legend>
              {S.office.tariffBand} {i + 1}
            </legend>
            <div className="form-grid">
              {i < bands.length - 1 ? (
                <TextField
                  label={S.office.tariffUpTo}
                  inputMode="numeric"
                  value={b.upTo}
                  onChange={(e) =>
                    setBands(
                      bands.map((x, j) => (j === i ? { ...x, upTo: e.target.value.replace(/\D/g, '') } : x)),
                    )
                  }
                />
              ) : (
                <p className="muted">{S.office.tariffOpen}</p>
              )}
              <TextField
                label={S.office.tariffRate}
                inputMode="numeric"
                value={b.rate}
                onChange={(e) =>
                  setBands(
                    bands.map((x, j) => (j === i ? { ...x, rate: e.target.value.replace(/\D/g, '') } : x)),
                  )
                }
              />
            </div>
          </fieldset>
        ))}
        <div className="row">
          {bands.length < 6 && (
            <button
              type="button"
              className="btn quiet"
              onClick={() =>
                setBands([
                  ...bands.slice(0, -1),
                  { upTo: '', rate: bands.at(-1)?.rate ?? '0' },
                  bands.at(-1) ?? { upTo: '', rate: '0' },
                ])
              }
            >
              {S.office.tariffAddBand}
            </button>
          )}
          {bands.length > 1 && (
            <button type="button" className="btn quiet" onClick={() => setBands(bands.slice(0, -1))}>
              {S.office.tariffRemoveBand}
            </button>
          )}
        </div>
        <TextField
          label={S.office.tariffFee}
          inputMode="numeric"
          value={fee}
          onChange={numeric(fee, setFee)}
          error={errors.reconnectionFee}
        />
        <TextField
          label={S.office.tariffDue}
          inputMode="numeric"
          value={dueDays}
          onChange={numeric(dueDays, setDueDays)}
          error={errors.dueDays}
        />
        <TextField
          label={S.office.tariffGrace}
          inputMode="numeric"
          value={grace}
          onChange={numeric(grace, setGrace)}
          error={errors.graceDays}
        />
        <TextField
          label={S.office.tariffThreshold}
          inputMode="numeric"
          value={threshold}
          onChange={numeric(threshold, setThreshold)}
          error={errors.disconnectThreshold}
        />
        <button type="submit" className="btn" disabled={busy} aria-disabled={busy}>
          {S.office.tariffDo}
        </button>
        {done && <p role="status">{done}</p>}
      </form>
    </section>
  );
}

// ---- activity -------------------------------------------------------------------------------------------------------------

export function Activity() {
  const a = useResource(
    () =>
      staff.get<{
        intact: boolean;
        items: {
          id: number;
          at: number;
          actor_name: string;
          action: string;
          entity_type: string;
          entity_id: number | null;
          detail: string;
        }[];
      }>('audit?limit=60'),
    'audit',
  );
  const l = useResource(() => staff.get<LedgerReport>('ledger/verify'), 'ledger');
  return (
    <OfficePage title={S.office.activityTitle} roles={['manager']}>
      {() => (
        <>
          <div className="stack">
            <H1>{S.office.activityTitle}</H1>
            <p className="lede">{S.office.activityLede}</p>
          </div>
          <section className="section stack" aria-labelledby="h-books">
            <h2 id="h-books">{S.office.ledgerHead}</h2>
            <Async resource={l}>
              {(x) => (
                <>
                  <p>
                    {x.balanced &&
                    x.receivableMatchesAccounts &&
                    x.salesMatchBills &&
                    x.cashMatchesPayments &&
                    x.suspenseMatchesUnidentified &&
                    x.billLinesMatchBills
                      ? S.office.booksOk
                      : S.office.booksBad}
                  </p>
                  <Table caption={S.office.ledgerCaption}>
                    <THead>
                      <Th>{S.office.accountCol}</Th>
                      <Th num>{S.office.balanceCol}</Th>
                    </THead>
                    <TBody>
                      {x.accounts.map((acc) => (
                        <Tr key={acc.code}>
                          <Td label={S.office.accountCol}>
                            <span className="mono">{acc.code}</span> {acc.name}
                          </Td>
                          <Td label={S.office.balanceCol} num>
                            {kes(acc.balance)}
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </>
              )}
            </Async>
          </section>
          <section className="section stack" aria-labelledby="h-log">
            <h2 id="h-log">{S.office.activityCaption}</h2>
            <Async resource={a}>
              {(x) => (
                <>
                  <Alert tone={x.intact ? 'ok' : 'danger'}>
                    {x.intact ? S.office.chainOk : S.office.chainBad}
                  </Alert>
                  <Table caption={S.office.activityCaption}>
                    <THead>
                      <Th>{S.office.time}</Th>
                      <Th>{S.office.who}</Th>
                      <Th>{S.office.what}</Th>
                    </THead>
                    <TBody>
                      {x.items.map((i) => (
                        <Tr key={i.id}>
                          <Td label={S.office.time}>{dateTime(i.at)}</Td>
                          <Td label={S.office.who}>{i.actor_name}</Td>
                          <Td label={S.office.what}>
                            <span className="mono">{i.action}</span>{' '}
                            <span className="muted small">
                              {i.entity_type} {i.entity_id ?? ''}
                            </span>
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </>
              )}
            </Async>
          </section>
        </>
      )}
    </OfficePage>
  );
}

export { statusTone, Status };
