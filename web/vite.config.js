import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: { host: '127.0.0.1', port: 5174, strictPort: true },
  // Tests that need a real browser are in tests/browser and run with Playwright.
  test: { include: ['client/**/*.test.js', 'shared/**/*.test.js'] },
});
