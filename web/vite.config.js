import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: { host: '127.0.0.1', port: 5174, strictPort: true },
  build: {
    assetsInlineLimit: 0, // the page's policy only allows real files
    chunkSizeWarningLimit: 700, // tests/budget.js checks the sizes
  },
  // Tests that need a real browser are in tests/browser and run with Playwright.
  test: { include: ['client/**/*.test.js', 'relay/**/*.test.js', 'shared/**/*.test.js', 'tests/*.test.js'] },
});
