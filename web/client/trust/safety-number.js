// The number two people compare to be sure nobody is between them. Made from both identity
// keys, in an order that doesn't depend on who is asking, so both see the same one.
import { PROTOCOL } from '../../shared/protocol.js';
import { concat, requireBytes, utf8 } from '../crypto/bytes.js';
import { KEY_BYTES } from '../crypto/x25519.js';

// Someone in between can pick their own keys, and try many until a few groups happen to be the
// same. These rounds make each try slow. More would help little, and opening a chat waits for
// them. What really counts is that people compare all of the groups.
const ROUNDS = 50_000;
const GROUPS = 12;
const GROUP_BYTES = 5; // 40 bits for each number below 100,000, so every number is as likely

function inOrder(a, b) {
  const i = a.findIndex((byte, at) => byte !== b[at]);
  return i === -1 || a[i] < b[i] ? [a, b] : [b, a];
}

export async function safetyNumber(keyA, keyB) {
  requireBytes(keyA, KEY_BYTES, 'public key');
  requireBytes(keyB, KEY_BYTES, 'public key');
  const both = await crypto.subtle.importKey('raw', concat(...inOrder(keyA, keyB)), 'PBKDF2', false, ['deriveBits']);
  const how = { name: 'PBKDF2', hash: 'SHA-512', salt: utf8(`${PROTOCOL} safety number`), iterations: ROUNDS };
  const bytes = new Uint8Array(await crypto.subtle.deriveBits(how, both, GROUPS * GROUP_BYTES * 8));
  return Array.from({ length: GROUPS }, (_, group) => {
    const part = bytes.subarray(group * GROUP_BYTES, (group + 1) * GROUP_BYTES);
    // Plain arithmetic: 40 bits don't fit the bitwise operators.
    const number = part.reduce((total, byte) => total * 256 + byte, 0) % 100_000;
    return String(number).padStart(5, '0');
  }).join(' ');
}
