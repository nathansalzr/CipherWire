import { expect, test } from 'vitest';
import { flipBit } from '../crypto/testing.js';
import { safetyNumber } from './safety-number.js';

const from = (start) => Uint8Array.from({ length: 32 }, (_, i) => start + i);
const [alice, bob] = [from(0), from(32)];

// Calculated separately with Python's hashlib.
test('known answer', async () => {
  expect(await safetyNumber(alice, bob)).toBe('02048 15206 65478 22129 04547 87812 76941 94681 46297 95821 64276 33972');
});

// Two keys that only differ in their last byte.
test('known answer for the awkward cases, from both sides', async () => {
  const [one, two] = [new Uint8Array(32).fill(7), new Uint8Array(32).fill(7)];
  two[31] = 0;
  expect(await safetyNumber(one, two)).toBe('30192 47368 99687 59067 96335 48548 54971 65379 01024 43042 50620 90726');
  expect(await safetyNumber(two, one)).toBe('30192 47368 99687 59067 96335 48548 54971 65379 01024 43042 50620 90726');
});

test('both people see the same number', async () => {
  expect(await safetyNumber(bob, alice)).toBe(await safetyNumber(alice, bob));
});

test('is twelve groups of five digits', async () => {
  expect(await safetyNumber(alice, bob)).toMatch(/^\d{5}( \d{5}){11}$/);
});

test('one changed bit in either key gives another number', async () => {
  const number = await safetyNumber(alice, bob);
  expect(await safetyNumber(flipBit(alice, 31), bob)).not.toBe(number);
  expect(await safetyNumber(alice, flipBit(bob, 0))).not.toBe(number);
});

test('refuses anything that is not two keys', async () => {
  await expect(safetyNumber(alice, bob.slice(1))).rejects.toThrow('32 bytes');
  await expect(safetyNumber(undefined, bob)).rejects.toThrow('32 bytes');
});
