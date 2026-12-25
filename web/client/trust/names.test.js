import { expect, test } from 'vitest';
import { person } from '../chat/testing.js';
import { createRoomSecret } from '../crypto/room.js';
import { cleanName } from './contacts.js';

test.each([
  ['Sam', 'Sam'],
  ['  Sam \n  Jones ', 'Sam Jones'],
  ['Zoë 李 🔐', 'Zoë 李 🔐'],
  ['', null],
  [' \t\n', null],
  ['Sam\u202egnip', 'Samgnip'], // no turning the line around
  ['S\u0000am\u200b', 'Sam'],
  ['x'.repeat(60), 'x'.repeat(40)],
  ['🔐'.repeat(60), '🔐'.repeat(40)], // never half of one
])('a name is one short, plain line (%#)', (text, name) => {
  expect(cleanName(text)).toBe(name);
});

test('a name is kept with its chat, can be taken back, and survives comparing numbers', async () => {
  const { contacts, store } = await person();
  const { id } = await contacts.saveRoom(createRoomSecret());
  expect((await contacts.about(id)).name).toBeNull();
  await contacts.rename(id, ' Sam ');
  expect((await contacts.about(id)).name).toBe('Sam');
  expect((await contacts.list())[0].name).toBe('Sam');
  const [peerKey, ownKey] = [new Uint8Array(32).fill(5), new Uint8Array(32).fill(6)];
  await store.change(['identity'], (tx) => tx.put('identity', 'me', { publicKey: ownKey }));
  await contacts.meet(id, { peerKey, ownKey });
  await contacts.confirmCompared(id, { peerKey, ownKey });
  await contacts.dismissStranger(id);
  expect((await contacts.about(id)).name).toBe('Sam');
  await contacts.rename(id, '');
  expect((await contacts.about(id)).name).toBeNull();
});

test('a chat that is gone can not be named back into being', async () => {
  const { contacts, store } = await person();
  const { id } = await contacts.saveRoom(createRoomSecret());
  await contacts.endRoom(id);
  await expect(contacts.rename(id, 'Sam')).rejects.toThrow('ended');
  expect(await store.get('rooms', id)).toEqual({ ended: true });
});
