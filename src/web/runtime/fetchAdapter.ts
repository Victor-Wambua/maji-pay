/** What the adapter needs from the server app: Hono's `request`. */
export interface Requestable {
  request(input: string, init?: RequestInit): Response | Promise<Response>;
}

/** The browser's cookie jar, for the in-page server. See src/server/http/cookies.ts for why it exists. */
export class CookieJar {
  private readonly jar = new Map<string, string>();
  private readonly storage: Storage | null;
  private readonly key: string;
  constructor(storage: Storage | null, key = 'maji.jar') {
    this.storage = storage;
    this.key = key;
    try {
      const raw = storage?.getItem(key);
      if (raw)
        for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, string>)) this.jar.set(k, v);
    } catch {
      /* a blocked or corrupt store just means signing in again */
    }
  }
  header(): string {
    return [...this.jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
  }
  apply(setHeader: string | null): void {
    if (!setHeader) return;
    for (const c of JSON.parse(`[${setHeader}]`) as { name: string; value: string; maxAge: number }[]) {
      if (c.maxAge === 0) this.jar.delete(c.name);
      else this.jar.set(c.name, c.value);
    }
    try {
      this.storage?.setItem(this.key, JSON.stringify(Object.fromEntries(this.jar)));
    } catch {
      /* the session then lasts until the page is reloaded */
    }
  }
  clear(): void {
    this.jar.clear();
    try {
      this.storage?.removeItem(this.key);
    } catch {
      /* nothing to clear */
    }
  }
}

/**
 * Answers the page's own `fetch('<base>api/...')` calls with the Hono app running in the page, the way a browser
 * would get them answered by a server. Every other request (scripts, styles, the SQLite WASM file, and the two
 * payment-gateway calls the server code makes) goes to the network as normal.
 */
export function installApi(
  app: Requestable,
  base: string,
  jar: CookieJar,
  afterRequest: () => Promise<void>,
): void {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const prefix = new URL(`${base}api/`, location.href).pathname;
    if (url.origin !== location.origin || !url.pathname.startsWith(prefix)) return realFetch(input, init);
    const headers = new Headers(req.headers);
    headers.set('x-maji-cookie', jar.header());
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text();
    const res = await app.request(`http://maji.local/api/${url.pathname.slice(prefix.length)}${url.search}`, {
      method: req.method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: req.signal,
    });
    jar.apply(res.headers.get('x-maji-set-cookie'));
    // The page only sees an answer once whatever it changed has been saved, so a reload right after cannot lose it.
    await afterRequest();
    return res;
  };
}
