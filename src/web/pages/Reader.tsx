import { useEffect, useRef, useState, type FormEvent } from 'react';
import { assessReading, FLAG_TEXT, type ReadingFlag } from '../../domain/usage.ts';
import type { MeterLine, ProductionView, RoundView } from '../../server/services/readings.ts';
import { formatPeriod } from '../../shared/time.ts';
import { staff } from '../api.ts';
import { Page } from '../components/Frame.tsx';
import { dateTime, num } from '../format.ts';
import { useRequireStaff } from '../guards.ts';
import { Link, navigate, useLocation, usePageTitle } from '../router.tsx';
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
  TextAreaField,
  TextField,
  useAnnounce,
  useResource,
  type Resource,
} from '../ui.tsx';

const FIELD = ['reader', 'treasurer', 'manager'] as const;

interface RouteRow {
  id: number;
  name: string;
  zone: string;
  period: string;
  total: number;
  done: number;
  flagged: number;
  submitted: boolean;
}

export function RouteList() {
  const { path } = useLocation();
  usePageTitle(S.reader.title, path);
  const user = useRequireStaff(FIELD, 'reader');
  const routes = useResource(() => staff.get<RouteRow[]>('routes'), `${user?.id ?? 0}`);
  const production = useResource(() => staff.get<ProductionView>('production'), `p${user?.id ?? 0}`);
  if (!user) return null;
  return (
    <Page>
      <div className="stack-lg">
        <div className="stack">
          <H1>{S.reader.title}</H1>
          <Async resource={routes}>
            {(rows) => <p className="lede">{S.reader.lede(formatPeriod(rows[0]?.period ?? ''))}</p>}
          </Async>
        </div>
        <Async resource={routes}>
          {(rows) => (
            <ul className="route-list plain">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link to={`/reader/route/${r.id}`} className="route-card">
                    <span className="route-name">{r.name}</span>
                    <span className="num">{S.reader.routeSummary(r.done, r.total)}</span>
                    <span className="route-meta">
                      {r.flagged > 0 && <Status tone="warn">{S.reader.routeFlags(r.flagged)}</Status>}
                      {r.submitted ? (
                        <Status tone="ok">{S.reader.submitted}</Status>
                      ) : r.done > 0 ? (
                        <Status tone="idle">{S.reader.notSubmitted}</Status>
                      ) : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Async>
        <Async resource={production}>{(p) => <SourceMeter view={p} onSaved={production.reload} />}</Async>
      </div>
    </Page>
  );
}

function SourceMeter({ view, onSaved }: { view: ProductionView; onSaved: () => void }) {
  const announce = useAnnounce();
  const [text, setText] = useState(view.value === null ? '' : String(view.value));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = view.value !== null;
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!/^\d{1,8}$/.test(text)) {
      setError('Enter the reading as a whole number, for example 15420.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await staff.post<ProductionView>('production', { value: Number(text) });
      announce.say(S.reader.sourceSaved(r.value ?? 0, r.producedM3 ?? 0));
      onSaved();
    } catch (err) {
      setError(fieldErrors(err).form || fieldErrors(err).fields.value || S.errors.generic);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="section stack" aria-labelledby="h-source">
      <h2 id="h-source">{S.reader.sourceHead}</h2>
      <p className="prose muted">{S.reader.sourceBody}</p>
      {locked ? (
        <>
          <p>{S.reader.sourceSaved(view.value ?? 0, view.producedM3 ?? 0)}</p>
          <p className="hint">{S.reader.sourceLocked}</p>
        </>
      ) : (
        <form className="stack narrow" onSubmit={(e) => void save(e)} noValidate>
          <TextField
            label={S.reader.sourceLabel}
            hint={S.reader.sourceHint(view.openingValue)}
            name="source"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            enterKeyHint="done"
            value={text}
            onChange={(e) => setText(e.target.value.replace(/\D/g, ''))}
            error={error}
          />
          <button type="submit" className="btn" disabled={busy} aria-disabled={busy}>
            {S.reader.sourceSave}
          </button>
        </form>
      )}
    </section>
  );
}

const useRound = (id: string): Resource<RoundView> =>
  useResource(() => staff.get<RoundView>(`routes/${id}/round`), `round${id}`);

function stateLabel(
  m: MeterLine,
  submitted: boolean,
): { tone: 'ok' | 'warn' | 'idle' | 'bad'; text: string } {
  if (m.disconnected) return { tone: 'idle', text: S.reader.disconnectedRow };
  if (m.reading) {
    const text =
      m.reading.kind === 'estimate' ? S.reader.estimated : submitted ? S.reader.submitted : S.reader.saved;
    return { tone: m.reading.flags.length > 0 ? 'warn' : 'ok', text };
  }
  return {
    tone: m.replacedThisMonth ? 'warn' : 'idle',
    text: m.replacedThisMonth ? S.reader.replaced : S.reader.notRead,
  };
}

export function RouteRound({ id }: { id: string }) {
  const { path } = useLocation();
  usePageTitle(S.reader.title, path);
  const user = useRequireStaff(FIELD, 'reader');
  const round = useRound(id);
  const announce = useAnnounce();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [demoBusy, setDemoBusy] = useState(false);
  if (!user) return null;

  async function submit() {
    setBusy(true);
    setError('');
    try {
      await staff.post(`routes/${id}/submit`);
      announce.say('Round submitted.');
      round.reload();
    } catch (err) {
      const msg = fieldErrors(err).form || S.errors.generic;
      setError(msg);
      announce.alert(msg);
    } finally {
      setBusy(false);
    }
  }

  async function fillDemo(view: RoundView) {
    setDemoBusy(true);
    try {
      let spiked = false;
      for (const m of view.meters) {
        if (m.disconnected || m.reading || m.previousValue === null) continue;
        const usual = m.averageUse ?? 6;
        const use =
          !spiked && view.meters.indexOf(m) >= 2 ? Math.max(30, usual * 4) : usual + (m.routeSeq % 3);
        if (use === Math.max(30, usual * 4)) spiked = true;
        await staff.post('readings', { meterId: m.meterId, value: m.previousValue + use });
      }
      announce.say(S.reader.demoDone);
      round.reload();
    } finally {
      setDemoBusy(false);
    }
  }

  return (
    <Page>
      <div className="stack-lg">
        <Link to="/reader">{S.app.back}</Link>
        <Async resource={round}>
          {(r) => {
            const missing = r.meters.filter((m) => !m.disconnected && !m.reading).length;
            return (
              <>
                <div className="stack">
                  <H1>{r.route.name}</H1>
                  <p className="lede">
                    {r.route.zone} · {formatPeriod(r.period)}
                  </p>
                  <p aria-live="polite" className="progress-line">
                    <strong className="num">{S.reader.routeSummary(r.counts.done, r.counts.total)}</strong>
                    {r.counts.flagged > 0 && <span> · {S.reader.routeFlags(r.counts.flagged)}</span>}
                  </p>
                </div>
                <ol className="meter-list plain" aria-label={S.reader.meterList}>
                  {r.meters.map((m) => {
                    const st = stateLabel(m, r.submitted);
                    const content = (
                      <>
                        <span className="meter-main">
                          <strong className="mono">{m.accountNo}</strong>
                          <span>{m.landmark}</span>
                          <span className="muted small">
                            {S.reader.meterNo} <span className="mono">{m.meterNo}</span>
                          </span>
                        </span>
                        <span className="meter-nums num">
                          <span className="small muted">{S.reader.previous}</span>
                          <span>{m.previousValue === null ? '–' : num(m.previousValue)}</span>
                          {m.reading && m.reading.value !== null && (
                            <>
                              <span className="small muted">{S.entry.reading}</span>
                              <span>
                                <strong>{num(m.reading.value)}</strong> · {num(m.reading.use)} m³
                              </span>
                            </>
                          )}
                          {m.reading && m.reading.kind === 'estimate' && (
                            <span>{num(m.reading.use)} m³ (estimate)</span>
                          )}
                        </span>
                        <span className="meter-state">
                          <Status tone={st.tone}>{st.text}</Status>
                          {m.reading?.flags.map((f) => (
                            <Status key={f} tone="warn">
                              {S.flags[f] ?? f}
                            </Status>
                          ))}
                        </span>
                      </>
                    );
                    return (
                      <li key={m.meterId}>
                        {m.disconnected ? (
                          <div className="meter-row">{content}</div>
                        ) : (
                          <Link to={`/reader/meter/${id}/${m.meterId}`} className="meter-row">
                            {content}
                          </Link>
                        )}
                      </li>
                    );
                  })}
                </ol>

                {r.submitted ? (
                  <Alert tone="ok" title={S.reader.submitted}>
                    <p>{S.reader.submitDone(dateTime(r.submittedAt ?? 0))}</p>
                    <p className="small muted">{S.reader.submitNote}</p>
                  </Alert>
                ) : (
                  <section className="stack" aria-labelledby="h-submit">
                    <h2 id="h-submit" className="vh">
                      {S.reader.submitRound}
                    </h2>
                    <FormError message={error} />
                    {missing > 0 && <p className="hint">{S.reader.submitMissing(missing)}</p>}
                    <button
                      type="button"
                      className="btn primary big"
                      disabled={busy}
                      aria-disabled={busy || missing > 0}
                      onClick={() =>
                        missing > 0 ? announce.alert(S.reader.submitMissing(missing)) : void submit()
                      }
                    >
                      {busy ? S.reader.submitting : S.reader.submitRound}
                    </button>
                    <p className="small muted">{S.reader.submitNote}</p>
                  </section>
                )}

                {!r.submitted && missing > 0 && (
                  <details className="demo-tools">
                    <summary>{S.reader.demoHead}</summary>
                    <div className="stack">
                      <p className="prose muted">{S.reader.demoBody}</p>
                      <button
                        type="button"
                        className="btn"
                        disabled={demoBusy}
                        onClick={() => void fillDemo(r)}
                      >
                        {demoBusy ? S.reader.demoBusy : S.reader.demoDo}
                      </button>
                    </div>
                  </details>
                )}
              </>
            );
          }}
        </Async>
      </div>
    </Page>
  );
}

// ---- keying one reading -----------------------------------------------------------------------------------------

interface SaveResult {
  readingId: number;
  use: number;
  flags: ReadingFlag[];
  replay: boolean;
}

export function MeterEntry({ routeId, meterId }: { routeId: string; meterId: string }) {
  const { path } = useLocation();
  usePageTitle(S.reader.title, path);
  const user = useRequireStaff(FIELD, 'reader');
  const round = useRound(routeId);
  if (!user) return null;
  return (
    <Page>
      <div className="stack-lg">
        <Link to={`/reader/route/${routeId}`}>{S.entry.backToRoute}</Link>
        <Async resource={round}>
          {(r) => {
            const line = r.meters.find((m) => String(m.meterId) === meterId);
            if (!line) return <Alert tone="danger" title={S.app.notFoundTitle} />;
            return (
              <EntryForm
                key={`${line.meterId}-${line.reading?.id ?? 0}`}
                round={r}
                line={line}
                routeId={routeId}
                onChanged={round.reload}
              />
            );
          }}
        </Async>
      </div>
    </Page>
  );
}

function EntryForm({
  round,
  line,
  routeId,
  onChanged,
}: {
  round: RoundView;
  line: MeterLine;
  routeId: string;
  onChanged: () => void;
}) {
  const announce = useAnnounce();
  const locked = round.submitted;
  const [text, setText] = useState(
    line.reading?.value === undefined || line.reading.value === null ? '' : String(line.reading.value),
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'estimate' | 'replace' | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!locked) inputRef.current?.focus({ preventScroll: true });
  }, [locked]);

  const value = /^\d{1,8}$/.test(text) ? Number(text) : null;
  const live =
    value === null
      ? null
      : assessReading({
          value,
          previous: line.previousValue,
          recentUses: line.averageUse === null ? [] : [line.averageUse],
          periodsCovered: 1,
          previousWasEstimate: false,
        });

  const next =
    round.meters.find(
      (m) => !m.disconnected && !m.reading && m.meterId !== line.meterId && m.routeSeq > line.routeSeq,
    ) ?? round.meters.find((m) => !m.disconnected && !m.reading && m.meterId !== line.meterId);

  const leave = () => {
    if (next) navigate(`/reader/meter/${routeId}/${next.meterId}`);
    else navigate(`/reader/route/${routeId}`);
  };

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const root = e.currentTarget;
    setError('');
    if (value === null || live === null) {
      setError(S.entry.notWhole);
      focusFirstInvalid(root);
      announce.alert(S.entry.notWhole);
      return;
    }
    if (!live.ok) {
      const msg =
        live.reason === 'lower_than_previous'
          ? S.entry.lower(live.previous ?? 0)
          : live.reason === 'too_much'
            ? S.entry.tooMuch
            : S.entry.notWhole;
      setError(msg);
      focusFirstInvalid(root);
      announce.alert(msg);
      return;
    }
    setBusy(true);
    try {
      const r = await staff.post<SaveResult>('readings', { meterId: line.meterId, value });
      announce.say(r.flags.length > 0 ? S.entry.savedFlag : S.entry.savedNote(r.use));
      onChanged();
      leave();
    } catch (err) {
      const f = fieldErrors(err);
      const msg = f.fields.value || f.form || S.errors.generic;
      setError(msg);
      focusFirstInvalid(root);
      announce.alert(msg);
    } finally {
      setBusy(false);
    }
  }

  const flags = live && live.ok ? live.flags : [];
  const describedBy = ['use-line', error ? 'entry-err' : ''].filter(Boolean).join(' ');

  return (
    <div className="stack-lg entry">
      <div className="stack">
        <H1>{S.entry.title(line.accountNo)}</H1>
        <p className="entry-where">
          {line.landmark} · {S.reader.meterNo} <span className="mono">{line.meterNo}</span>
        </p>
      </div>

      {locked && <Alert tone="warn">{S.entry.locked}</Alert>}
      {line.replacedThisMonth && <Alert tone="info">{S.entry.replaceDone}</Alert>}

      <form className="stack entry-form" onSubmit={(e) => void save(e)} noValidate>
        <dl className="entry-facts">
          <div>
            <dt>{S.entry.previous}</dt>
            <dd className="num">{line.previousValue === null ? '–' : num(line.previousValue)}</dd>
          </div>
          <div>
            <dt>{S.reader.usual}</dt>
            <dd className="num">{line.averageUse === null ? '–' : `${num(line.averageUse)} m³`}</dd>
          </div>
        </dl>

        <div className="field">
          <label htmlFor="reading">{S.entry.reading}</label>
          <p className="hint" id="reading-hint">
            {S.entry.readingHint}
          </p>
          <input
            ref={inputRef}
            id="reading"
            name="reading"
            className="reading-input"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            enterKeyHint={next ? 'next' : 'done'}
            maxLength={8}
            value={text}
            readOnly={locked}
            aria-describedby={`reading-hint ${describedBy}`}
            aria-invalid={error ? true : undefined}
            onChange={(e) => {
              setText(e.target.value.replace(/\D/g, ''));
              setError('');
            }}
          />
          {error && (
            <p className="error" id="entry-err">
              {error}
            </p>
          )}
        </div>

        <p id="use-line" className="use-line" aria-live="polite">
          {live && live.ok ? (
            <>
              {S.entry.use}: <strong className="num">{num(live.use)} m³</strong>
              {line.averageUse !== null ? ` · ${S.entry.usual(line.averageUse)}` : ` · ${S.entry.noHistory}`}
            </>
          ) : (
            <span className="muted">{S.entry.use}: –</span>
          )}
        </p>

        {flags.length > 0 && (
          <Alert tone="warn" title={S.entry.flagTitle}>
            <ul>
              {flags.map((f) => (
                <li key={f}>{FLAG_TEXT[f]}</li>
              ))}
            </ul>
          </Alert>
        )}

        {!locked && (
          <>
            <button type="submit" className="btn primary big" disabled={busy} aria-disabled={busy}>
              {busy ? S.entry.saving : next ? S.entry.save : S.entry.saveLast}
            </button>
            {line.reading && <p className="hint">{S.entry.alreadySaved}</p>}
            <div className="row">
              <button type="button" className="btn" onClick={() => setDialog('estimate')}>
                {S.entry.cantRead}
              </button>
              <button type="button" className="btn" onClick={() => setDialog('replace')}>
                {S.entry.replaced}
              </button>
            </div>
          </>
        )}
      </form>

      <EstimateDialog
        open={dialog === 'estimate'}
        line={line}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          onChanged();
          leave();
        }}
      />
      <ReplaceDialog
        open={dialog === 'replace'}
        line={line}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          onChanged();
          announce.say(S.entry.replaceDone);
        }}
      />
    </div>
  );
}

