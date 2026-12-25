import { expect, test } from '@playwright/test';
import { ANDROID_ONLY } from './people.js';

// The built page, served by the real relay as `npm start` does.
test.use({ baseURL: 'http://localhost:5175' });

test('npm start serves a page that starts a chat, within its own policy', async ({ page }) => {
  const problems = [];
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type()) && !ANDROID_ONLY.test(message.text())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Start a chat' }).click();
  await expect(page.getByRole('status')).toContainText('Waiting for the other person');
  // WebKit remarks that shared memory is off. Nothing here uses it.
  expect(problems.filter((text) => !text.includes('SharedArrayBuffer'))).toEqual([]);
});

test('the policy stops scripts written into the page', async ({ page }) => {
  await page.goto('/');
  const outcome = await page.evaluate(() => {
    const script = document.createElement('script');
    try {
      script.textContent = 'window.broken = true';
      document.body.append(script);
    } catch {
      // Trusted Types refuses even to write it
    }
    return window.broken ?? 'stopped';
  });
  expect(outcome).toBe('stopped');
});

test('another site cannot show the page in a frame', async ({ page }) => {
  // If the page were shown, it would fetch its script.
  let scripts = 0;
  page.on('request', (request) => { if (/5175.*\.js$/.test(request.url())) scripts += 1; });
  await page.goto('http://127.0.0.1:5174/tests/browser/blank.html');
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.src = 'http://localhost:5175/';
    document.body.append(frame);
  });
  await page.waitForTimeout(1000);
  expect(scripts).toBe(0);
  await page.goto('/');
  await expect.poll(() => scripts).toBeGreaterThan(0); // opened directly, it does
});

test('another site cannot use the relay', async ({ page }) => {
  await page.goto('http://127.0.0.1:5174/tests/browser/blank.html');
  const outcome = await page.evaluate(() => new Promise((resolve) => {
    const socket = new WebSocket('ws://localhost:5175/ws');
    socket.onopen = () => resolve('connected');
    socket.onclose = () => resolve('refused');
  }));
  expect(outcome).toBe('refused');
});
