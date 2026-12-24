import { expect, test, vi } from 'vitest';
import { Addresses, Allowance, addressGroup } from './addresses.js';

test.each([
  ['203.0.113.9', '203.0.113.9'],
  ['2001:db8:1:2::1', '2001:db8:1:2'],
  ['2001:0DB8:0001:0002:ffff:1:2:3', '2001:db8:1:2'],
  ['2001:db8::1', '2001:db8:0:0'],
  ['::1', '0:0:0:0'],
  ['fe80::1%eth0', 'fe80:0:0:0'],
  [undefined, 'unknown'],
  ['203.0.113.9, 10.0.0.1', 'unknown'],
])('%s counts as %s', (address, group) => {
  expect(addressGroup(address)).toBe(group);
});

test('IPv4 addresses written as IPv6 stay apart', () => {
  expect(addressGroup('::ffff:203.0.113.1')).not.toBe(addressGroup('::ffff:203.0.113.2'));
});

test('an allowance gives a burst, then refills slowly, never beyond the burst', () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const allowance = new Allowance(2, 3);
  const taken = () => { let n = 0; while (allowance.take()) n += 1; return n; };
  expect(taken()).toBe(3);
  vi.advanceTimersByTime(1000);
  expect(taken()).toBe(2);
  vi.advanceTimersByTime(60_000);
  expect(taken()).toBe(3);
  vi.useRealTimers();
});

test('an address is forgotten once it left and its joins no longer matter', () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const addresses = new Addresses(30);
  const entry = addresses.get('203.0.113.1');
  entry.connections = 1;
  entry.joins.take();
  vi.advanceTimersByTime(60_000);
  addresses.sweep();
  expect(addresses.remembered).toBe(1); // still connected
  entry.connections = 0;
  entry.joins.take();
  addresses.sweep();
  expect(addresses.remembered).toBe(1); // reconnecting must not reset the limit
  vi.advanceTimersByTime(60_000);
  addresses.sweep();
  expect(addresses.remembered).toBe(0);
  vi.useRealTimers();
});
