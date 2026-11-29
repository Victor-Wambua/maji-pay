import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { DEMO_CUSTOMER } from '../../shared/demoAccounts.ts';
import { parseAmountInput } from '../../shared/money.ts';
import type { StatementEntry } from '../../server/services/accounts.ts';
import type { BillView } from '../../server/services/billing.ts';
import type { CustomerOverview, RequestView } from '../../server/services/customer.ts';
import type { ReceiptView } from '../../server/services/payments.ts';
import { ApiError, customer } from '../api.ts';
import { Page } from '../components/Frame.tsx';
import { BillSheet, ReceiptSheet, StatementSheet } from '../components/Sheets.tsx';
import { dateOnly, kes, num, receiptNo } from '../format.ts';
import { useRequireCustomer } from '../guards.ts';
import { Link, navigate, useLocation, usePageTitle } from '../router.tsx';
import { runtimeOrMessage, useStartRuntime } from '../runtimeHost.ts';
import { customerSignIn, customerSignOut, useSession } from '../session.ts';
import { S } from '../strings.ts';
import { formatPeriod } from '../../shared/time.ts';
import {
  Alert,
  Async,
  Check,
  fieldErrors,
  focusFirstInvalid,
  FormError,
  H1,
  Loading,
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

/** The phone typed to open the account. Kept in memory only, and never used to fill the sandbox form. */
let sessionPhone = '';
type Method = 'gateway_mock' | 'simulator' | 'gateway_sandbox';
const MOCK_CAP = 1000;
const PHONE_OK = /^(?:\+?254|0)[17]\d{8}$/;

export function CustomerSignIn() {
  const { path } = useLocation();
  usePageTitle(S.customer.signInTitle, path);
  const session = useSession();
  const announce = useAnnounce();
  useStartRuntime();
  const [account, setAccount] = useState('');
  const [phone, setPhone] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session.customer) navigate('/pay/account', true);
  }, [session.customer]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const root = e.currentTarget;
    const next: Record<string, string> = {};
    if (!account.trim()) next.account = 'Enter your account number.';
    if (!PHONE_OK.test(phone.replace(/[\s-]/g, ''))) next.phone = S.customer.phoneInvalid;
    setErrors(next);
    setForm('');
    if (Object.keys(next).length > 0) {
      focusFirstInvalid(root);
      announce.alert(S.errors.fixFields);
      return;
    }
    setBusy(true);
    try {
      const unavailable = await runtimeOrMessage();
      if (unavailable) {
        setForm(unavailable);
        announce.alert(unavailable);
        return;
      }
      sessionPhone = phone;
      await customerSignIn(account, phone);
      navigate('/pay/account');
    } catch (err) {
      const f = fieldErrors(err);
      setErrors(f.fields);
      setForm(f.form);
      announce.alert(f.form || S.errors.fixFields);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page>
      <div className="stack-lg narrow">
        <div className="stack">
          <H1>{S.customer.signInTitle}</H1>
          <p className="lede">{S.customer.signInLede}</p>
        </div>
        {session.notice && <Alert tone="warn">{session.notice}</Alert>}
        <form className="stack" onSubmit={(e) => void submit(e)} noValidate>
          <FormError message={form} />
          <TextField
            label={S.customer.account}
            hint={S.customer.accountHint}
            name="account"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            error={errors.account}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
          />
          <TextField
            label={S.customer.phone}
            hint={S.customer.phoneHint}
            name="phone"
            type="tel"
            inputMode="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            error={errors.phone}
            autoComplete="tel"
            enterKeyHint="go"
          />
          <button type="submit" className="btn primary" disabled={busy} aria-disabled={busy}>
            {busy ? S.customer.opening : S.customer.open}
          </button>
        </form>
        <section className="section stack" aria-labelledby="h-sample">
          <h2 id="h-sample">{S.customer.sampleHead}</h2>
          <p className="prose">{S.customer.sampleBody}</p>
          <p>
            <button
              type="button"
              className="btn quiet"
              onClick={() => {
                setAccount(DEMO_CUSTOMER.account);
                setPhone(DEMO_CUSTOMER.phone);
                setErrors({});
                announce.say(S.customer.sampleUse);
              }}
            >
              {S.customer.sampleUse}
            </button>
          </p>
        </section>
      </div>
    </Page>
  );
}

