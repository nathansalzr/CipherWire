// The number two people compare to be sure nobody is between them. Made from both identity
// keys, in an order that doesn't depend on who is asking, so both see the same one.
import { PROTOCOL } from '../../shared/protocol.js';
import { concat, requireBytes, utf8 } from '../crypto/bytes.js';
import { KEY_BYTES } from '../crypto/x25519.js';

const GROUPS = 12;
const GROUP_BYTES = 5; // 40 bits for each number below 100,000, so every number is as likely

function inOrder(a, b) {
  const i = a.findIndex((byte, at) => byte !== b[at]);
  return i === -1 || a[i] < b[i] ? [a, b] : [b, a];
}

export async function safetyNumber(keyA, keyB) {
  requireBytes(keyA, KEY_BYTES, 'public key');
  requireBytes(keyB, KEY_BYTES, 'public key');
  const digest = await crypto.subtle.digest('SHA-512', concat(utf8(`${PROTOCOL} safety number`), ...inOrder(keyA, keyB)));
  const bytes = new Uint8Array(digest);
  return Array.from({ length: GROUPS }, (_, group) => {
    const part = bytes.subarray(group * GROUP_BYTES, (group + 1) * GROUP_BYTES);
    // Plain arithmetic: 40 bits don't fit the bitwise operators.
    const number = part.reduce((total, byte) => total * 256 + byte, 0) % 100_000;
    return String(number).padStart(5, '0');
  }).join(' ');
}
