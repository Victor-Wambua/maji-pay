import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Persister, type BlobStore, type SaveStatus } from '../src/web/runtime/persistence.ts';
import {
  watchForUpdate,
  type UpdateWatchTarget,
  type VisibilitySource,
} from '../src/web/runtime/swUpdate.ts';
import { CookieJar } from '../src/web/runtime/fetchAdapter.ts';

const bytes = (n: number) => new Uint8Array([n]);

function store(opts: { failSave?: () => boolean } = {}): BlobStore & { saved: number[]; cleared: number } {
  const s = {
    saved: [] as number[],
    cleared: 0,
    load: async () => null,
    save: async (b: Uint8Array) => {
      if (opts.failSave?.()) throw new Error('QuotaExceededError');
      s.saved.push(b[0] as number);
    },
    clear: async () => void s.cleared++,
  };
  return s;
}

describe('saving the demo database in the browser', () => {
  test('a change is saved, once, and the status goes unsaved then saved', async () => {
    const st = store();
    const seen: SaveStatus[] = [];
    let v = 1;
    const p = new Persister(
      st,
      () => bytes(v),
      (s) => seen.push(s),
      10_000,
    );
    p.touch();
    p.touch();
    v = 2;
    await p.flush();
    await p.flush(); // nothing changed since: nothing is written
    assert.deepEqual(st.saved, [2]);
    assert.deepEqual(seen, ['unsaved', 'saved']);
  });

  test('when the browser refuses to store (full, blocked, private), the status says so and the next change tries again', async () => {
    let fail = true;
    const st = store({ failSave: () => fail });
    const seen: SaveStatus[] = [];
    const p = new Persister(
      st,
      () => bytes(1),
      (s) => seen.push(s),
      10_000,
    );
    p.touch();
    await p.flush();
    assert.equal(p.status, 'unavailable');
    fail = false;
    p.touch();
    await p.flush();
    assert.equal(p.status, 'saved');
    assert.deepEqual(seen, ['unsaved', 'unavailable', 'saved']);
  });

  test('stop ends saving, so a late save cannot bring back what a reset just deleted', async () => {
    const st = store();
    const p = new Persister(
      st,
      () => bytes(1),
      () => undefined,
      10_000,
    );
    p.touch();
    await p.stop();
    p.touch();
    await p.flush();
    assert.deepEqual(st.saved, []);
  });

  test('a timer saves without anyone asking, and writes never overlap', async () => {
    const st = store();
    const p = new Persister(
      st,
      () => bytes(7),
      () => undefined,
      5,
    );
    p.touch();
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(st.saved, [7]);
  });
});

describe('the cookie jar the in-page server uses', () => {
  const mem = (): Storage => {
    const m = new Map<string, string>();
    return {
      getItem: (k) => m.get(k) ?? null,
      setItem: (k, v) => void m.set(k, v),
      removeItem: (k) => void m.delete(k),
      clear: () => m.clear(),
      key: () => null,
      length: 0,
    };
  };

  test('keeps cookies the server sets, sends them back, honours deletion, and survives a reload through storage', () => {
    const storage = mem();
    const jar = new CookieJar(storage);
    jar.apply(JSON.stringify({ name: 'ada_session', value: 'a b', maxAge: 100 }));
    assert.equal(jar.header(), 'ada_session=a%20b');
    assert.equal(new CookieJar(storage).header(), 'ada_session=a%20b');
    jar.apply(JSON.stringify({ name: 'ada_session', value: '', maxAge: 0 }));
    assert.equal(jar.header(), '');
    jar.apply(null);
    jar.apply(JSON.stringify({ name: 'x', value: '1', maxAge: 5 }));
    jar.clear();
    assert.equal(new CookieJar(storage).header(), '');
  });

  test('works with no storage at all, and with storage that throws', () => {
    const jar = new CookieJar(null);
    jar.apply(JSON.stringify({ name: 'a', value: 'b', maxAge: 5 }));
    assert.equal(jar.header(), 'a=b');
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage;
    const j2 = new CookieJar(broken);
    j2.apply(JSON.stringify({ name: 'a', value: 'b', maxAge: 5 }));
    assert.equal(j2.header(), 'a=b');
    j2.clear();
  });
});

describe('telling a returning visitor a new version is ready', () => {
  const setup = (hadController: boolean) => {
    const listeners: Record<string, (() => void)[]> = {};
    const target: UpdateWatchTarget = {
      controller: hadController ? ({} as ServiceWorker) : null,
      addEventListener: (t, l) => void (listeners[t] = [...(listeners[t] ?? []), l]),
    };
    const doc = {
      visibilityState: 'visible' as DocumentVisibilityState,
      addEventListener: (_: 'visibilitychange', l: () => void) =>
        void (listeners.visibilitychange = [...(listeners.visibilitychange ?? []), l]),
    } satisfies VisibilitySource;
    let updates = 0;
    let checks = 0;
    watchForUpdate(target, { update: async () => void checks++ }, () => void updates++, doc);
    return {
      fire: (t: string) => listeners[t]?.forEach((l) => l()),
      updates: () => updates,
      checks: () => checks,
      doc,
    };
  };

  test('a new worker taking over a page that already had one is announced once', () => {
    const w = setup(true);
    w.fire('controllerchange');
    w.fire('controllerchange');
    assert.equal(w.updates(), 1);
  });

  test('a first-ever visit is not an update', () => {
    const w = setup(false);
    w.fire('controllerchange');
    assert.equal(w.updates(), 0);
  });

  test('coming back to a long-open tab asks the browser to look for a new worker', () => {
    const w = setup(true);
    w.fire('visibilitychange');
    assert.equal(w.checks(), 1);
    w.doc.visibilityState = 'hidden' as never;
    w.fire('visibilitychange');
    assert.equal(w.checks(), 1);
  });
});
