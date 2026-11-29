import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { createServer } from '../../server/bootstrap.ts';
import { storedSchemaVersion } from '../../server/db/init.ts';
import { SCHEMA_VERSION } from '../../server/db/schema.ts';
import { openSqlJs } from '../../server/db/sqljs.ts';
import type { Db } from '../../server/db/types.ts';
import { seedDemo } from '../../server/seed.ts';
import { TravelClock } from '../../shared/time.ts';
import { CookieJar, installApi } from './fetchAdapter.ts';
import { indexedDbStore, Persister, type BlobStore, type SaveStatus } from './persistence.ts';

export interface Runtime {
  /** True when this visit started from a fresh sample school (nothing was stored, or it was out of date). */
  fresh: boolean;
  persister: Persister;
  jar: CookieJar;
  /** Deletes everything this demo holds in the browser and starts again. */
  reset(): Promise<void>;
  /** Milliseconds the start took, split up, for the performance notes. */
  timings: { engine: number; load: number; seed: number };
}

export interface RuntimeOptions {
  base: string;
  onStatus: (s: SaveStatus) => void;
  store?: BlobStore;
}

/** Memory-only store, used when the browser has no IndexedDB or refuses it. */
const memoryStore = (): BlobStore => {
  let held: Uint8Array | null = null;
  return {
    load: async () => held,
    save: async (b) => void (held = b),
    clear: async () => void (held = null),
  };
};

export async function startRuntime(opts: RuntimeOptions): Promise<Runtime> {
  performance.mark('maji:start');
  const t0 = performance.now();
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  const t1 = performance.now();
  performance.mark('maji:engine-ready');

  let store: BlobStore = opts.store ?? (typeof indexedDB === 'undefined' ? memoryStore() : indexedDbStore());
  let stored: Uint8Array | null = null;
  let storageOk = true;
  try {
    stored = await store.load();
  } catch {
    storageOk = false;
    store = memoryStore();
  }

  let persister: Persister | null = null;
  const touch = () => persister?.touch();
  let db: Db | null = null;
  if (stored) {
    try {
      const candidate = openSqlJs(SQL, stored, touch);
      if (storedSchemaVersion(candidate) === SCHEMA_VERSION) db = candidate;
      else candidate.close();
    } catch {
      db = null; // the stored bytes are not a database we can read: start again rather than fail
    }
  }
  const fresh = db === null;
  const live: Db = db ?? openSqlJs(SQL, undefined, touch);
  const t2 = performance.now();

  const clock = new TravelClock();
  const { ctx, app } = createServer({ db: live, clock, cookieMode: 'bridge' });
  if (fresh) await seedDemo(ctx, clock);
  const t3 = performance.now();
  performance.mark('maji:seeded');

  const saver = new Persister(store, () => live.export(), opts.onStatus);
  persister = saver;
  if (!storageOk) opts.onStatus('unavailable');
  const jar = new CookieJar(typeof sessionStorage === 'undefined' ? null : sessionStorage);
  installApi(app, opts.base, jar, () => saver.flush());
  if (fresh) saver.touch();

  // A change made just before the tab is closed or hidden must not be lost.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void saver.flush();
  });
  window.addEventListener('pagehide', () => void saver.flush());

  return {
    fresh,
    persister: saver,
    jar,
    async reset() {
      await saver.stop();
      try {
        await store.clear();
      } catch {
        /* nothing stored, or storage is blocked: reloading still starts from a fresh seed */
      }
      jar.clear();
      try {
        sessionStorage.clear();
      } catch {
        /* nothing to clear */
      }
      location.reload();
    },
    timings: { engine: Math.round(t1 - t0), load: Math.round(t2 - t1), seed: Math.round(t3 - t2) },
  };
}
