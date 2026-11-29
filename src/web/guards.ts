import { useEffect } from 'react';
import { navigate, useLocation } from './router.tsx';
import { useSession, type StaffUser } from './session.ts';

/**
 * Sends someone who is not signed in (or has the wrong role for the page) to the sign-in page, and says what the page
 * is for. Returns the signed-in person once there is one that may see the page, and null while it decides.
 */
export function useRequireStaff(roles: readonly StaffUser['role'][], role?: string): StaffUser | null {
  const session = useSession();
  const { path } = useLocation();
  const user = session.staff;
  const allowed = user !== null && roles.includes(user.role);
  useEffect(() => {
    if (!session.checked) return;
    if (!allowed)
      navigate(
        `/signin?next=${encodeURIComponent(path)}${role ? `&role=${role}` : ''}${user ? '&wrong=1' : ''}`,
        true,
      );
  }, [session.checked, allowed, path, role, user]);
  return allowed ? user : null;
}

export function useRequireCustomer(): boolean {
  const session = useSession();
  useEffect(() => {
    if (session.checked && !session.customer) navigate('/pay', true);
  }, [session.checked, session.customer]);
  return session.customer !== null;
}