export function CustomerAccount() {
  const { path } = useLocation();
  usePageTitle(S.customer.title, path);
  const ok = useRequireCustomer();
  const o = useResource(() => customer.get<CustomerOverview>('customer/overview'), `${ok}`);
  if (!ok) return null;
  return (
    <Page>
      <div className="stack-lg">
        <Async resource={o}>{(ov) => <Account ov={ov} reload={o.reload} />}</Async>
      </div>
    </Page>
  );
}

function Account({ ov, reload }: { ov: CustomerOverview; reload: () => void }) {
  const owed = Math.max(0, ov.balance);
  return (
    <>
      <div className="stack">
        <H1>{S.customer.title}</H1>
        <p className="lede">
          <span className="mono">{ov.account.accountNo}</span> · {S.customer.greeting(ov.account.name)} ·{' '}
          {ov.account.landmark}
        </p>
      </div>

      <section className="balance-card" aria-labelledby="h-balance">
        <h2 id="h-balance" className="vh">
          {S.customer.balance}
        </h2>
        {ov.balance > 0 ? (
          <>
            <p className="small muted">{S.customer.balance}</p>
            <p className="balance-figure num">{kes(ov.balance)}</p>
            {ov.overdue > 0 && <p>{S.customer.overdue(kes(ov.overdue))}</p>}
          </>
        ) : ov.credit > 0 ? (
          <>
            <p className="small muted">{S.customer.creditBalance}</p>
            <p className="balance-figure num">{kes(ov.credit)}</p>
          </>
        ) : (
          <p className="balance-figure">{S.customer.nothingOwed}</p>
        )}
      </section>

      {ov.account.disconnected && (
        <Alert tone="warn" title={S.customer.disconnected}>
          <p>{S.customer.toReconnect(kes(ov.toReconnect))}</p>
        </Alert>
      )}

      <PayPanel owed={owed} onChanged={reload} />

      <section className="section stack" aria-labelledby="h-bills">
        <h2 id="h-bills">{S.customer.billsHead}</h2>
        {ov.bills.length === 0 ? (
          <p className="muted">{S.statement.empty}</p>
        ) : (
          <Table caption={S.customer.billsCaption}>
            <THead>
              <Th>{S.customer.month}</Th>
              <Th num>{S.customer.used}</Th>
              <Th num>{S.customer.total}</Th>
              <Th>{S.customer.due}</Th>
              <Th num>{S.customer.unpaid}</Th>
              <Th>
                <span className="vh">{S.customer.view}</span>
              </Th>
            </THead>
            <TBody>
              {ov.bills.map((b) => (
                <Tr key={b.id}>
                  <Td label={S.customer.month}>
                    {formatPeriod(b.period)}
                    {b.estimated && (
                      <span className="muted small"> ({S.office.estimatedTag.toLowerCase()})</span>
                    )}
                  </Td>
                  <Td label={S.customer.used} num>
                    {num(b.useM3)}
                  </Td>
                  <Td label={S.customer.total} num>
                    {kes(b.total)}
                  </Td>
                  <Td label={S.customer.due}>{dateOnly(b.dueDate)}</Td>
                  <Td label={S.customer.unpaid} num>
                    {b.remaining > 0 ? kes(b.remaining) : '–'}
                  </Td>
                  <Td label={S.customer.view}>
                    <Link to={`/pay/bill/${b.id}`}>
                      {S.customer.view}
                      <span className="vh"> {formatPeriod(b.period)}</span>
                    </Link>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <p>
          <Link to="/pay/statement">{S.customer.statementOpen}</Link>
        </p>
      </section>

      <section className="section stack" aria-labelledby="h-receipts">
        <h2 id="h-receipts">{S.customer.receiptsHead}</h2>
        {ov.payments.length === 0 ? (
          <p className="muted">{S.customer.receiptsNone}</p>
        ) : (
          <ul className="plain stack">
            {ov.payments.map((p) => (
              <li key={p.receiptNumber} className="row">
                <Link to={`/pay/receipt/${p.receiptNumber}`}>{receiptNo(p.receiptNumber)}</Link>
                <span className="num">{kes(p.amount)}</span>
                <span className="muted small">
                  {dateOnly(new Date(p.at + 3 * 3_600_000).toISOString().slice(0, 10))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <FaultForm />

      <p>
        <button type="button" className="btn quiet" onClick={() => void customerSignOut()}>
          {S.customer.signOut}
        </button>
      </p>
    </>
  );
}

function FaultForm() {
  const announce = useAnnounce();
  const [kind, setKind] = useState('leak');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setDone(false);
    try {
      await customer.post('customer/faults', { kind, description });
      setDone(true);
      setDescription('');
      announce.say(S.customer.faultDone);
    } catch (err) {
      const f = fieldErrors(err);
      setError(f.fields.description || f.form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="section stack" aria-labelledby="h-fault">
      <h2 id="h-fault">{S.customer.faultHead}</h2>
      <p className="prose muted">{S.customer.faultBody}</p>
      <form className="stack narrow" onSubmit={(e) => void send(e)} noValidate>
        <SelectField label={S.customer.faultKind} value={kind} onChange={(e) => setKind(e.target.value)}>
          {Object.entries(S.faultKinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
        <TextAreaField
          label={S.customer.faultDescription}
          rows={3}
          maxLength={300}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          error={error}
        />
        <button type="submit" className="btn" disabled={busy} aria-disabled={busy}>
          {S.customer.faultDo}
        </button>
        {done && <p role="status">{S.customer.faultDone}</p>}
      </form>
    </section>
  );
}

// ---- paying ------------------------------------------------------------------------------------------------------

const IN_FLIGHT = new Set(['sending', 'awaiting', 'created']);

function PayPanel({ owed, onChanged }: { owed: number; onChanged: () => void }) {
  const announce = useAnnounce();
  const [method, setMethod] = useState<Method>('gateway_mock');
  const [amountText, setAmountText] = useState(() => String(Math.max(1, Math.min(owed || 100, MOCK_CAP))));
  const [touched, setTouched] = useState(false);
  const [phone, setPhone] = useState(sessionPhone);
  const [scenario, setScenario] = useState('success');
  const [ack, setAck] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState('');
  const [busy, setBusy] = useState(false);
  const [tracking, setTracking] = useState<string | null>(null);
  const attempt = useRef(crypto.randomUUID());
  const formRef = useRef<HTMLFormElement>(null);
  const recent = useResource(() => customer.get<RequestView[]>('customer/payments'), 'recent');
  const sandbox = method === 'gateway_sandbox';

  // Pick up a payment that was in flight when the page was reloaded or reopened.
  const resumed = useRef(false);
  useEffect(() => {
    const first = recent.data?.[0];
    if (!resumed.current && first && IN_FLIGHT.has(first.state)) {
      resumed.current = true;
      setTracking(first.id);
    }
  }, [recent.data]);

  const pickMethod = (m: Method) => {
    setMethod(m);
    setErrors({});
    setAck(false);
    if (m === 'gateway_sandbox') setPhone('');
    else if (!phone) setPhone(sessionPhone);
    if (!touched)
      setAmountText(
        String(Math.max(1, m === 'gateway_mock' ? Math.min(owed || 100, MOCK_CAP) : owed || 100)),
      );
  };

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const next: Record<string, string> = {};
    const amount = sandbox ? 1 : parseAmountInput(amountText);
    if (!sandbox) {
      if (amount === null) next.amount = S.customer.amountRequired;
      else if (method === 'gateway_mock' && amount > MOCK_CAP)
        next.amount = S.customer.amountMax(kes(MOCK_CAP));
    }
    if (!PHONE_OK.test(phone.replace(/[\s-]/g, ''))) next.phone = S.customer.phoneInvalid;
    if (sandbox && !ack) next.acknowledge = S.customer.sandboxAckRequired;
    setErrors(next);
    setForm('');
    if (Object.keys(next).length > 0) {
      focusFirstInvalid(formRef.current);
      announce.alert(S.errors.fixFields);
      return;
    }
    setBusy(true);
    try {
      sessionPhone = sandbox ? sessionPhone : phone;
      const r = await customer.post<RequestView>('customer/payments', {
        amount,
        phone,
        provider: method,
        createKey: attempt.current,
        ...(sandbox ? { acknowledgedSandbox: ack } : { scenario }),
      });
      setAck(false); // never remembered: the next sandbox prompt asks again
      setTracking(r.id);
      announce.say(S.customer.sendingState);
    } catch (err) {
      const f = fieldErrors(err);
      setErrors(f.fields);
      setForm(f.form);
      focusFirstInvalid(formRef.current);
      announce.alert(f.form || Object.values(f.fields)[0] || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }

  if (tracking) {
    return (
      <Tracker
        id={tracking}
        phone={phone}
        onDone={() => {
          onChanged();
          recent.reload();
        }}
        onAgain={() => {
          attempt.current = crypto.randomUUID();
          setTracking(null);
          setErrors({});
          onChanged();
          recent.reload();
        }}
      />
    );
  }

  return (
    <section className="section stack" aria-labelledby="h-pay">
      <h2 id="h-pay">{S.customer.payHead}</h2>
      <form ref={formRef} className="stack narrow" onSubmit={(e) => void submit(e)} noValidate>
        <FormError message={form} />
        <fieldset>
          <legend>{S.customer.method}</legend>
          <div className="stack">
            {(['gateway_mock', 'simulator', 'gateway_sandbox'] as const).map((m) => (
              <div className="check" key={m}>
                <input
                  type="radio"
                  name="method"
                  id={`m-${m}`}
                  value={m}
                  checked={method === m}
                  onChange={() => pickMethod(m)}
                  aria-describedby={`m-${m}-h`}
                />
                <div>
                  <label htmlFor={`m-${m}`}>{S.customer.methods[m]?.label}</label>
                  <p className="hint" id={`m-${m}-h`}>
                    {S.customer.methods[m]?.hint}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </fieldset>

        {sandbox ? (
          <div className="alert warn">
            <h3>{S.customer.sandboxWarnHead}</h3>
            <p>{S.customer.sandboxWarn}</p>
            <p>{S.customer.sandboxFlat}</p>
          </div>
        ) : (
          <>
            <TextField
              label={S.customer.amount}
              hint={S.customer.amountHint}
              name="amount"
              inputMode="numeric"
              enterKeyHint="next"
              autoComplete="off"
              className="amount-input"
              value={amountText}
              onChange={(e) => {
                setTouched(true);
                setAmountText(e.target.value);
              }}
              error={errors.amount}
            />
            {owed > 0 && (
              <div className="row">
                {method === 'gateway_mock' && owed > MOCK_CAP && (
                  <button
                    type="button"
                    className="btn quiet"
                    onClick={() => {
                      setTouched(true);
                      setAmountText(String(MOCK_CAP));
                    }}
                  >
                    {S.customer.payCap(kes(MOCK_CAP))}
                  </button>
                )}
                <button
                  type="button"
                  className="btn quiet"
                  onClick={() => {
                    setTouched(true);
                    setAmountText(String(owed));
                  }}
                >
                  {S.customer.payAll(kes(owed))}
                </button>
              </div>
            )}
          </>
        )}

        <TextField
          label={S.customer.phoneForPrompt}
          hint={
            sandbox
              ? `${S.customer.phoneForPromptHint} ${S.customer.sandboxNoPrefill}`
              : S.customer.phoneForPromptHint
          }
          name="prompt-phone"
          type="tel"
          inputMode="tel"
          autoComplete={sandbox ? 'off' : 'tel'}
          enterKeyHint="send"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          error={errors.phone}
        />

        {!sandbox && (
          <SelectField
            label={S.customer.scenario}
            value={scenario}
            onChange={(e) => setScenario(e.target.value)}
          >
            {Object.entries(S.customer.scenarios).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </SelectField>
        )}

        {sandbox && (
          <Check
            label={S.customer.sandboxAck}
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            error={errors.acknowledge}
          />
        )}

        <button type="submit" className="btn primary" disabled={busy} aria-disabled={busy}>
          {busy ? S.customer.sending : sandbox ? S.customer.sendTest : S.customer.send}
        </button>
      </form>

      {recent.data && recent.data.length > 0 && (
        <section className="stack" aria-labelledby="h-recent">
          <h3 id="h-recent">{S.customer.recent}</h3>
          <ul className="stack plain">
            {recent.data.map((r) => (
              <li key={r.id} className="row">
                <Status tone={statusTone(r.state)}>{S.status[r.state] ?? r.state}</Status>
                <span className="num">{kes(r.amount)}</span>
                {r.receiptNumber && (
                  <Link to={`/pay/receipt/${r.receiptNumber}`}>{receiptNo(r.receiptNumber)}</Link>
                )}
                {r.testReceiptNumber && (
                  <span className="mono">T-{String(r.testReceiptNumber).padStart(6, '0')}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

/** Asks for the payment's state about every 1.5 s (slowing down), and not at all while the tab is hidden. */
function useRequestPoll(id: string, onView: (v: RequestView) => void): void {
  const cb = useRef(onView);
  cb.current = onView;
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const tick = async () => {
      if (stop) return;
      if (document.hidden) {
        timer = setTimeout(() => void tick(), 1000);
        return;
      }
      try {
        const v = await customer.get<RequestView>(`customer/payments/${id}`);
        if (stop) return;
        cb.current(v);
        if (!IN_FLIGHT.has(v.state) || v.needsRetry) return;
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return;
      }
      const waited = Date.now() - started;
      timer = setTimeout(() => void tick(), waited < 20_000 ? 1500 : waited < 60_000 ? 3000 : 5000);
    };
    void tick();
    const wake = () => {
      if (!document.hidden) {
        clearTimeout(timer);
        void tick();
      }
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      stop = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [id]);
}

function Tracker({
  id,
  phone,
  onDone,
  onAgain,
}: {
  id: string;
  phone: string;
  onDone: () => void;
  onAgain: () => void;
}) {
  const announce = useAnnounce();
  const [view, setView] = useState<RequestView | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [stopped, setStopped] = useState(false);
  const [retryPhone, setRetryPhone] = useState(phone);
  const [busy, setBusy] = useState(false);
  const lastState = useRef('');
  const started = useRef(Date.now());
  const heading = useRef<HTMLHeadingElement>(null);

  // The account page is long on a phone and the form that sent the prompt is gone once this
  // panel opens, so bring the panel into view and put keyboard and screen-reader focus on it.
  useEffect(() => {
    const el = heading.current;
    if (!el) return;
    el.scrollIntoView({ block: 'start' });
    el.focus({ preventScroll: true });
  }, []);

  const onView = useCallback(
    (v: RequestView) => {
      setView(v);
      if (v.state !== lastState.current) {
        lastState.current = v.state;
        if (!IN_FLIGHT.has(v.state)) {
          onDone();
          announce.say(titleFor(v));
        }
      }
    },
    [announce, onDone],
  );
  useRequestPoll(id, onView);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  async function retry() {
    setBusy(true);
    try {
      const v = await customer.post<RequestView>(`customer/payments/${id}/retry`, { phone: retryPhone });
      setView(v);
      if (IN_FLIGHT.has(v.state) && !v.needsRetry) lastState.current = v.state;
    } finally {
      setBusy(false);
    }
  }

  if (!view) {
    return (
      <section className="section stack" aria-labelledby="h-track">
        <h2 id="h-track" ref={heading} tabIndex={-1}>
          {S.customer.progressTitle}
        </h2>
        <Loading label={S.customer.sendingState} />
      </section>
    );
  }

  const inFlight = IN_FLIGHT.has(view.state);
  const sandbox = view.provider === 'gateway_sandbox';
  const elapsed = Math.max(0, Math.round((now - started.current) / 1000));
  const step = view.state === 'sending' ? 0 : inFlight ? 2 : 3;

  return (
    <section className="section stack" aria-labelledby="h-track" aria-busy={inFlight}>
      <h2 id="h-track" ref={heading} tabIndex={-1}>
        {S.customer.progressTitle}
      </h2>
      <ol className="progress-steps" aria-label={S.customer.progressTitle}>
        {[
          S.customer.steps.sent,
          S.customer.steps.approve,
          S.customer.steps.confirm,
          S.customer.steps.receipt,
        ].map((label, i) => (
          <li key={label} data-done={i < step} {...(i === step ? { 'aria-current': 'step' as const } : {})}>
            {label}
          </li>
        ))}
      </ol>

      {view.needsRetry ? (
        <Alert tone="warn" title={S.customer.retryTitle}>
          <p>{S.customer.retry}</p>
          <TextField
            label={S.customer.phoneForPrompt}
            type="tel"
            inputMode="tel"
            value={retryPhone}
            onChange={(e) => setRetryPhone(e.target.value)}
            autoComplete={sandbox ? 'off' : 'tel'}
          />
          <button type="button" className="btn primary" disabled={busy} onClick={() => void retry()}>
            {S.customer.tryAgain}
          </button>
        </Alert>
      ) : inFlight ? (
        <Alert tone="info" title={S.customer.awaitingTitle}>
          <p>
            {sandbox ? S.customer.awaitingSandbox : S.customer.awaiting(kes(view.charge), view.phoneMasked)}
          </p>
          <p className="muted" aria-hidden="true">
            <span className="spinner" /> {S.customer.elapsed(elapsed)}
          </p>
          {stopped ? (
            <p>{S.customer.stopped}</p>
          ) : (
            <button type="button" className="btn quiet" onClick={() => setStopped(true)}>
              {S.customer.stopWaiting}
            </button>
          )}
        </Alert>
      ) : (
        <Outcome view={view} />
      )}

      {!inFlight && (
        <button type="button" className="btn" onClick={onAgain}>
          {view.state === 'recorded' || view.state === 'test_succeeded'
            ? S.customer.newPayment
            : S.customer.tryAgain}
        </button>
      )}
    </section>
  );
}

function titleFor(v: RequestView): string {
  switch (v.state) {
    case 'recorded':
      return S.customer.recordedTitle;
    case 'test_succeeded':
      return S.customer.testTitle;
    case 'cancelled':
      return S.customer.cancelledTitle;
    case 'timed_out':
      return S.customer.timedOutTitle;
    case 'needs_review':
    case 'mismatch':
      return S.customer.reviewTitle;
    default:
      return S.customer.failedTitle;
  }
}

function Outcome({ view }: { view: RequestView }) {
  const title = titleFor(view);
  if (view.state === 'recorded') {
    return (
      <Alert tone="ok" title={title}>
        <p>{S.customer.recorded(kes(view.amount))}</p>
        {view.receiptNumber && (
          <Link to={`/pay/receipt/${view.receiptNumber}`}>
            {S.customer.viewReceipt(receiptNo(view.receiptNumber))}
          </Link>
        )}
      </Alert>
    );
  }
  if (view.state === 'test_succeeded') {
    return (
      <Alert tone="ok" title={title}>
        <p>{S.customer.tested}</p>
        {view.testReceiptNumber && (
          <p className="mono">
            {S.customer.testReceipt(`T-${String(view.testReceiptNumber).padStart(6, '0')}`)}
          </p>
        )}
      </Alert>
    );
  }
  if (view.inReview) {
    return (
      <Alert tone="warn" title={title}>
        <p>{S.customer.review}</p>
      </Alert>
    );
  }
  return (
    <Alert tone="danger" title={title}>
      <p>{view.state === 'timed_out' ? S.customer.timedOut : S.customer.failed}</p>
      {view.resultText && <p className="muted">{view.resultText}</p>}
    </Alert>
  );
}

// ---- bill, receipt, statement -----------------------------------------------------------------------------------------

export function CustomerBill({ id }: { id: string }) {
  const { path } = useLocation();
  usePageTitle(S.bill.heading, path);
  const ok = useRequireCustomer();
  const b = useResource(() => customer.get<BillView>(`customer/bills/${id}`), `${ok}${id}`);
  if (!ok) return null;
  return (
    <Page>
      <div className="stack">
        <div className="row no-print">
          <Link to="/pay/account">{S.app.back}</Link>
          <button type="button" className="btn" onClick={() => window.print()}>
            {S.bill.printBill}
          </button>
        </div>
        <Async resource={b}>
          {(bill) => (
            <>
              <BillSheet bill={bill} scheme="Kijito Community Water Scheme (sample)" />
              <DisputeForm bill={bill} onSent={b.reload} />
            </>
          )}
        </Async>
      </div>
    </Page>
  );
}

function DisputeForm({ bill, onSent }: { bill: BillView; onSent: () => void }) {
  const announce = useAnnounce();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (bill.dispute?.status === 'open')
    return (
      <p className="no-print" role="status">
        {S.bill.disputed}
      </p>
    );
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await customer.post('customer/disputes', { billId: bill.id, note });
      announce.say(S.bill.disputeDone);
      setNote('');
      onSent();
    } catch (err) {
      setError(fieldErrors(err).fields.note || fieldErrors(err).form || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="section stack no-print" aria-labelledby="h-dispute">
      <h2 id="h-dispute">{S.bill.dispute}</h2>
      <form className="stack narrow" onSubmit={(e) => void send(e)} noValidate>
        <TextAreaField
          label={S.bill.disputeNote}
          hint={S.bill.disputeHint}
          rows={3}
          maxLength={300}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          error={error}
        />
        <button type="submit" className="btn" disabled={busy} aria-disabled={busy}>
          {S.bill.disputeDo}
        </button>
      </form>
    </section>
  );
}

export function CustomerReceipt({ n }: { n: string }) {
  const { path } = useLocation();
  usePageTitle(S.receipt.title(receiptNo(Number(n))), path);
  const ok = useRequireCustomer();
  const r = useResource(() => customer.get<ReceiptView>(`customer/receipts/${n}`), `${ok}${n}`);
  if (!ok) return null;
  return (
    <Page>
      <div className="stack">
        <div className="row no-print">
          <Link to="/pay/account">{S.app.back}</Link>
          <button type="button" className="btn" onClick={() => window.print()}>
            {S.receipt.printReceipt}
          </button>
        </div>
        <Async resource={r}>{(v) => <ReceiptSheet view={v} />}</Async>
      </div>
    </Page>
  );
}

export function CustomerStatement() {
  const { path } = useLocation();
  usePageTitle(S.statement.title, path);
  const ok = useRequireCustomer();
  const o = useResource(() => customer.get<CustomerOverview>('customer/overview'), `${ok}`);
  const st = useResource(() => customer.get<StatementEntry[]>('customer/statement'), `s${ok}`);
  if (!ok) return null;
  return (
    <Page>
      <div className="stack">
        <div className="row no-print">
          <Link to="/pay/account">{S.app.back}</Link>
          <button type="button" className="btn" onClick={() => window.print()}>
            {S.app.print}
          </button>
        </div>
        <Async resource={o}>
          {(ov) => (
            <Async resource={st}>
              {(entries) => (
                <StatementSheet
                  entries={entries}
                  account={ov.account.accountNo}
                  name=""
                  scheme="Kijito Community Water Scheme (sample)"
                  preparedOn={Date.now()}
                />
              )}
            </Async>
          )}
        </Async>
      </div>
    </Page>
  );
}
