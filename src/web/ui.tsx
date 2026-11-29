import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { ApiError } from './api.ts';
import { S } from './strings.ts';

// ---- announcements: a polite status region and an assertive alert region, present for the whole session -------------

interface Announcer {
  say(message: string): void;
  alert(message: string): void;
}
const AnnounceContext = createContext<Announcer>({ say: () => undefined, alert: () => undefined });
export const useAnnounce = (): Announcer => useContext(AnnounceContext);

export function AnnounceProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState('');
  const [alert, setAlert] = useState('');
  const api = useMemo<Announcer>(
    () => ({
      // Cleared first, so the same message said twice is announced twice.
      say: (m) => {
        setStatus('');
        setTimeout(() => setStatus(m), 50);
      },
      alert: (m) => {
        setAlert('');
        setTimeout(() => setAlert(m), 50);
      },
    }),
    [],
  );
  return (
    <AnnounceContext.Provider value={api}>
      {children}
      <div className="vh" role="status" aria-live="polite" aria-atomic="true">
        {status}
      </div>
      <div className="vh" role="alert" aria-live="assertive" aria-atomic="true">
        {alert}
      </div>
    </AnnounceContext.Provider>
  );
}

// ---- data loading --------------------------------------------------------------------------------------------------

export interface Resource<T> {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean;
  reload: () => void;
}

/** Loads `load()` whenever `key` changes. A newer request wins over an older one that finishes late. */
export function useResource<T>(load: () => Promise<T>, key: string): Resource<T> {
  const [state, setState] = useState<{ data?: T; error?: ApiError; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  const latest = useRef(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    const mine = ++latest.current;
    setState((s) => ({ ...s, loading: true }));
    loader.current().then(
      (data) => mine === latest.current && setState({ data, loading: false }),
      (e: unknown) =>
        mine === latest.current &&
        setState({
          error: e instanceof ApiError ? e : new ApiError(0, 'error', S.errors.generic),
          loading: false,
        }),
    );
  }, [key, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: state.data, error: state.error, loading: state.loading, reload };
}

export function Loading({ label = S.app.loading }: { label?: string }) {
  return (
    <p className="muted" role="status">
      <span className="spinner" aria-hidden="true" /> {label}
    </p>
  );
}

export function ErrorState({ error, retry }: { error: ApiError; retry?: () => void }) {
  return (
    <div className="alert danger" role="alert">
      <h2>{S.errors.loadFailed}</h2>
      <p>{error.message}</p>
      {retry && (
        <button type="button" className="btn" onClick={retry}>
          {S.errors.retry}
        </button>
      )}
    </div>
  );
}

/** Shows a resource's loading and error states, and its data once it has some. */
export function Async<T>({
  resource,
  children,
  label,
}: {
  resource: Resource<T>;
  children: (data: T) => ReactNode;
  label?: string;
}) {
  if (resource.data !== undefined) return <>{children(resource.data)}</>;
  if (resource.error) return <ErrorState error={resource.error} retry={resource.reload} />;
  return <Loading {...(label ? { label } : {})} />;
}

// ---- headings ------------------------------------------------------------------------------------------------------

/** The one h1 of a view. It takes focus when the view changes, so a screen reader starts at the top of the new page. */
export function H1({ children }: { children: ReactNode }) {
  return (
    <h1 id="page-title" tabIndex={-1}>
      {children}
    </h1>
  );
}

// ---- forms ---------------------------------------------------------------------------------------------------------

interface BaseFieldProps {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  optional?: boolean;
}

function wire(id: string, hint?: string, error?: string) {
  const describedBy =
    [hint ? `${id}-hint` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined;
  return { id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined } as const;
}

function FieldShell({
  id,
  label,
  hint,
  error,
  optional,
  children,
}: BaseFieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {optional && <span className="muted"> ({S.app.optional})</span>}
      </label>
      {hint && (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {children}
      {error && (
        <p className="error" id={`${id}-err`}>
          {error}
        </p>
      )}
    </div>
  );
}

export function TextField({
  label,
  hint,
  error,
  optional,
  ...input
}: BaseFieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} hint={hint} error={error} optional={optional ?? false}>
      <input {...wire(id, hint, error)} {...input} />
    </FieldShell>
  );
}

export function SelectField({
  label,
  hint,
  error,
  optional,
  children,
  ...select
}: BaseFieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} hint={hint} error={error} optional={optional ?? false}>
      <select {...wire(id, hint, error)} {...select}>
        {children}
      </select>
    </FieldShell>
  );
}

