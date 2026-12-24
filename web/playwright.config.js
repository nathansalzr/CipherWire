import { defineConfig, devices } from '@playwright/test';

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
  webServer: { command: 'npx vite', url: `${address}/tests/browser/blank.html`, reuseExistingServer: false },
});
