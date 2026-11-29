/**
 * The demo keeps its database in one tab. Two tabs writing the same stored file would overwrite each other, so a
 * second tab is told to use the first (or take over). Uses the Web Locks API; where it is missing there is no guard.
 */
export type LockState = 'held' | 'busy' | 'unsupported';

const NAME = 'maji-pay-database';

export function acquireDatabaseLock(opts: { steal?: boolean; onLost: () => void }): Promise<LockState> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks) return Promise.resolve('unsupported');
  return new Promise<LockState>((resolve) => {
    const options: LockOptions = opts.steal ? { steal: true } : { ifAvailable: true };
    locks
      .request(NAME, options, (lock) => {
        if (!lock) {
          resolve('busy');
          return undefined;
        }
        resolve('held');
        // Hold the lock for as long as the page lives.
        return new Promise<void>(() => undefined);
      })
      .catch(() => opts.onLost());
  });
}
