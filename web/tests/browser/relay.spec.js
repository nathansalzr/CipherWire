import { expect, test } from '@playwright/test';

// The built page, served by the real relay as `npm start` does.
test.use({ baseURL: 'http://localhost:5175' });

test('the start page sends an encrypted message through the relay, within its own policy', async ({ page }) => {
  const problems = [];
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(error.message));
  const frames = [];
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => frames.push(Buffer.from(payload).toString('latin1'))));
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('It works: a message went through the relay encrypted and came out right.');
  expect(problems).toEqual([]);
  expect(frames.join()).toContain('join');
  expect(frames.join()).not.toContain('Hello from CipherWire');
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
