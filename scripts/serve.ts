/** Starts `vite preview` for the scripts when nothing is serving yet. Returns a stop function. */
import { spawn } from 'node:child_process';

export const BASE = process.env.MAJI_URL ?? 'http://127.0.0.1:4817';

export async function ensureServer(): Promise<() => void> {
  const up = () =>
    fetch(BASE).then(
      (r) => r.ok,
      () => false,
    );
  if (await up()) return () => undefined;
  const child = spawn(
    'npx',
    ['vite', 'preview', '--port', new URL(BASE).port, '--strictPort', '--host', '127.0.0.1'],
    { stdio: 'ignore' },
  );
  for (let i = 0; i < 60; i++) {
    if (await up()) return () => void child.kill();
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error(`The preview server did not start at ${BASE}. Run "npm run build" first.`);
}
