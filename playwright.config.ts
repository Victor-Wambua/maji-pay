import { defineConfig } from '@playwright/test';

const executablePath = process.env.CHROME_PATH;
const port = 4817;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    serviceWorkers: 'block',
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  projects: [
    { name: 'chromium' },
    ...(process.env.MAJI_ALL_ENGINES
      ? [
          { name: 'firefox', use: { browserName: 'firefox' as const, launchOptions: {} } },
          { name: 'webkit', use: { browserName: 'webkit' as const, launchOptions: {} } },
        ]
      : []),
  ],
  webServer: {
    command: `npm run build && npx vite preview --port ${port} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
