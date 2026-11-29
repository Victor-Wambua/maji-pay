import { useEffect, useSyncExternalStore } from 'react';
import { BASE } from './api.ts';
import { acquireDatabaseLock } from './runtime/lock.ts';
import { indexedDbStore, type SaveStatus } from './runtime/persistence.ts';
import { restoreSessions } from './session.ts';

/**
 * The in-page server (SQLite as WebAssembly, the Hono app, the services) is loaded only when a view needs it. The
 * home page and the guide are plain pages: a first visit downloads about 100 KB, not the 400 KB of the database
 * engine. Opening the office or a parent page starts the runtime and shows what it is doing.
 */
export interface RuntimeInfo {
  reset: () => Promise<void>;
  timings: { engine: number; load: number; seed: number };
  fresh: boolean;
}

export type RuntimeState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; info: RuntimeInfo }
  | { kind: 'busy' }
  | { kind: 'lost' }
  | { kind: 'failed'; message: string };

let state: RuntimeState = { kind: 'idle' };
let saved: SaveStatus = 'saved';
let starting: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const set = (s: RuntimeState) => {
  state = s;
  emit();
};

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
export const useRuntimeState = (): RuntimeState => useSyncExternalStore(subscribe, () => state);
export const useSaveStatus = (): SaveStatus => useSyncExternalStore(subscribe, () => saved);

/** Starts the runtime once. `steal` takes the database from another tab of this browser. */
export function ensureRuntime(steal = false): Promise<void> {
  if (state.kind === 'ready') return Promise.resolve();
  if (starting && !steal) return starting;
  starting = (async () => {
    set({ kind: 'loading' });
    const lock = await acquireDatabaseLock({ steal, onLost: () => set({ kind: 'lost' }) });
    if (lock === 'busy') {
      set({ kind: 'busy' });
      return;
    }
    try {
      const { startRuntime } = await import('./runtime/start.ts');
      const rt = await startRuntime({
        base: BASE,
        onStatus: (s) => {
          saved = s;
          emit();
        },
      });
      await restoreSessions();
      set({ kind: 'ready', info: { reset: rt.reset, timings: rt.timings, fresh: rt.fresh } });
    } catch (err) {
      console.error(err);
      set({ kind: 'failed', message: err instanceof Error ? err.message : '' });
    } finally {
      starting = null;
    }
  })();
  return starting;
}

/** Deletes what the demo holds in this browser and reloads. Works whether or not the runtime has started. */
export async function resetDemo(): Promise<void> {
  if (state.kind === 'ready') return state.info.reset();
  try {
    await indexedDbStore().clear();
  } catch {
    /* nothing stored, or storage is blocked */
  }
  try {
    sessionStorage.clear();
  } catch {
    /* nothing to clear */
  }
  location.reload();
}

/** Downloads the runtime ahead of a click, when a visitor points at a link that will need it. Starts nothing. */
let warmed = false;
export function warmRuntime(): void {
  if (warmed) return;
  warmed = true;
  void import('./runtime/start.ts');
}

/** Starts the runtime in the background while a page that does not need it yet (a sign-in form) is on screen. */
export function useStartRuntime(): void {
  useEffect(() => {
    void ensureRuntime();
  }, []);
}

/** Waits for the runtime. Resolves to a plain message when it cannot be had (another tab holds it, or it failed). */
export async function runtimeOrMessage(): Promise<string | null> {
  await ensureRuntime();
  const s = state;
  if (s.kind === 'ready') return null;
  if (s.kind === 'busy' || s.kind === 'lost')
    return 'The demo is open in another tab of this browser. Use that tab, or reload this one and choose Use this tab.';
  return 'The demo could not start in this browser. It needs a recent browser with WebAssembly.';
}
