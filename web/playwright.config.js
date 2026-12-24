import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Playwright's usual folder for its browsers is in the user's profile. A copy in here goes first.
const local = path.resolve('node_modules/.browsers');
if (existsSync(local)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= local;

const address = 'http://127.0.0.1:5174';

export default defineConfig({
  testDir: 'tests/browser',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  use: { baseURL: address },
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
  ],
  webServer: [
    { command: 'npx vite', url: `${address}/tests/browser/blank.html`, reuseExistingServer: false },
    { command: 'npm start', url: 'http://localhost:5175/healthz', env: { PORT: '5175' }, reuseExistingServer: false },
  ],
});
