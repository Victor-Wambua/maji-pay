/**
 * The page's side of the API: JSON in, JSON out, the CSRF header on every change, and one error type.
 * Where the answers come from (a real server, or the Hono app running in the page) does not matter here.
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly field: string | undefined;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

export const BASE = import.meta.env.BASE_URL;

type Kind = 'staff' | 'customer';
const csrf: Record<Kind, string> = { staff: '', customer: '' };

function remember(kind: Kind, token: string): void {
  csrf[kind] = token;
  try {
    sessionStorage.setItem(`maji.csrf.${kind}`, token);
  } catch {
    /* held in memory only */
  }
}

export function restoreCsrf(): void {
  for (const k of ['staff', 'customer'] as const) {
    try {
      csrf[k] = sessionStorage.getItem(`maji.csrf.${k}`) ?? '';
    } catch {
      csrf[k] = '';
    }
  }
}

export function setCsrf(kind: Kind, token: string): void {
  remember(kind, token);
}

export function clearCsrf(kind: Kind): void {
  remember(kind, '');
}

type Listener = (kind: Kind) => void;
let onUnauthenticated: Listener = () => undefined;
export function setUnauthenticatedHandler(fn: Listener): void {
  onUnauthenticated = fn;
}

async function call<T>(kind: Kind, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}api/${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(method === 'GET'
          ? {}
          : {
              'Content-Type': 'application/json',
              'X-Requested-With': 'maji-pay',
              'X-CSRF-Token': csrf[kind],
            }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'offline', 'The app could not reach its data. Reload the page and try again.');
  }
  const text = await res.text();
  let json: { data?: T; error?: { code?: string; message?: string; field?: string } } = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* handled below */
  }
  if (res.ok && json.data !== undefined) return json.data;
  if (res.status === 401 && path !== 'auth/login' && path !== 'customer/login') onUnauthenticated(kind);
  throw new ApiError(
    res.status,
    json.error?.code ?? 'error',
    json.error?.message ?? 'Something went wrong. Nothing was changed.',
    json.error?.field,
  );
}

export const staff = {
  get: <T>(path: string) => call<T>('staff', 'GET', path),
  post: <T>(path: string, body: unknown = {}) => call<T>('staff', 'POST', path, body),
  put: <T>(path: string, body: unknown = {}) => call<T>('staff', 'PUT', path, body),
};
export const customer = {
  get: <T>(path: string) => call<T>('customer', 'GET', path),
  post: <T>(path: string, body: unknown = {}) => call<T>('customer', 'POST', path, body),
};

/** Fetches a CSV through the same path and saves it as a file. */
export async function downloadCsv(path: string, filename: string): Promise<void> {
  const res = await fetch(`${BASE}api/${path}`);
  if (!res.ok) throw new ApiError(res.status, 'error', 'The file could not be made.');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
