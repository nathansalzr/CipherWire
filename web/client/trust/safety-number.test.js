import { expect, test } from 'vitest';
import { flipBit } from '../crypto/testing.js';
import { safetyNumber } from './safety-number.js';

const from = (start) => Uint8Array.from({ length: 32 }, (_, i) => start + i);
const [alice, bob] = [from(0), from(32)];

// Calculated separately with Python's hashlib.
test('known answer', async () => {
  expect(await safetyNumber(alice, bob)).toBe('53990 30114 87685 78611 27081 45017 49959 45447 48934 73824 47766 28857');
});

// Two keys that only differ in their last byte, and a group that starts with a zero.
test('known answer for the awkward cases, from both sides', async () => {
  const [one, two] = [new Uint8Array(32).fill(7), new Uint8Array(32).fill(7)];
  two[31] = 0;
  expect(await safetyNumber(one, two)).toBe('90860 74235 63548 78042 05133 84662 69581 57303 56166 09447 10435 92656');
  expect(await safetyNumber(two, one)).toBe('90860 74235 63548 78042 05133 84662 69581 57303 56166 09447 10435 92656');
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
