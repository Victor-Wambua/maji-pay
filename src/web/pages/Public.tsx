import { useState, type FormEvent } from 'react';
import { DEMO_ACCOUNTS, DEMO_CUSTOMER } from '../../shared/demoAccounts.ts';
import { Page } from '../components/Frame.tsx';
import { Link, navigate, useLocation, usePageTitle } from '../router.tsx';
import { runtimeOrMessage, useStartRuntime, warmRuntime } from '../runtimeHost.ts';
import { staffSignIn, useSession } from '../session.ts';
import { S } from '../strings.ts';
import { Alert, fieldErrors, focusFirstInvalid, FormError, H1, TextField, useAnnounce } from '../ui.tsx';

const homeFor = (role: string): string => (role === 'reader' ? '/reader' : '/office');

export function Home() {
  const { path } = useLocation();
  usePageTitle(S.home.title, path);
  const warm = { onPointerEnter: warmRuntime, onFocus: warmRuntime, onTouchStart: warmRuntime };
  return (
    <Page>
      <div className="stack-lg">
        <div className="stack">
          <H1>{S.home.title}</H1>
          <p className="lede">{S.home.lede}</p>
        </div>

        <section className="section stack" aria-labelledby="h-roles">
          <h2 id="h-roles">{S.home.chooseHead}</h2>
          <p className="prose">{S.home.chooseBody}</p>
          <ul className="roles plain">
            {S.home.roleRows.map((r) => (
              <li key={r.role}>
                <div>
                  <h3>{r.head}</h3>
                  <p className="prose muted">{r.body}</p>
                </div>
                <Link to={`/signin?role=${r.role}`} className="btn primary" {...warm}>
                  {S.home.chooseHead} {r.head.toLowerCase()}
                </Link>
              </li>
            ))}
            <li>
              <div>
                <h3>{S.home.customerHead}</h3>
                <p className="prose muted">{S.home.customerBody}</p>
              </div>
              <Link to="/pay" className="btn primary" {...warm}>
                {S.home.customerCta}
              </Link>
            </li>
          </ul>
        </section>

        <div className="grid-2 even">
          <section className="section stack" aria-labelledby="h-try">
            <h2 id="h-try">{S.home.tryHead}</h2>
            <p className="prose">{S.home.tryBody}</p>
            <Link to="/guide" className="btn">
              {S.home.tryCta}
            </Link>
          </section>
          <section className="section stack" aria-labelledby="h-real">
            <h2 id="h-real">{S.home.realHead}</h2>
            <p className="prose">{S.home.realBody}</p>
          </section>
        </div>
      </div>
    </Page>
  );
}

