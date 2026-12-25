// Who we expect in each room, and whether their key was compared. The first key seen in a
// room is remembered; any other key later is a change, which only comparing again settles.
//
// "Verified" belongs to one room, one key of theirs and one of ours. It is not carried over
// to other rooms: having compared numbers with Mallory says nothing about who should be in
// Bob's room, and Mallory may have got hold of Bob's link.
import { requireBytes, sameBytes } from '../crypto/bytes.js';
import { deriveRoom } from '../crypto/room.js';
import { KEY_BYTES } from '../crypto/x25519.js';

// The room, or the identity it was used with, is no longer in this browser.
export class RoomGone extends Error {}
// Another key has taken the place of the one that was on screen.
export class KeyChanged extends Error {}

const NAME_LENGTH = 40;

// One short line without invisible characters, or null.
export function cleanName(text) {
  const plain = text.replace(/\s+/g, ' ').replace(/\p{C}/gu, '').trim();
  return [...plain].slice(0, NAME_LENGTH).join('') || null;
}

function requireKeys({ peerKey, ownKey }) {
  requireBytes(peerKey, KEY_BYTES, 'public key');
  requireBytes(ownKey, KEY_BYTES, 'own key');
}

async function requireRoom(tx, roomId) {
  return requireUsable(await tx.get('rooms', roomId));
}

function requireUsable(room) {
  if (!room) throw new RoomGone('unknown room');
  if (room.ended) throw new RoomGone('this chat was ended');
  return room;
}

function trustIn(room, ownKey) {
  if (!room.latest) return 'nobody';
  if (!sameBytes(room.expected, room.latest)) return 'changed';
  return room.verifiedAs && ownKey && sameBytes(room.verifiedAs, ownKey) ? 'verified' : 'unverified';
}

// A stranger the person has dealt with is gone: then it is about the one who belongs here.
const listedTrust = (room, ownKey) => trustIn(room.stranger ? room : { ...room, latest: room.expected }, ownKey);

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
      const saved = await tx.get('rooms', room.id);
      if (saved) return void requireUsable(saved);
      // name: what this person calls the other one. It never leaves this browser, so nobody can
      // choose a name to look like someone else. expected: the key that belongs here. latest: the one seen last. verifiedAs: our own
      // public key when `expected` was compared, or null. stranger: another key was here, and
      // the person has not dealt with that yet.
      await tx.put('rooms', room.id, { secret: kept, name: null, startedAt: Date.now(), expected: null, latest: null, verifiedAs: null, stranger: false });
    });
    return room;
  }

  async openRoom(roomId) {
    const saved = requireUsable(await this.#store.get('rooms', roomId));
    const room = await deriveRoom(saved.secret);
    if (room.id !== roomId) throw new Error('the saved room is damaged');
    return room;
  }

  // unusedSecret is for the invite link: only there while nobody has used it. known: someone
  // has been here. stranger: see saveRoom.
  async about(roomId) {
    const own = await this.#store.get('identity', 'me');
    const room = requireUsable(await this.#store.get('rooms', roomId));
    return { trust: listedTrust(room, own?.publicKey), unusedSecret: room.expected ? null : room.secret, known: Boolean(room.expected), stranger: room.stranger, name: room.name };
  }

  // -> [{ id, name, startedAt, trust, stranger }], newest first. trust is as below, or 'nobody' so far.
  async list() {
    const own = await this.#store.get('identity', 'me');
    const rooms = (await this.#store.entries('rooms')).filter(([, room]) => !room.ended);
    return rooms
      .map(([id, room]) => ({ id, name: room.name, startedAt: room.startedAt, trust: listedTrust(room, own?.publicKey), stranger: room.stranger }))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  async rename(roomId, text) {
    const name = cleanName(text);
    await this.#store.change(['rooms'], async (tx) => tx.put('rooms', roomId, { ...(await requireRoom(tx, roomId)), name }));
    return name;
  }

  // For good: what stays is a mark without the secret, so that opening the old link again
  // can't quietly start over with whoever is there now.
  async endRoom(roomId) {
    await this.#store.change(['rooms'], (tx) => tx.put('rooms', roomId, { ended: true }));
  }

  // Fails if a running chat may not go on, because another tab ended or forgot it.
  async check(roomId, ownKey) {
    requireUsable(await this.#store.get('rooms', roomId));
    const own = await this.#store.get('identity', 'me');
    if (!own || !sameBytes(own.publicKey, ownKey)) throw new RoomGone('your own identity changed');
  }

  // Call with the key a channel opened with, and our own. -> 'unverified', 'verified', or
  // 'changed', which means: send and show nothing until confirmCompared() has accepted it.
  async meet(roomId, { peerKey, ownKey }) {
    requireKeys({ peerKey, ownKey });
    return this.#store.change(['rooms'], async (tx) => {
      const room = await requireRoom(tx, roomId);
      const met = { ...room, expected: room.expected ?? peerKey, latest: peerKey };
      const trust = trustIn(met, ownKey);
      // Saved, so that a stranger can't end the alarm by leaving again.
      met.stranger ||= trust === 'changed';
      // Saving tells the other tabs to look again, so only when there is something new.
      if (!room.latest || !sameBytes(room.latest, peerKey) || met.stranger !== room.stranger) await tx.put('rooms', roomId, met);
      return trust;
    });
  }

  // Only for when the person says the numbers matched: it always ends in "verified". Pass the
  // two keys the number on screen was made from. If either is no longer the one in use,
  // nothing is saved.
  async confirmCompared(roomId, { peerKey, ownKey }) {
    requireKeys({ peerKey, ownKey });
    await this.#store.change(['rooms', 'identity'], async (tx) => {
      const room = await requireRoom(tx, roomId);
      if (!room.latest || !sameBytes(room.latest, peerKey)) throw new KeyChanged('the key changed since it was shown');
      const own = await tx.get('identity', 'me');
      if (!own || !sameBytes(own.publicKey, ownKey)) throw new KeyChanged('your own identity changed since the number was shown');
      await tx.put('rooms', roomId, { ...room, expected: peerKey, verifiedAs: ownKey, stranger: false });
    });
  }

  // The person has read that a stranger was here.
  async dismissStranger(roomId) {
    await this.#store.change(['rooms'], async (tx) => {
      await tx.put('rooms', roomId, { ...(await requireRoom(tx, roomId)), stranger: false });
    });
  }
}
