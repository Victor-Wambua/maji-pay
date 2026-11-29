import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { BASE } from './api.ts';
import { watchForUpdate } from './runtime/swUpdate.ts';
import './styles/tokens.css';
import './styles/app.css';
import './styles/print.css';

// The skip link's #main would be read as a route in hash mode, so it moves focus by hand.
document.getElementById('skip-link')?.addEventListener('click', (e) => {
  e.preventDefault();
  document.getElementById('main')?.focus();
});

/**
 * Registers the offline worker once the visitor has done something, or after a quiet 15 seconds. It then downloads
 * every file for offline use, which would compete with the first view if it started at once.
 */
function registerWorkerLater(onUpdate: () => void): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    navigator.serviceWorker
      .register(`${BASE}sw.js`)
      .then((reg) => watchForUpdate(navigator.serviceWorker, reg, onUpdate))
      .catch(() => undefined);
  };
  for (const e of ['pointerdown', 'keydown', 'touchstart'] as const)
    window.addEventListener(e, go, { once: true, passive: true });
  setTimeout(go, 15_000);
}

function Root() {
  const [update, setUpdate] = useState(false);
  useEffect(() => {
    document.getElementById('boot')?.remove();
    registerWorkerLater(() => setUpdate(true));
  }, []);
  return <App update={update} />;
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
