// A room is one random secret, shared as a link. Two values are derived from it: the id,
// which the relay sees, and the key, which goes into the handshake and never leaves the page.
// Neither can be turned back into the secret or into the other.
import { PROTOCOL } from '../../shared/protocol.js';
import { requireBytes, utf8 } from './bytes.js';

const SECRET_BYTES = 32;
const ID_BYTES = 16;

export const createRoomSecret = () => crypto.getRandomValues(new Uint8Array(SECRET_BYTES));

export async function deriveRoom(secret) {
  requireBytes(secret, SECRET_BYTES, 'room secret');
  const source = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const derive = async (label, bytes) => {
    const algorithm = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: utf8(`${PROTOCOL} ${label}`) };
    return new Uint8Array(await crypto.subtle.deriveBits(algorithm, source, bytes * 8));
  };
  const id = await derive('room id', ID_BYTES);
  return {
    id: Array.from(id, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    key: await derive('room key', 32),
  };
}
