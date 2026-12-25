import { expect, test } from '@playwright/test';
import { ANDROID_ONLY } from './people.js';
import { PORTS } from './ports.js';

// The built page, served by the real relay as `npm start` does.
const relay = `http://localhost:${PORTS.relay}`;
test.use({ baseURL: relay });

test('npm start serves a page that starts a chat, within its own policy', async ({ page }) => {
  const problems = [];
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type()) && !ANDROID_ONLY.test(message.text())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Start a chat' }).click();
  await expect(page.getByRole('status')).toContainText('Waiting for the other person');
  // WebKit remarks that shared memory is off. Nothing here uses it.
  // Firefox has remarks about how the 3D library fills its pictures.
  expect(problems.filter((text) => !/SharedArrayBuffer|WebGL/.test(text))).toEqual([]);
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
  page.on('request', (request) => { if (request.url().startsWith(relay) && request.url().endsWith('.js')) scripts += 1; });
  await page.goto(`http://127.0.0.1:${PORTS.modules}/tests/browser/blank.html`);
  await page.evaluate((address) => {
    const frame = document.createElement('iframe');
    frame.src = address;
    document.body.append(frame);
  }, relay);
  await page.waitForTimeout(1000);
  expect(scripts).toBe(0);
  await page.goto('/');
  await expect.poll(() => scripts).toBeGreaterThan(0); // opened directly, it does
});

test('another site cannot use the relay', async ({ page }) => {
  await page.goto(`http://127.0.0.1:${PORTS.modules}/tests/browser/blank.html`);
  const outcome = await page.evaluate((address) => new Promise((resolve) => {
    const socket = new WebSocket(address);
    socket.onopen = () => resolve('connected');
    socket.onclose = () => resolve('refused');
  }), `${relay.replace('http', 'ws')}/ws`);
  expect(outcome).toBe('refused');
});
