import { lazy, Suspense, useEffect, useState, type JSX } from 'react';
import { Banner, SiteHeader, UpdateBar, Page } from './components/Frame.tsx';
import { Guide, Home, SignIn } from './pages/Public.tsx';
import { Link, match, useLocation, usePageTitle } from './router.tsx';
import { ensureRuntime, resetDemo, useRuntimeState, useSaveStatus } from './runtimeHost.ts';
import { staffSignOut, useSession } from './session.ts';
import { S } from './strings.ts';
import { AnnounceProvider, H1, Loading } from './ui.tsx';

const RouteList = lazy(() => import('./pages/Reader.tsx').then((m) => ({ default: m.RouteList })));
const RouteRound = lazy(() => import('./pages/Reader.tsx').then((m) => ({ default: m.RouteRound })));
const MeterEntry = lazy(() => import('./pages/Reader.tsx').then((m) => ({ default: m.MeterEntry })));
const Overview = lazy(() => import('./pages/OfficeA.tsx').then((m) => ({ default: m.Overview })));
const Readings = lazy(() => import('./pages/OfficeA.tsx').then((m) => ({ default: m.Readings })));
const Bills = lazy(() => import('./pages/OfficeA.tsx').then((m) => ({ default: m.Bills })));
const BillPage = lazy(() => import('./pages/OfficeA.tsx').then((m) => ({ default: m.BillPage })));
const Customers = lazy(() => import('./pages/OfficeB.tsx').then((m) => ({ default: m.Customers })));
const CustomerPage = lazy(() => import('./pages/OfficeB.tsx').then((m) => ({ default: m.CustomerPage })));
const StatementPage = lazy(() => import('./pages/OfficeB.tsx').then((m) => ({ default: m.StatementPage })));
const Payments = lazy(() => import('./pages/OfficeB.tsx').then((m) => ({ default: m.Payments })));
const ReceiptPage = lazy(() => import('./pages/OfficeB.tsx').then((m) => ({ default: m.ReceiptPage })));
const Check = lazy(() => import('./pages/OfficeC.tsx').then((m) => ({ default: m.Check })));
const Disconnections = lazy(() => import('./pages/OfficeC.tsx').then((m) => ({ default: m.Disconnections })));
const Month = lazy(() => import('./pages/OfficeC.tsx').then((m) => ({ default: m.Month })));
const Activity = lazy(() => import('./pages/OfficeC.tsx').then((m) => ({ default: m.Activity })));
const CustomerSignIn = lazy(() =>
  import('./pages/Customer.tsx').then((m) => ({ default: m.CustomerSignIn })),
);
const CustomerAccount = lazy(() =>
  import('./pages/Customer.tsx').then((m) => ({ default: m.CustomerAccount })),
);
const CustomerBill = lazy(() => import('./pages/Customer.tsx').then((m) => ({ default: m.CustomerBill })));
const CustomerReceipt = lazy(() =>
  import('./pages/Customer.tsx').then((m) => ({ default: m.CustomerReceipt })),
);
const CustomerStatement = lazy(() =>
  import('./pages/Customer.tsx').then((m) => ({ default: m.CustomerStatement })),
);

function NotFound() {
  const { path } = useLocation();
  usePageTitle(S.app.notFoundTitle, path);
  return (
    <Page>
      <div className="stack">
        <H1>{S.app.notFoundTitle}</H1>
        <p>{S.app.notFound}</p>
        <Link to="/" className="btn">
          {S.app.goHome}
        </Link>
      </div>
    </Page>
  );
}

/** Office and parent views need the in-page server. Start it, say what is happening, and show the view when it is up. */
function NeedsRuntime({ children }: { children: JSX.Element }) {
  const rt = useRuntimeState();
  useEffect(() => {
    if (rt.kind === 'idle') void ensureRuntime();
  }, [rt.kind]);
  if (rt.kind === 'ready') return children;
  return <Starting state={rt} />;
}