export function Guide() {
  const { path } = useLocation();
  usePageTitle(S.guide.title, path);
  return (
    <Page>
      <div className="stack-lg">
        <div className="stack">
          <H1>{S.guide.title}</H1>
          <p className="lede">{S.guide.lede}</p>
        </div>
        <ol className="steps">
          {S.guide.steps.map((step) => (
            <li key={step.head}>
              <div className="stack">
                <h2>{step.head}</h2>
                <p className="prose">{step.body}</p>
                <p>
                  <Link to={step.link} className="btn">
                    {step.cta}
                  </Link>
                </p>
              </div>
            </li>
          ))}
        </ol>
        <section className="section stack" aria-labelledby="h-accts">
          <h2 id="h-accts">{S.guide.accountsHead}</h2>
          <p className="prose">{S.guide.accountsBody}</p>
          <div className="table-wrap">
            <table className="stack" role="table">
              <caption className="vh">{S.guide.accountsHead}</caption>
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">
                    {S.signin.username}
                  </th>
                  <th scope="col" role="columnheader">
                    {S.signin.pin}
                  </th>
                  <th scope="col" role="columnheader">
                    Role
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {DEMO_ACCOUNTS.map((a) => (
                  <tr key={a.username} role="row">
                    <td role="cell" data-label={S.signin.username} className="mono">
                      {a.username}
                    </td>
                    <td role="cell" data-label={S.signin.pin} className="mono">
                      {a.pin}
                    </td>
                    <td role="cell" data-label="Role">
                      {S.signin.roles[a.role]}
                    </td>
                  </tr>
                ))}
                <tr role="row">
                  <td role="cell" data-label={S.signin.username} className="mono">
                    {DEMO_CUSTOMER.account}
                  </td>
                  <td role="cell" data-label={S.signin.pin} className="mono">
                    {DEMO_CUSTOMER.phone}
                  </td>
                  <td role="cell" data-label="Role">
                    {S.guide.customerRow}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
        <div className="grid-2 even">
          <section className="section stack" aria-labelledby="h-reset">
            <h2 id="h-reset">{S.guide.resetHead}</h2>
            <p className="prose">{S.guide.resetBody}</p>
          </section>
          <section className="section stack" aria-labelledby="h-links">
            <h2 id="h-links">{S.guide.linksHead}</h2>
            <ul className="plain stack">
              {S.guide.links.map((l) => (
                <li key={l.href}>
                  <a href={l.href} rel="noreferrer">
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </Page>
  );
}

/** The form starts from the role in the address, so it is rebuilt when that role changes (a link in the header, say). */
export function SignIn() {
  const { query } = useLocation();
  return <SignInForm key={query.get('role') ?? ''} />;
}

function SignInForm() {
  const { path, query } = useLocation();
  usePageTitle(S.signin.title, path);
  const session = useSession();
  const announce = useAnnounce();
  useStartRuntime();
  const preset = DEMO_ACCOUNTS.find((a) => a.role === query.get('role'));
  const [username, setUsername] = useState(preset?.username ?? '');
  const [pin, setPin] = useState(preset?.pin ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const root = e.currentTarget;
    const next: Record<string, string> = {};
    if (!username.trim()) next.username = S.signin.usernameRequired;
    if (!/^\d{6}$/.test(pin)) next.pin = S.signin.pinInvalid;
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
      await staffSignIn(username, pin);
      const role = DEMO_ACCOUNTS.find((a) => a.username === username.trim().toLowerCase())?.role ?? 'viewer';
      const wanted = query.get('next');
      navigate(wanted && wanted.startsWith('/') && !query.get('wrong') ? wanted : homeFor(role));
    } catch (err) {
      const f = fieldErrors(err);
      setErrors(f.fields);
      setForm(f.form);
      setPin('');
      announce.alert(f.form || S.errors.fixFields);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page>
      <div className="stack-lg narrow">
        <div className="stack">
          <H1>{S.signin.title}</H1>
          <p className="lede">{S.signin.lede}</p>
        </div>
        {session.notice && <Alert tone="warn">{session.notice}</Alert>}
        {query.get('wrong') && <Alert tone="warn">{S.signin.notForYou}</Alert>}
        <div className="grid-2">
          <form className="stack" onSubmit={(e) => void submit(e)} noValidate>
            <FormError message={form} />
            <TextField
              label={S.signin.username}
              name="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              error={errors.username}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
            />
            <TextField
              label={S.signin.pin}
              hint={S.signin.pinHint}
              name="pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              error={errors.pin}
              autoComplete="current-password"
              enterKeyHint="go"
            />
            <button type="submit" className="btn primary" disabled={busy} aria-disabled={busy}>
              {busy ? S.signin.signingIn : S.signin.submit}
            </button>
          </form>
          <section className="section stack" aria-labelledby="h-sample">
            <h2 id="h-sample">{S.signin.sampleHead}</h2>
            <ul className="stack plain">
              {DEMO_ACCOUNTS.map((a) => (
                <li key={a.username}>
                  <button
                    type="button"
                    className="btn quiet"
                    onClick={() => {
                      setUsername(a.username);
                      setPin(a.pin);
                      setErrors({});
                      announce.say(`${S.signin.roles[a.role]} filled in.`);
                    }}
                  >
                    {S.signin.use} {S.signin.roles[a.role]}
                  </button>
                </li>
              ))}
            </ul>
            <p className="small">
              <Link to="/pay">{S.home.customerCta}</Link>
            </p>
          </section>
        </div>
      </div>
    </Page>
  );
}
