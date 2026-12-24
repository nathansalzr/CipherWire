// This browser's long-term identity: one X25519 key pair, made on the first visit. Contacts
// recognise us by it, so losing or replacing it by accident would alarm all of them. When in
// doubt this file stops with an error and leaves what is saved alone.
import { requireBytes, sameBytes } from '../crypto/bytes.js';
import { BASE_POINT, KEY_BYTES } from '../crypto/x25519.js';

const { subtle } = globalThis.crypto;
const DAMAGED = 'the saved identity is damaged';

// The browser's own private key can be saved as it is: the page can use it but not read it.
// The fallback's is plain bytes, so it is encrypted with a key of that kind. The public key
// is tied to it, so the two can't be mixed up.
async function toRecord(x25519, { privateKey, publicKey }) {
  if (x25519.kind === 'native') return { kind: 'native', privateKey, publicKey };
  const wrappingKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: publicKey }, wrappingKey, privateKey));
  return { kind: 'fallback', wrappingKey, iv, wrapped, publicKey };
}

async function unwrap({ wrappingKey, iv, wrapped, publicKey }) {
  try {
    requireBytes(publicKey, KEY_BYTES, 'public key');
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: publicKey }, wrappingKey, wrapped));
  } catch {
    throw new Error(DAMAGED);
  }
}

async function requireMatch(x25519, { privateKey, publicKey }) {
  let matches = false;
  try {
    matches = sameBytes(await x25519.sharedSecret(privateKey, BASE_POINT), publicKey);
  } catch {
    // not usable keys at all
  }
  if (!matches) throw new Error(DAMAGED);
}

async function fromRecord(store, x25519, record) {
  if (record?.kind === 'native') {
    if (x25519.kind !== 'native') throw new Error('the saved identity needs the browser version that made it, or a newer one');
    await requireMatch(x25519, record);
    return { privateKey: record.privateKey, publicKey: record.publicKey };
  }
  if (record?.kind !== 'fallback') throw new Error(DAMAGED);
  const keys = await x25519.importPrivateKey(await unwrap(record));
  if (x25519.kind === 'native') {
    // The browser has learned X25519 since: same identity, but from now on it can't be read.
    const better = await toRecord(x25519, keys);
    // Only if it is still there: another tab may have forgotten, replaced or upgraded it.
    const upgraded = await store.change(['identity'], async (tx) => {
      const now = await tx.get('identity', 'me');
      if (now?.kind !== 'fallback' || !sameBytes(now.publicKey, record.publicKey)) return false;
      await tx.put('identity', 'me', better);
      return true;
    });
    if (!upgraded) return loadIdentity(store, x25519);
  }
  return keys;
}

export async function loadIdentity(store, x25519) {
  const saved = await store.get('identity', 'me');
  if (saved !== undefined) return fromRecord(store, x25519, saved);
  const fresh = await toRecord(x25519, await x25519.generateKeyPair());
  // Another tab may have been first. Then its identity is the one we use.
  const record = await store.change(['identity'], async (tx) => {
    const existing = await tx.get('identity', 'me');
    if (existing !== undefined) return existing;
    await tx.put('identity', 'me', fresh);
    return fresh;
  });
  return fromRecord(store, x25519, record);
}
