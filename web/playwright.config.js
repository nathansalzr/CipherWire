import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { PORTS } from './tests/browser/ports.js';

// Playwright's usual folder for its browsers is in the user's profile. A copy in here goes first.
const local = path.resolve('node_modules/.browsers');
if (existsSync(local)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= local;

// Brave changes what pages can see of the device, so it is worth a run of its own. It is used only
// when BRAVE says where the program is, and with an empty profile.
const brave = process.env.BRAVE;

const address = `http://127.0.0.1:${PORTS.modules}`;

export default defineConfig({
  testDir: 'tests/browser',
  fullyParallel: true,
  // WebKit on GitHub's computers can need more than 20 seconds for a chat that takes 3 elsewhere.
  timeout: process.env.CI ? 60_000 : 20_000,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  use: { baseURL: address },
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
    ...(brave ? [{ name: 'brave', use: { ...devices['Desktop Chrome'], launchOptions: { executablePath: brave } } }] : []),
  ],
  webServer: [
    { command: `npx vite --port ${PORTS.modules}`, url: `${address}/tests/browser/blank.html`, reuseExistingServer: false },
    { command: 'npm start', url: `http://localhost:${PORTS.relay}/healthz`, env: { PORT: String(PORTS.relay) }, reuseExistingServer: false },
    // The same page and relay with room for many tests at once.
    { command: 'npx vite build --outDir node_modules/.test-site --emptyOutDir && node tests/browser/server.js', url: `http://localhost:${PORTS.site}/healthz`, reuseExistingServer: false },
  ],
});
