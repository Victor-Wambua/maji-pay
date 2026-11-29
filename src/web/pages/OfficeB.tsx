import { useRef, useState, type FormEvent } from 'react';
import { parseAmountInput } from '../../shared/money.ts';
import { sampleStatement } from '../../shared/sampleStatement.ts';
import { formatPeriod } from '../../shared/time.ts';
import type { ReceiptView } from '../../server/services/payments.ts';
import type { CustomerDetail, CustomerRow } from '../../server/services/reports.ts';
import type { ImportSummary } from '../../server/services/imports.ts';
import { staff } from '../api.ts';
import { ReceiptSheet, StatementSheet } from '../components/Sheets.tsx';
import { dateTime, kes, num, receiptNo } from '../format.ts';
import { Link, navigate } from '../router.tsx';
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
import { OFFICE_ROLES, OfficePage } from './OfficeA.tsx';

const balanceText = (n: number): string => (n < 0 ? `${kes(-n)} ${S.office.inCredit}` : kes(n));

// ---- customers --------------------------------------------------------------------------------------------------------

export function Customers() {
  const [q, setQ] = useState('');
  const [owing, setOwing] = useState(false);
  const list = useResource(
    () => staff.get<CustomerRow[]>(`customers?q=${encodeURIComponent(q)}${owing ? '&owing=1' : ''}`),
    `c${q}${owing}`,
  );
  const routes = useResource(
    () => staff.get<{ routes: { id: number; name: string }[] }>('structure'),
    'structure',
  );
  return (
    <OfficePage title={S.office.customersTitle}>
      {() => (
        <>
          <H1>{S.office.customersTitle}</H1>
          <div className="row end filters">
            <div className="grow">
              <TextField
                label={S.office.search}
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                autoComplete="off"
              />
            </div>
            <label className="check inline">
              <input type="checkbox" checked={owing} onChange={(e) => setOwing(e.target.checked)} />
              <span>{S.office.owingOnly}</span>
            </label>
          </div>
          <Async resource={list}>
            {(rows) => (
              <>
                <p className="muted" aria-live="polite">
                  {S.office.results(rows.length)}
                </p>
                {rows.length === 0 ? (
                  <p>{S.office.noResults}</p>
                ) : (
                  <Table caption={S.office.customersTitle}>
                    <THead>
                      <Th>{S.office.account}</Th>
                      <Th>{S.office.name}</Th>
                      <Th>{S.office.plot}</Th>
                      <Th num>{S.office.lastUse}</Th>
                      <Th num>{S.office.balance}</Th>
                      <Th>{S.office.statusCol}</Th>
                    </THead>
                    <TBody>
                      {rows.map((r) => (
                        <Tr key={r.connectionId}>
                          <Td label={S.office.account}>
                            <Link to={`/office/customers/${r.connectionId}`}>
                              <span className="mono">{r.accountNo}</span>
                            </Link>
                          </Td>
                          <Td label={S.office.name}>{r.name}</Td>
                          <Td label={S.office.plot}>
                            {r.landmark} <span className="muted small">({r.route})</span>
                          </Td>
                          <Td label={S.office.lastUse} num>
                            {r.lastUseM3 === null ? '–' : `${num(r.lastUseM3)} m³`}
                          </Td>
                          <Td label={S.office.balance} num>
                            {balanceText(r.balance)}
                          </Td>
                          <Td label={S.office.statusCol}>
                            <Status tone={r.status === 'active' ? 'ok' : 'warn'}>{S.status[r.status]}</Status>
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                )}
              </>
            )}
          </Async>
          <Async resource={routes}>{(s) => <AddCustomer routes={s.routes} onAdded={list.reload} />}</Async>
        </>
      )}
    </OfficePage>
  );
}

function AddCustomer({ routes, onAdded }: { routes: { id: number; name: string }[]; onAdded: () => void }) {
  const announce = useAnnounce();
  const ref = useRef<HTMLFormElement>(null);
  const [f, setF] = useState({
    name: '',
    phone: '',
    routeId: String(routes[0]?.id ?? 1),
    landmark: '',
    meterNo: '',
    openingReading: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setForm('');
    setDone('');
    try {
      const r = await staff.post<{ accountNo: string }>('customers', {
        ...f,
        routeId: Number(f.routeId),
        openingReading: f.openingReading === '' ? NaN : Number(f.openingReading),
      });
      setDone(S.office.added(r.accountNo));
      announce.say(S.office.added(r.accountNo));
      setF({ ...f, name: '', phone: '', landmark: '', meterNo: '', openingReading: '' });
      onAdded();
    } catch (err) {
      const x = fieldErrors(err);
      setErrors(x.fields);
      setForm(x.form);
      focusFirstInvalid(ref.current);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="section stack" aria-labelledby="h-add">
      <h2 id="h-add">{S.office.addHead}</h2>
      <form ref={ref} className="stack narrow" onSubmit={(e) => void save(e)} noValidate>
        <FormError message={form} />
        <TextField
          label={S.office.addName}
          value={f.name}
          onChange={set('name')}
          error={errors.name}
          autoComplete="off"
          maxLength={60}
        />
        <TextField
          label={S.office.addPhone}
          hint={S.office.addPhoneHint}
          type="tel"
          inputMode="tel"
          value={f.phone}
          onChange={set('phone')}
          error={errors.phone}
          autoComplete="off"
        />
        <SelectField
          label={S.office.addRoute}
          value={f.routeId}
          onChange={set('routeId')}
          error={errors.routeId}
        >
          {routes.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </SelectField>
        <TextField
          label={S.office.addPlot}
          value={f.landmark}
          onChange={set('landmark')}
          error={errors.landmark}
          autoComplete="off"
          maxLength={80}
        />
        <TextField
          label={S.office.addMeter}
          value={f.meterNo}
          onChange={set('meterNo')}
          error={errors.meterNo}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={20}
        />
        <TextField
          label={S.office.addOpening}
          inputMode="numeric"
          pattern="[0-9]*"
          value={f.openingReading}
          onChange={(e) => setF({ ...f, openingReading: e.target.value.replace(/\D/g, '') })}
          error={errors.openingReading}
          autoComplete="off"
        />
        <button type="submit" className="btn" disabled={busy} aria-disabled={busy}>
          {S.office.addDo}
        </button>
        {done && <p role="status">{done}</p>}
      </form>
    </section>
  );
}

export function CustomerPage({ id }: { id: string }) {
  const d = useResource(() => staff.get<CustomerDetail>(`customers/${id}`), `cust${id}`);
  return (
    <OfficePage title={S.office.customersTitle}>
      {(user) => (
        <>
          <Link to="/office/customers">{S.app.back}</Link>
          <Async resource={d}>
            {(x) => (
              <>
                <div className="stack">
                  <H1>{S.office.detailTitle(x.accountNo)}</H1>
                  <p className="lede">
                    {x.name} · {x.landmark}
                  </p>
                </div>
                <dl className="figures">
                  <div className="big">
                    <dt>{S.office.balance}</dt>
                    <dd className="num">{balanceText(x.balance)}</dd>
                  </div>
                  <div>
                    <dt>{S.office.statusCol}</dt>
                    <dd>{S.status[x.status]}</dd>
                  </div>
                  <div>
                    <dt>{S.office.routeCol}</dt>
                    <dd className="small">
                      {x.route} ({x.zone})
                    </dd>
                  </div>
                  <div>
                    <dt>{S.office.phoneMasked}</dt>
                    <dd className="small mono">{x.phoneMasked}</dd>
                  </div>
                  <div>
                    <dt>{S.office.meters}</dt>
                    <dd className="small mono">
                      {x.meters.map((m) => `${m.meterNo}${m.current ? '' : ' (retired)'}`).join(', ')}
                    </dd>
                  </div>
                </dl>

                <section className="section stack" aria-labelledby="h-usage">
                  <h2 id="h-usage">{S.office.usageHead}</h2>
                  <Table caption={S.office.usageCaption}>
                    <THead>
                      <Th>{S.office.month}</Th>
                      <Th num>{S.office.billUse}</Th>
                      <Th num>{S.office.billTotal}</Th>
                      <Th>
                        <span className="vh">{S.office.billNumber}</span>
                      </Th>
                    </THead>
                    <TBody>
                      {x.usage.map((u) => (
                        <Tr key={u.billId}>
                          <Td label={S.office.month}>
                            {formatPeriod(u.period)}
                            {u.estimated && (
                              <span className="muted small"> ({S.office.estimatedTag.toLowerCase()})</span>
                            )}
                          </Td>
                          <Td label={S.office.billUse} num>
                            {num(u.useM3)}
                          </Td>
                          <Td label={S.office.billTotal} num>
                            {kes(u.total)}
                          </Td>
                          <Td label={S.office.billNumber}>
                            <Link to={`/office/bills/${u.billId}`}>
                              {S.customer.view}
                              <span className="vh"> {formatPeriod(u.period)}</span>
                            </Link>
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </section>

                <section className="section stack" aria-labelledby="h-state">
                  <h2 id="h-state">{S.office.statementHead}</h2>
                  <Table caption={S.statement.caption}>
                    <THead>
                      <Th>{S.statement.date}</Th>
                      <Th>{S.statement.detail}</Th>
                      <Th num>{S.statement.owed}</Th>
                      <Th num>{S.statement.paid}</Th>
                      <Th num>{S.statement.balance}</Th>
                    </THead>
                    <TBody>
                      {x.statement.map((e, i) => (
                        <Tr key={`${e.at}-${i}`}>
                          <Td label={S.statement.date}>{dateTime(e.at)}</Td>
                          <Td label={S.statement.detail}>
                            {e.receiptNumber ? (
                              <Link to={`/office/receipts/${e.receiptNumber}`}>{e.description}</Link>
                            ) : e.billId ? (
                              <Link to={`/office/bills/${e.billId}`}>{e.description}</Link>
                            ) : (
                              e.description
                            )}
                          </Td>
                          <Td label={S.statement.owed} num>
                            {e.debit ? num(e.debit) : ''}
                          </Td>
                          <Td label={S.statement.paid} num>
                            {e.credit ? num(e.credit) : ''}
                          </Td>
                          <Td label={S.statement.balance} num>
                            {e.balance < 0 ? `−${num(-e.balance)}` : num(e.balance)}
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                  <p>
                    <Link to={`/office/statement/${id}`}>{S.office.openStatement}</Link>
                  </p>
                </section>

                <AdjustForm detail={x} onSent={d.reload} id={Number(id)} />
                {user.role === 'manager' && <DataTools detail={x} id={Number(id)} onChanged={d.reload} />}
              </>
            )}
          </Async>
        </>
      )}
    </OfficePage>
  );
}

function AdjustForm({ detail, id, onSent }: { detail: CustomerDetail; id: number; onSent: () => void }) {
  const announce = useAnnounce();
  const ref = useRef<HTMLFormElement>(null);
  const [direction, setDirection] = useState('credit');
  const [kind, setKind] = useState('correction');
  const [billId, setBillId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const next: Record<string, string> = {};
    const n = parseAmountInput(amount);
    if (n === null) next.amount = 'Enter the amount as whole shillings, for example 150.';
    setErrors(next);
    setForm('');
    setDone(false);
    if (Object.keys(next).length > 0) {
      focusFirstInvalid(ref.current);
      return;
    }
    setBusy(true);
    try {
      await staff.post('adjustments', {
        connectionId: id,
        direction,
        kind: direction === 'charge' ? 'correction' : kind,
        amount: n,
        reason,
        ...(billId ? { billId: Number(billId) } : {}),
      });
      setDone(true);
      setAmount('');
      setReason('');
      announce.say(S.office.adjustDone);
      onSent();
    } catch (err) {
      const x = fieldErrors(err);
      setErrors(x.fields);
      setForm(x.form);
      focusFirstInvalid(ref.current);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="section stack" aria-labelledby="h-adjust">
      <h2 id="h-adjust">{S.office.adjustHead}</h2>
      <p className="prose muted">{S.office.adjustBody}</p>
      <form ref={ref} className="stack narrow" onSubmit={(e) => void send(e)} noValidate>
        <FormError message={form} />
        <SelectField
          label={S.office.adjustDirection}
          value={direction}
          onChange={(e) => setDirection(e.target.value)}
        >
          <option value="credit">{S.office.credit}</option>
          <option value="charge">{S.office.charge}</option>
        </SelectField>
        {direction === 'credit' && (
          <SelectField
            label={S.office.adjustKind}
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            error={errors.kind}
          >
            {Object.entries(S.office.kinds).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </SelectField>
        )}
        <SelectField
          label={S.office.adjustBill}
          value={billId}
          onChange={(e) => setBillId(e.target.value)}
          error={errors.billId}
        >
          <option value="">{S.office.adjustNoBill}</option>
          {detail.usage.map((u) => (
            <option key={u.billId} value={u.billId}>
              {formatPeriod(u.period)} · {kes(u.total)}
            </option>
          ))}
        </SelectField>
        <TextField
          label={S.office.adjustAmount}
          inputMode="numeric"
          autoComplete="off"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          error={errors.amount}
        />
        <TextAreaField
          label={S.office.adjustReason}
          rows={2}
          maxLength={200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          error={errors.reason}
        />
        <button type="submit" className="btn" disabled={busy} aria-disabled={busy}>
          {S.office.adjustDo}
        </button>
        {done && <p role="status">{S.office.adjustDone}</p>}
      </form>
    </section>
  );
}

function DataTools({ detail, id, onChanged }: { detail: CustomerDetail; id: number; onChanged: () => void }) {
  const announce = useAnnounce();
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState('');
  async function exportData() {
    const data = await staff.get<unknown>(`customers/${id}/export`);
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${detail.accountNo}-data.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  async function erase() {
    await staff.post(`customers/${id}/erase`);
    setConfirm(false);
    setMsg(S.office.erased);
    announce.say(S.office.erased);
    onChanged();
  }
  async function closeAccount() {
    try {
      await staff.post(`customers/${id}/close`);
      setMsg(S.office.closed);
      onChanged();
    } catch (err) {
      setMsg(fieldErrors(err).form);
    }
  }
  return (
    <section className="section stack no-print" aria-labelledby="h-tools">
      <h2 id="h-tools">{S.office.exportHead}</h2>
      <div className="row">
        <button type="button" className="btn" onClick={() => void exportData()}>
          {S.office.exportDo}
        </button>
        <button type="button" className="btn danger" onClick={() => setConfirm(true)}>
          {S.office.eraseDo}
        </button>
        <button type="button" className="btn" onClick={() => void closeAccount()}>
          {S.office.closeAccountDo}
        </button>
      </div>
      <p className="small muted">{S.office.closeAccountBody}</p>
      {msg && <p role="status">{msg}</p>}
      <Dialog open={confirm} onClose={() => setConfirm(false)} title={S.office.eraseConfirm}>
        <p>{S.office.eraseBody}</p>
        <div className="dialog-actions">
          <button type="button" className="btn quiet" onClick={() => setConfirm(false)}>
            {S.app.cancel}
          </button>
          <button type="button" className="btn danger" onClick={() => void erase()}>
            {S.office.eraseDo}
          </button>
        </div>
      </Dialog>
    </section>
  );
}

export function StatementPage({ id }: { id: string }) {
  const d = useResource(() => staff.get<CustomerDetail>(`customers/${id}`), `stm${id}`);
  return (
    <OfficePage title={S.statement.title}>
      {() => (
        <div className="stack">
          <div className="row no-print">
            <Link to={`/office/customers/${id}`}>{S.app.back}</Link>
            <button type="button" className="btn" onClick={() => window.print()}>
              {S.app.print}
            </button>
          </div>
          <Async resource={d}>
            {(x) => (
              <StatementSheet
                entries={x.statement}
                account={x.accountNo}
                name={x.name}
                scheme={x.scheme}
                preparedOn={Date.now()}
              />
            )}
          </Async>
        </div>
      )}
    </OfficePage>
  );
}

// ---- payments ---------------------------------------------------------------------------------------------------------

interface PaymentRow {
  id: number;
  channel: string;
  provider: string;
  amount: number;
  mpesa_receipt: string;
  period: string;
  received_at: number;
  account_no: string | null;
  receipt_no: number | null;
  note: string | null;
}

export function Payments() {
  const list = useResource(() => staff.get<PaymentRow[]>('payments'), 'payments');
  const imports = useResource(
    () =>
      staff.get<
        {
          id: number;
          filename: string;
          uploaded_at: number;
          rows_total: number;
          rows_applied: number;
          rows_exception: number;
          rows_duplicate: number;
          uploaded_by_name: string;
        }[]
      >('imports'),
    'imports',
  );
  return (
    <OfficePage title={S.office.paymentsTitle}>
      {() => (
        <>
          <div className="stack">
            <H1>{S.office.paymentsTitle}</H1>
            <p className="lede">{S.office.paymentsLede}</p>
          </div>
          <ImportForm
            onDone={() => {
              list.reload();
              imports.reload();
            }}
          />
          <section className="section stack" aria-labelledby="h-list">
            <h2 id="h-list">{S.office.paymentsTitle}</h2>
            <Async resource={list}>
              {(rows) =>
                rows.length === 0 ? (
                  <p className="muted">{S.office.noResults}</p>
                ) : (
                  <Table caption={S.office.paymentsTitle}>
                    <THead>
                      <Th>{S.office.receiptNo}</Th>
                      <Th>{S.office.when}</Th>
                      <Th>{S.office.account}</Th>
                      <Th num>{S.office.amount}</Th>
                      <Th>{S.office.via}</Th>
                      <Th>{S.office.mpesaRef}</Th>
                    </THead>
                    <TBody>
                      {rows.map((r) => (
                        <Tr key={r.id}>
                          <Td label={S.office.receiptNo}>
                            {r.receipt_no ? (
                              <Link to={`/office/receipts/${r.receipt_no}`}>{receiptNo(r.receipt_no)}</Link>
                            ) : (
                              <Status tone="warn">{S.office.unmatched}</Status>
                            )}
                          </Td>
                          <Td label={S.office.when}>{dateTime(r.received_at)}</Td>
                          <Td label={S.office.account}>
                            <span className="mono">{r.account_no ?? '–'}</span>
                          </Td>
                          <Td label={S.office.amount} num>
                            {kes(r.amount)}
                          </Td>
                          <Td label={S.office.via}>
                            {S.office.channels[r.channel] ?? r.channel}
                            {r.provider === 'simulator' && ' (simulated)'}
                          </Td>
                          <Td label={S.office.mpesaRef}>
                            <span className="mono small">{r.mpesa_receipt}</span>
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                )
              }
            </Async>
          </section>
          <section className="section stack" aria-labelledby="h-imports">
            <h2 id="h-imports">{S.office.importsHead}</h2>
            <Async resource={imports}>
              {(rows) =>
                rows.length === 0 ? (
                  <p className="muted">{S.app.none}</p>
                ) : (
                  <Table caption={S.office.importsCaption}>
                    <THead>
                      <Th>{S.office.importFileCol}</Th>
                      <Th>{S.office.importAt}</Th>
                      <Th num>{S.office.importRowsCol}</Th>
                      <Th num>Applied</Th>
                      <Th num>To check</Th>
                    </THead>
                    <TBody>
                      {rows.map((r) => (
                        <Tr key={r.id}>
                          <Td label={S.office.importFileCol}>{r.filename}</Td>
                          <Td label={S.office.importAt}>{dateTime(r.uploaded_at)}</Td>
                          <Td label={S.office.importRowsCol} num>
                            {r.rows_total}
                          </Td>
                          <Td label="Applied" num>
                            {r.rows_applied}
                          </Td>
                          <Td label="To check" num>
                            {r.rows_exception}
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                )
              }
            </Async>
          </section>
        </>
      )}
    </OfficePage>
  );
}

function ImportForm({ onDone }: { onDone: () => void }) {
  const announce = useAnnounce();
  const [text, setText] = useState('');
  const [filename, setFilename] = useState('statement.csv');
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportSummary | null>(null);
  const [busy, setBusy] = useState(false);
  async function load(file: File | undefined) {
    if (!file) return;
    if (file.size > 1_000_000) {
      setError('The file is larger than 1,000 KB. Split it by month.');
      return;
    }
    setFilename(file.name);
    setText(await file.text());
    setError('');
  }
  async function run(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const r = await staff.post<ImportSummary>('imports', { filename, text });
      setResult(r);
      announce.say(S.office.importDone(r.applied, r.duplicate, r.exception, r.skipped, r.invalid));
      onDone();
    } catch (err) {
      const f = fieldErrors(err);
      setError(f.fields.file || f.form || S.errors.generic);
      announce.alert(f.fields.file || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="section stack" aria-labelledby="h-import">
      <h2 id="h-import">{S.office.importHead}</h2>
      <p className="prose muted">{S.office.importBody}</p>
      <form className="stack" onSubmit={(e) => void run(e)} noValidate>
        <FormError message={error} />
        <div className="field">
          <label htmlFor="stmt-file">{S.office.importFile}</label>
          <input
            id="stmt-file"
            type="file"
            accept=".csv,text/csv,text/plain"
            onChange={(e) => void load(e.target.files?.[0])}
          />
        </div>
        <TextAreaField
          label={S.office.importText}
          hint={S.office.importFormat}
          rows={6}
          className="plain-text mono"
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
        />
        <div className="row">
          <button
            type="button"
            className="btn quiet"
            onClick={() => {
              setText(sampleStatement(Date.now()));
              setFilename('sample-statement.csv');
              setResult(null);
              announce.say(S.office.importSample);
            }}
          >
            {S.office.importSample}
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={busy || text.trim() === ''}
            aria-disabled={busy || text.trim() === ''}
          >
            {busy ? S.office.importing : S.office.importDo}
          </button>
        </div>
      </form>
      {result && (
        <Alert
          tone="ok"
          title={S.office.importDone(
            result.applied,
            result.duplicate,
            result.exception,
            result.skipped,
            result.invalid,
          )}
        >
          {result.exception + result.invalid > 0 && (
            <p>
              <Link to="/office/check" onClick={() => navigate('/office/check')}>
                {S.office.importCheck}
              </Link>
            </p>
          )}
        </Alert>
      )}
    </section>
  );
}

export function ReceiptPage({ n }: { n: string }) {
  const r = useResource(() => staff.get<ReceiptView>(`receipts/${n}`), `rcp${n}`);
  return (
    <OfficePage title={S.receipt.title(receiptNo(Number(n)))} roles={[...OFFICE_ROLES, 'viewer']}>
      {() => (
        <div className="stack">
          <div className="row no-print">
            <Link to="/office/payments">{S.app.back}</Link>
            <button type="button" className="btn" onClick={() => window.print()}>
              {S.receipt.printReceipt}
            </button>
          </div>
          <Async resource={r}>{(v) => <ReceiptSheet view={v} />}</Async>
        </div>
      )}
    </OfficePage>
  );
}

export { statusTone };
