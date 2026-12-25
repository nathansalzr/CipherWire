import { expect, test } from 'vitest';
import { cordPath, endOf, step } from './cord.js';

test('the cord hangs lower the more slack it has', () => {
  const lowest = (to) => Math.max(...cordPath([0, 0], to, 300, 1000).match(/-?[\d.]+/g).filter((_, i) => i % 2 === 1).map(Number));
  expect(lowest([100, 0])).toBeGreaterThan(lowest([250, 0]));
  expect(lowest([299, 0])).toBeLessThan(40);
});

test.each([[[0, 0], [10, 0]], [[0, 0], [10, 90]], [[0, 90], [300, 10]]])('the cord never hangs below the floor (%#)', (from, to) => {
  const [, y1, , c1, , c2, , y2] = cordPath(from, to, 5000, 120).match(/-?[\d.]+/g).map(Number);
  for (let t = 0; t <= 1; t += 0.05) {
    const y = (1 - t) ** 3 * y1 + 3 * (1 - t) ** 2 * t * c1 + 3 * (1 - t) * t ** 2 * c2 + t ** 3 * y2;
    expect(y).toBeLessThanOrEqual(121);
  }
});

// The picture may never say more than the words beside it.
test.each([
  ['connecting', null, false], ['waiting', null, false], ['securing', null, false], ['lost', null, false], ['stopped', null, false],
  ['open', 'unverified', true], ['open', 'verified', true], ['open', 'changed', false],
])('%s, %s: plugged in is %s', (status, trust, plugged) => {
  expect(endOf({ status, trust }) === 'in').toBe(plugged);
});

test('the plug settles where it should, and does not swing for ever', () => {
  let now = { x: 0, y: 0, angle: 0, vx: 0, vy: 0, va: 0 };
  const goal = { x: 200, y: 50, angle: 90 };
  let frames = 0;
  while (!now.still && frames < 1000) {
    now = step(now, goal, 1 / 60);
    frames += 1;
  }
  expect(now).toMatchObject(goal);
  expect(frames / 60).toBeLessThan(1.6);
});

test('a long pause between two frames does not throw the plug away', () => {
  const now = step({ x: 0, y: 0, angle: 0, vx: 0, vy: 0, va: 0 }, { x: 200, y: 50, angle: 0 }, 30);
  expect(Math.abs(now.x)).toBeLessThan(400);
});