function Starting({ state: rt }: { state: Exclude<ReturnType<typeof useRuntimeState>, { kind: 'ready' }> }) {
  const { path } = useLocation();
  usePageTitle(S.app.settingUp, path);
  return (
    <Page>
      <div className="stack">
        <H1>{S.app.name}</H1>
        {(rt.kind === 'idle' || rt.kind === 'loading') && <Loading label={S.app.starting} />}
        {rt.kind === 'failed' && (
          <p role="alert">
            {S.app.startFailed} {rt.message}
          </p>
        )}
        {(rt.kind === 'busy' || rt.kind === 'lost') && (
          <div className="stack" role="alert">
            <h2>{S.banner.otherTabTitle}</h2>
            <p>{S.banner.otherTab}</p>
            <button type="button" className="btn primary" onClick={() => void ensureRuntime(true)}>
              {S.banner.otherTabUse}
            </button>
          </div>
        )}
      </div>
    </Page>
  );
}

function Routes() {
  const { path } = useLocation();
  const first = (pattern: string) => match(pattern, path);
  let el: JSX.Element;
  let p: Record<string, string> | null;
  if (path === '/') el = <Home />;
  else if (path === '/guide') el = <Guide />;
  else if (path === '/signin') el = <SignIn />;
  else if (path === '/reader') el = <RouteList />;
  else if ((p = first('/reader/route/:id'))) el = <RouteRound id={p.id as string} />;
  else if ((p = first('/reader/meter/:routeId/:meterId')))
    el = <MeterEntry routeId={p.routeId as string} meterId={p.meterId as string} />;
  else if (path === '/office') el = <Overview />;
  else if (path === '/office/readings') el = <Readings />;
  else if (path === '/office/bills') el = <Bills />;
  else if ((p = first('/office/bills/:id'))) el = <BillPage id={p.id as string} />;
  else if (path === '/office/customers') el = <Customers />;
  else if ((p = first('/office/customers/:id'))) el = <CustomerPage id={p.id as string} />;
  else if ((p = first('/office/statement/:id'))) el = <StatementPage id={p.id as string} />;
  else if (path === '/office/payments') el = <Payments />;
  else if ((p = first('/office/receipts/:n'))) el = <ReceiptPage n={p.n as string} />;
  else if (path === '/office/check') el = <Check />;
  else if (path === '/office/disconnections') el = <Disconnections />;
  else if (path === '/office/month') el = <Month />;
  else if (path === '/office/activity') el = <Activity />;
  else if (path === '/pay') el = <CustomerSignIn />;
  else if (path === '/pay/account') el = <CustomerAccount />;
  else if ((p = first('/pay/bill/:id'))) el = <CustomerBill id={p.id as string} />;
  else if ((p = first('/pay/receipt/:n'))) el = <CustomerReceipt n={p.n as string} />;
  else if (path === '/pay/statement') el = <CustomerStatement />;
  else el = <NotFound />;
  // The two sign-in forms are plain pages: they draw at once and start the runtime in the background.
  const needsRuntime =
    (path.startsWith('/office') || path.startsWith('/pay') || path.startsWith('/reader')) && path !== '/pay';
  return (
    <Suspense
      fallback={
        <Page>
          <Loading />
        </Page>
      }
    >
      {needsRuntime ? <NeedsRuntime>{el}</NeedsRuntime> : el}
    </Suspense>
  );
}

const IDLE_MS = 15 * 60_000;

/** Signs staff out after 15 minutes without a key press, tap or pointer move: offices share computers. */
function useIdleSignOut(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let timer = setTimeout(() => void staffSignOut(S.signin.idle), IDLE_MS);
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void staffSignOut(S.signin.idle), IDLE_MS);
    };
    const events = ['pointerdown', 'keydown', 'touchstart'] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [active]);
}

export function App({ update }: { update: boolean }) {
  const saved = useSaveStatus();
  const { path } = useLocation();
  const session = useSession();
  const [dismissed, setDismissed] = useState(false);
  useIdleSignOut(Boolean(session.staff));
  const area = path.startsWith('/office')
    ? 'office'
    : path.startsWith('/reader')
      ? 'reader'
      : path.startsWith('/pay')
        ? 'customer'
        : 'public';
  return (
    <AnnounceProvider>
      {update && !dismissed && (
        <UpdateBar onReload={() => location.reload()} onLater={() => setDismissed(true)} />
      )}
      <Banner onReset={resetDemo} saved={saved} />
      <SiteHeader area={area} />
      <Routes />
    </AnnounceProvider>
  );
}