export function TextAreaField({
  label,
  hint,
  error,
  optional,
  ...area
}: BaseFieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} hint={hint} error={error} optional={optional ?? false}>
      <textarea {...wire(id, hint, error)} {...area} />
    </FieldShell>
  );
}

export function Check({
  label,
  hint,
  error,
  ...input
}: { label: ReactNode; hint?: string; error?: string } & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type'
>) {
  const id = useId();
  return (
    <div className="field">
      <div className="check">
        <input type="checkbox" {...wire(id, hint, error)} {...input} />
        <label htmlFor={id}>{label}</label>
      </div>
      {hint && (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {error && (
        <p className="error" id={`${id}-err`}>
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Moves focus to the first field marked invalid inside `root`. The errors are set a moment before they are drawn, so
 * this looks again on each frame (for up to about a third of a second) until the marked field exists.
 */
export function focusFirstInvalid(root: HTMLElement | null): void {
  let tries = 0;
  const attempt = () => {
    const el = root?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (el) el.focus();
    else if (tries++ < 20) requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}

/** Maps a thrown error onto field messages (when the server named a field) or one form-level message. */
export function fieldErrors(e: unknown): { fields: Record<string, string>; form: string } {
  if (e instanceof ApiError && e.field) return { fields: { [e.field]: e.message }, form: '' };
  return { fields: {}, form: e instanceof ApiError ? e.message : S.errors.generic };
}

export function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div className="alert danger" role="alert">
      <p>{message}</p>
    </div>
  );
}

// ---- dialog --------------------------------------------------------------------------------------------------------

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keeps Tab and Shift+Tab inside the dialog: from the last control to the first, and back. */
function trapTab(e: KeyboardEvent<HTMLDialogElement>): void {
  if (e.key !== 'Tab') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
  const first = items[0];
  const last = items.at(-1);
  if (!first || !last) return;
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

/** The native <dialog>: it traps focus, closes on Escape, and returns focus to what opened it. */
export function Dialog({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={titleId} onClose={onClose} onKeyDown={trapTab}>
      {open && (
        <div>
          <h2 id={titleId}>{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

// ---- small pieces --------------------------------------------------------------------------------------------------

export function Status({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'idle'; children: ReactNode }) {
  return <span className={`status ${tone}`}>{children}</span>;
}

export function statusTone(state: string): 'ok' | 'warn' | 'bad' | 'idle' {
  if (['recorded', 'approved', 'resolved', 'test_succeeded', 'applied', 'open'].includes(state)) return 'ok';
  if (['failed', 'cancelled', 'timed_out', 'rejected', 'mismatch'].includes(state)) return 'bad';
  if (['needs_review', 'awaiting', 'sending', 'requested', 'parked', 'created'].includes(state))
    return 'warn';
  return 'idle';
}

export function Alert({
  tone,
  title,
  children,
}: {
  tone: 'danger' | 'warn' | 'ok' | 'info';
  title?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`alert ${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      {title && <h2>{title}</h2>}
      {children}
    </div>
  );
}

// ---- tables: real tables with explicit roles, stacked into rows on narrow screens ------------------------------------------

/**
 * A table wrapper that scrolls sideways only if it has to. When it does, it becomes a labelled, focusable region so a
 * keyboard user can scroll it (otherwise it is not a tab stop at all).
 */
export function Table({
  caption,
  children,
  stack = true,
}: {
  caption: string;
  children: ReactNode;
  stack?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setScrolls(el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="table-wrap"
      {...(scrolls ? { tabIndex: 0, role: 'region', 'aria-label': caption } : {})}
    >
      <table className={stack ? 'stack' : undefined} role="table">
        <caption>{caption}</caption>
        {children}
      </table>
    </div>
  );
}
export const THead = ({ children }: { children: ReactNode }) => (
  <thead role="rowgroup">
    <tr role="row">{children}</tr>
  </thead>
);
export const Th = ({ children, num }: { children?: ReactNode; num?: boolean }) => (
  <th scope="col" role="columnheader" {...(num ? { className: 'num' } : {})}>
    {children}
  </th>
);
export const TBody = ({ children }: { children: ReactNode }) => <tbody role="rowgroup">{children}</tbody>;
export const Tr = ({ children }: { children: ReactNode }) => <tr role="row">{children}</tr>;
export const Td = ({ label, num, children }: { label: string; num?: boolean; children?: ReactNode }) => (
  <td role="cell" data-label={label} {...(num ? { className: 'num' } : {})}>
    {children}
  </td>
);
