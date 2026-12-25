import { expect, test } from 'vitest';
import { createRoomSecret } from '../crypto/room.js';
import { inviteLink, readInvite } from './invite.js';

const secret = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);

test('a link carries the secret after the #, and gives it back', () => {
  const link = new URL(inviteLink('https://chat.example', secret));
  expect(link.origin).toBe('https://chat.example');
  expect(link.pathname + link.search).toBe('/'); // the part a server gets to see
  expect(readInvite(link.hash)).toEqual(secret);
});

test('works for any secret', () => {
  for (let i = 0; i < 200; i += 1) {
    const random = createRoomSecret();
    expect(readInvite(new URL(inviteLink('http://localhost:8080', random)).hash)).toEqual(random);
  }
});

// Calculated separately with Python's base64 module. If this fails, existing links stop working.
test('known answer', () => {
  expect(inviteLink('http://localhost', secret)).toBe('http://localhost/#__79_Pv6-fj39vX08_Lx8O_u7ezr6uno5-bl5OPi4eA');
});

test.each([
  ['nothing', ''],
  ['only the #', '#'],
  ['another word', '#about'],
  ['a cut link', `#${'A'.repeat(42)}`],
  ['a longer link', `#${'A'.repeat(44)}`],
  ['other characters', `#${'A'.repeat(42)}!`],
  ['a last letter no link of ours can have', `#${'A'.repeat(42)}B`],
])('%s is not an invite', (_label, hash) => {
  expect(readInvite(hash)).toBeNull();
});