function EstimateDialog({
  open,
  line,
  onClose,
  onDone,
}: {
  open: boolean;
  line: MeterLine;
  onClose: () => void;
  onDone: () => void;
}) {
  const announce = useAnnounce();
  const [reason, setReason] = useState('no_access');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError('');
    try {
      await staff.post('readings/estimate', {
        meterId: line.meterId,
        reason,
        ...(note.trim() ? { note } : {}),
      });
      announce.say(S.reader.estimated);
      onDone();
    } catch (err) {
      const msg = fieldErrors(err).form || fieldErrors(err).fields.note || S.errors.generic;
      setError(msg);
      announce.alert(msg);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title={S.entry.estimateTitle}>
      <p>{S.entry.estimateBody}</p>
      <FormError message={error} />
      <SelectField label={S.entry.estimateReason} value={reason} onChange={(e) => setReason(e.target.value)}>
        {Object.entries(S.estimateReasons).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </SelectField>
      <TextField
        label={S.entry.estimateNote}
        hint={S.entry.estimateNoteHint}
        optional
        value={note}
        maxLength={120}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="dialog-actions">
        <button type="button" className="btn quiet" onClick={onClose}>
          {S.app.cancel}
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          {S.entry.estimateDo}
        </button>
      </div>
    </Dialog>
  );
}

function ReplaceDialog({
  open,
  line,
  onClose,
  onDone,
}: {
  open: boolean;
  line: MeterLine;
  onClose: () => void;
  onDone: () => void;
}) {
  const [final, setFinal] = useState('');
  const [newNo, setNewNo] = useState('');
  const [opening, setOpening] = useState('0');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  async function save() {
    const next: Record<string, string> = {};
    if (!/^\d{1,8}$/.test(final)) next.finalReading = S.entry.notWhole;
    if (!newNo.trim()) next.newMeterNo = 'Enter the number printed on the new meter.';
    if (!/^\d{1,8}$/.test(opening)) next.openingReading = S.entry.notWhole;
    if (reason.trim().length < 5) next.reason = 'Say why, in a few words.';
    setErrors(next);
    setForm('');
    if (Object.keys(next).length > 0) {
      focusFirstInvalid(ref.current);
      return;
    }
    setBusy(true);
    try {
      await staff.post('readings/replace-meter', {
        meterId: line.meterId,
        finalReading: Number(final),
        newMeterNo: newNo,
        openingReading: Number(opening),
        reason,
      });
      onDone();
    } catch (err) {
      const f = fieldErrors(err);
      setErrors(f.fields);
      setForm(f.form);
      focusFirstInvalid(ref.current);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title={S.entry.replaceTitle}>
      <div ref={ref} className="stack">
        <p>{S.entry.replaceBody}</p>
        <FormError message={form} />
        <TextField
          label={S.entry.replaceFinal}
          hint={line.previousValue === null ? undefined : `${S.entry.previous}: ${num(line.previousValue)}`}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          value={final}
          onChange={(e) => setFinal(e.target.value.replace(/\D/g, ''))}
          error={errors.finalReading}
        />
        <TextField
          label={S.entry.replaceNewNo}
          hint={S.entry.replaceNewNoHint}
          autoComplete="off"
          autoCapitalize="characters"
          value={newNo}
          onChange={(e) => setNewNo(e.target.value)}
          error={errors.newMeterNo}
        />
        <TextField
          label={S.entry.replaceOpening}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          value={opening}
          onChange={(e) => setOpening(e.target.value.replace(/\D/g, ''))}
          error={errors.openingReading}
        />
        <TextAreaField
          label={S.entry.replaceReason}
          rows={2}
          maxLength={200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          error={errors.reason}
        />
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn quiet" onClick={onClose}>
          {S.app.cancel}
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          {S.entry.replaceDo}
        </button>
      </div>
    </Dialog>
  );
}
