import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from '../router.tsx';
import { staffSignOut, useSession } from '../session.ts';
import { S } from '../strings.ts';
import { useResource } from '../ui.tsx';
import { staff } from '../api.ts';
import { Dialog } from '../ui.tsx';

/** The slim banner that says what is simulated, with Reset and the guided path. Never hidden. */
export function Banner({
  onReset,
  saved,
}: {
  onReset: () => Promise<void>;
  saved: 'saved' | 'unsaved' | 'unavailable';
}) {
  const [confirm, setConfirm] = useState(false);
  const [more, setMore] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return (
    <>
      <div className="banner" role="region" aria-label="About this demo">
        <p className="banner-short">{S.banner.short}</p>
        <button
          type="button"
          className="btn link banner-toggle"
          aria-expanded={more}
          aria-controls="banner-more"
          onClick={() => setMore(!more)}
        >
          {more ? S.banner.less : S.banner.more}
        </button>
        <div className="banner-extra row" data-open={more}>
          <Link to="/guide">{S.banner.guide}</Link>
          <button type="button" className="btn quiet" onClick={() => setConfirm(true)}>
            {S.banner.reset}
          </button>
        </div>
        {more && (
          <p id="banner-more" className="banner-more">
            {S.banner.text}
          </p>
        )}
      </div>
      {saved === 'unavailable' && (
        <p className="notice-bar" role="status">
          {S.banner.unsaved}
        </p>
      )}
      {!online && (
        <p className="notice-bar" role="status">
          {S.banner.offline}
        </p>
      )}
      <Dialog open={confirm} onClose={() => setConfirm(false)} title={S.banner.resetTitle}>
        <p>{S.banner.resetBody}</p>
        <div className="dialog-actions">
          <button type="button" className="btn quiet" onClick={() => setConfirm(false)}>
            {S.app.cancel}
          </button>
          <button type="button" className="btn danger" onClick={() => void onReset()}>
            {S.banner.resetDo}
          </button>
        </div>
      </Dialog>
    </>
  );
}

export function UpdateBar({ onReload, onLater }: { onReload: () => void; onLater: () => void }) {
  return (
    <div className="update-bar" role="status">
      <p>{S.banner.update}</p>
      <button type="button" className="btn" onClick={onReload}>
        {S.app.reload}
      </button>
      <button type="button" className="btn" onClick={onLater}>
        {S.app.later}
      </button>
    </div>
  );
}

export function SiteHeader({ area }: { area: 'office' | 'reader' | 'customer' | 'public' }) {
  const session = useSession();
  return (
    <header className="page-head">
      <div className="inner">
        <Link to="/" className="brand" aria-label={S.nav.homeLabel}>
          Maji<span>.</span>Pay
        </Link>
        <div className="who">
          {(area === 'office' || area === 'reader') && session.staff && (
            <>
              <span>
                {session.staff.name} <span className="muted role">({S.roles[session.staff.role]})</span>
              </span>
              <button type="button" className="btn quiet" onClick={() => void staffSignOut()}>
                {S.nav.signOut}
              </button>
            </>
          )}
          {area !== 'office' && area !== 'reader' && (
            <nav aria-label={S.nav.entrances} className="row">
              <Link to="/signin?role=reader">{S.nav.reader}</Link>
              <Link to="/signin?role=treasurer">{S.nav.office}</Link>
              <Link to="/pay">{S.nav.pay}</Link>
              <Link to="/guide">{S.nav.guide}</Link>
            </nav>
          )}
        </div>
      </div>
    </header>
  );
}

interface NavItem {
  to: string;
  label: string;
  badge?: number | undefined;
  roles?: ('reader' | 'treasurer' | 'manager' | 'viewer')[];
}

/** The office sections. On a phone the list opens from a Menu button; from 56rem it is a column beside the page. */
export function OfficeNav() {
  const { path } = useLocation();
  const session = useSession();
  const [open, setOpen] = useState(false);
  const counts = useResource(() => staff.get<{ toCheck: number; onList: number }>('counts'), path);
  useEffect(() => setOpen(false), [path]);
  const role = session.staff?.role;
  const items: NavItem[] = [
    { to: '/office', label: S.nav.overview },
    { to: '/office/readings', label: S.nav.readings, roles: ['treasurer', 'manager'] },
    { to: '/office/customers', label: S.nav.customers, roles: ['treasurer', 'manager'] },
    { to: '/office/payments', label: S.nav.payments, roles: ['treasurer', 'manager'] },
    { to: '/office/check', label: S.nav.check, badge: counts.data?.toCheck, roles: ['treasurer', 'manager'] },
    {
      to: '/office/disconnections',
      label: S.nav.disconnections,
      badge: counts.data?.onList,
      roles: ['treasurer', 'manager'],
    },
    { to: '/office/month', label: S.nav.month, roles: ['treasurer', 'manager'] },
    { to: '/office/activity', label: S.nav.activity, roles: ['manager'] },
  ];
  const visible = items.filter((i) => !i.roles || (role && i.roles.includes(role)));
  return (
    <nav className="nav no-print" aria-label={S.nav.main} data-open={open}>
      <button
        type="button"
        className="btn quiet nav-toggle"
        aria-expanded={open}
        aria-controls="office-menu"
        onClick={() => setOpen(!open)}
      >
        {S.nav.menu}
      </button>
      <ul id="office-menu">
        {visible.map((i) => {
          const current =
            i.to === '/office' ? path === '/office' : path === i.to || path.startsWith(`${i.to}/`);
          return (
            <li key={i.to}>
              <Link to={i.to} {...(current ? { 'aria-current': 'page' as const } : {})}>
                <span>{i.label}</span>
                {i.badge ? (
                  <span className="count" aria-label={`${i.badge} waiting`}>
                    {i.badge}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <main id="main" tabIndex={-1} className={`page ${className ?? ''}`}>
      {children}
    </main>
  );
}
