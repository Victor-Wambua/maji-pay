/**
 * Keeps the demo's database across reloads. The bytes go to IndexedDB. If the browser will not let us (a private
 * window, blocked site data, a full disk) the demo keeps running from memory and says so: nothing is dropped silently.
 */
export interface BlobStore {
  load(): Promise<Uint8Array | null>;
  save(bytes: Uint8Array): Promise<void>;
  clear(): Promise<void>;
}

export type SaveStatus = 'saved' | 'unsaved' | 'unavailable';

const DB_NAME = 'maji-pay';
const STORE = 'blobs';
const KEY = 'database';

function open(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB could not be opened'));
    req.onblocked = () => reject(new Error('IndexedDB is blocked'));
  });
}

function run<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
  });
}

export function indexedDbStore(factory: IDBFactory = indexedDB): BlobStore {
  return {
    async load() {
      const db = await open(factory);
      try {
        const v = await run<unknown>(db, 'readonly', (s) => s.get(KEY));
        return v instanceof Uint8Array ? v : null;
      } finally {
        db.close();
      }
    },
    async save(bytes) {
      const db = await open(factory);
      try {
        await run(db, 'readwrite', (s) => s.put(bytes, KEY));
      } finally {
        db.close();
      }
    },
    async clear() {
      const db = await open(factory);
      try {
        await run(db, 'readwrite', (s) => s.delete(KEY));
      } finally {
        db.close();
      }
    },
  };
}

/** Saves after changes, at most once per `delayMs`, never two at a time, and reports whether the last save worked. */
export class Persister {
  status: SaveStatus = 'saved';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private dirty = false;
  private stopped = false;
  private readonly store: BlobStore;
  private readonly read: () => Uint8Array;
  private readonly delayMs: number;
  private readonly onStatus: (s: SaveStatus) => void;

  constructor(
    store: BlobStore,
    read: () => Uint8Array,
    onStatus: (s: SaveStatus) => void = () => undefined,
    delayMs = 400,
  ) {
    this.store = store;
    this.read = read;
    this.onStatus = onStatus;
    this.delayMs = delayMs;
  }

  /** Call after any change. */
  touch(): void {
    if (this.stopped) return;
    this.dirty = true;
    if (this.status === 'saved') this.set('unsaved');
    if (this.timer === null) this.timer = setTimeout(() => void this.flush(), this.delayMs);
  }

  /** Writes now (also on hiding the page, so a close right after a change is not lost). */
  /** Ends all saving (used by Reset, so a late save cannot bring back what was just deleted). */
  async stop(): Promise<void> {
    this.stopped = true;
    this.dirty = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.running) await this.running;
  }

  async flush(): Promise<void> {
    if (this.stopped) return;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.running) await this.running;
    if (!this.dirty) return;
    this.dirty = false;
    this.running = (async () => {
      try {
        await this.store.save(this.read());
        this.set('saved');
      } catch {
        this.dirty = true;
        this.set('unavailable');
      }
    })();
    await this.running;
    this.running = null;
  }

  private set(s: SaveStatus): void {
    if (this.status !== s) {
      this.status = s;
      this.onStatus(s);
    }
  }
}
