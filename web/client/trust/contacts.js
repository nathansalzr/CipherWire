// Who we expect in each room, and whether their key was compared. The first key seen in a
// room is remembered; any other key later is a change, which only comparing again settles.
//
// "Verified" belongs to one room, one key of theirs and one of ours. It is not carried over
// to other rooms: having compared numbers with Mallory says nothing about who should be in
// Bob's room, and Mallory may have got hold of Bob's link.
import { requireBytes, sameBytes } from '../crypto/bytes.js';
import { deriveRoom } from '../crypto/room.js';
import { KEY_BYTES } from '../crypto/x25519.js';

function requireKeys({ peerKey, ownKey }) {
  requireBytes(peerKey, KEY_BYTES, 'public key');
  requireBytes(ownKey, KEY_BYTES, 'own key');
}

async function requireRoom(tx, roomId) {
  const room = await tx.get('rooms', roomId);
  if (!room) throw new Error('unknown room');
  return room;
}

export class Contacts {
  #store;

  constructor(store) {
    this.#store = store;
  }

  // Remembers a link's room, so a reload still finds it. Saving it again changes nothing.
  async saveRoom(secret) {
    const kept = secret.slice(); // before anything is waited for: the caller may wipe theirs
    const room = await deriveRoom(kept);
    await this.#store.change(['rooms'], async (tx) => {
      if (await tx.get('rooms', room.id)) return;
      // expected: the key that belongs here. latest: the one seen last. verifiedAs: our own
      // public key when `expected` was compared, or null.
      await tx.put('rooms', room.id, { secret: kept, expected: null, latest: null, verifiedAs: null });
    });
    return room;
  }

  async openRoom(roomId) {
    const saved = await this.#store.get('rooms', roomId);
    if (!saved) throw new Error('unknown room');
    const room = await deriveRoom(saved.secret);
    if (room.id !== roomId) throw new Error('the saved room is damaged');
    return room;
  }

  // Call with the key a channel opened with, and our own. -> 'unverified', 'verified', or
  // 'changed', which means: send and show nothing until confirmCompared() has accepted it.
  async meet(roomId, { peerKey, ownKey }) {
    requireKeys({ peerKey, ownKey });
    return this.#store.change(['rooms'], async (tx) => {
      const room = await requireRoom(tx, roomId);
      const expected = room.expected ?? peerKey;
      await tx.put('rooms', roomId, { ...room, expected, latest: peerKey });
      if (!sameBytes(expected, peerKey)) return 'changed';
      return room.verifiedAs && sameBytes(room.verifiedAs, ownKey) ? 'verified' : 'unverified';
    });
  }

  // Only for when the person says the numbers matched: it always ends in "verified". Pass the
  // two keys the number on screen was made from. If either is no longer the one in use,
  // nothing is saved.
  async confirmCompared(roomId, { peerKey, ownKey }) {
    requireKeys({ peerKey, ownKey });
    await this.#store.change(['rooms', 'identity'], async (tx) => {
      const room = await requireRoom(tx, roomId);
      if (!room.latest || !sameBytes(room.latest, peerKey)) throw new Error('the key changed since it was shown');
      const own = await tx.get('identity', 'me');
      if (!own || !sameBytes(own.publicKey, ownKey)) throw new Error('your own identity changed since the number was shown');
      await tx.put('rooms', roomId, { ...room, expected: peerKey, verifiedAs: ownKey });
    });
  }
}
