import { useSyncExternalStore } from 'react';
import {
  ApiError,
  clearCsrf,
  customer as customerApi,
  restoreCsrf,
  setCsrf,
  setUnauthenticatedHandler,
  staff as staffApi,
} from './api.ts';
import { navigate } from './router.tsx';
import { S } from './strings.ts';

export interface StaffUser {
  kind: 'staff';
  id: number;
  name: string;
  role: 'reader' | 'treasurer' | 'manager' | 'viewer';
}

interface State {
  staff: StaffUser | null;
  customer: { name: string } | null;
  /** Staff and customer sessions have been asked about once on this page load. */
  checked: boolean;
  notice: string;
}

let state: State = { staff: null, customer: null, checked: false, notice: '' };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const useSession = (): State =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );

/** Asks the server whether the cookies the page holds still mean someone is signed in. Run once on start. */
export async function restoreSessions(): Promise<void> {
  restoreCsrf();
  const [s, g] = await Promise.all([
    staffApi.get<{ user: StaffUser; csrf: string }>('auth/session').then(
      (r) => {
        setCsrf('staff', r.csrf);
        return r.user;
      },
      () => null,
    ),
    customerApi.get<{ csrf: string; customer: { name: string } }>('customer/session').then(
      (r) => {
        setCsrf('customer', r.csrf);
        return r.customer;
      },
      () => null,
    ),
  ]);
  set({ staff: s, customer: g, checked: true });
}

export async function staffSignIn(username: string, pin: string): Promise<void> {
  const r = await staffApi.post<{ user: StaffUser; csrf: string }>('auth/login', { username, pin });
  setCsrf('staff', r.csrf);
  set({ staff: r.user, notice: '' });
}

export async function staffSignOut(notice = ''): Promise<void> {
  await staffApi.post('auth/logout').catch(() => undefined);
  clearCsrf('staff');
  set({ staff: null, notice });
  navigate('/signin');
}

export async function customerSignIn(account: string, phone: string): Promise<void> {
  const r = await customerApi.post<{ csrf: string; customer: { name: string } }>('customer/login', {
    account,
    phone,
  });
  setCsrf('customer', r.csrf);
  set({ customer: r.customer });
}

export async function customerSignOut(): Promise<void> {
  await customerApi.post('customer/logout').catch(() => undefined);
  clearCsrf('customer');
  set({ customer: null });
  navigate('/pay');
}

// A 401 from any call means the server no longer knows this session (it expired or was ended).
setUnauthenticatedHandler((kind) => {
  if (kind === 'staff' && state.staff) {
    clearCsrf('staff');
    set({ staff: null, notice: S.signin.ended });
    navigate('/signin');
  }
  if (kind === 'customer' && state.customer) {
    clearCsrf('customer');
    set({ customer: null });
    navigate('/pay');
  }
});

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;
