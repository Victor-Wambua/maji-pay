import { useEffect, useSyncExternalStore, type AnchorHTMLAttributes, type ReactNode } from 'react';

export interface Location {
  path: string;
  query: URLSearchParams;
}

function read(): string {
  const h = location.hash.replace(/^#/, '');
  return h === '' ? '/' : h;
}

const subscribe = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};

/** The current hash route. Hash routing keeps the app working on any static host, under any sub-path. */
export function useLocation(): Location {
  const raw = useSyncExternalStore(subscribe, read, () => '/');
  const [path = '/', q = ''] = raw.split('?');
  return { path: path.replace(/\/+$/, '') || '/', query: new URLSearchParams(q) };
}

export function navigate(to: string, replace = false): void {
  if (replace) history.replaceState(null, '', `#${to}`);
  if (replace) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = to;
}

/** `/office/students/:id` against `/office/students/7` gives `{ id: '7' }`; null when it does not match. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    const p = a[i] as string;
    const v = b[i] as string;
    if (p.startsWith(':')) params[p.slice(1)] = decodeURIComponent(v);
    else if (p !== v) return null;
  }
  return params;
}

export function Link({
  to,
  children,
  ...rest
}: { to: string; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  return (
    <a href={`#${to}`} {...rest}>
      {children}
    </a>
  );
}

let firstView = true;

/**
 * Sets the tab title, and when the view changes moves focus to the page heading so a screen reader starts at the top
 * of the new page. Not on the very first view: a keyboard user opening the site should start at the skip link.
 */
export function usePageTitle(title: string, path: string): void {
  useEffect(() => {
    document.title = `${title} · Ada Fees`;
    if (firstView) {
      firstView = false;
      return;
    }
    document.getElementById('page-title')?.focus({ preventScroll: false });
    window.scrollTo(0, 0);
    // Only when the view changes, not on every re-render of it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
}
