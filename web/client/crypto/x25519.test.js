import { describe, expect, test, vi } from 'vitest';
import { hex, unhex } from './testing.js';
import { loadX25519, nativeX25519, requireSafeSecret } from './x25519.js';
import { fallbackX25519 } from './x25519-fallback.js';

const implementations = [
  ['native', nativeX25519()],
  ['fallback', fallbackX25519()],
];

describe.each(implementations)('X25519, %s', (_name, x25519) => {
  test('RFC 7748 5.2 vector', async () => {
    const pair = await x25519.importPrivateKey(unhex('a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4'));
    const u = unhex('e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c');
    expect(hex(await x25519.sharedSecret(pair.privateKey, u))).toBe('c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552');
  });

  test('RFC 7748 6.1 public keys and shared secret', async () => {
    const alice = await x25519.importPrivateKey(unhex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'));
    const bob = await x25519.importPrivateKey(unhex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb'));
    expect(hex(alice.publicKey)).toBe('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
    expect(hex(bob.publicKey)).toBe('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
    const shared = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';
    expect(hex(await x25519.sharedSecret(alice.privateKey, bob.publicKey))).toBe(shared);
    expect(hex(await x25519.sharedSecret(bob.privateKey, alice.publicKey))).toBe(shared);
  });

  test('new pairs differ and agree with each other', async () => {
    const [a, b] = [await x25519.generateKeyPair(), await x25519.generateKeyPair()];
    expect(a.publicKey).toHaveLength(32);
    expect(hex(a.publicKey)).not.toBe(hex(b.publicKey));
    expect(await x25519.sharedSecret(a.privateKey, b.publicKey)).toEqual(await x25519.sharedSecret(b.privateKey, a.publicKey));
  });

  test.each([
    ['0', '00'.repeat(32)],
    ['1', '01' + '00'.repeat(31)],
    ['order 8', 'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800'],
  ])('refuses the low-order public key %s', async (_label, key) => {
    const { privateKey } = await x25519.generateKeyPair();
    await expect(x25519.sharedSecret(privateKey, unhex(key))).rejects.toThrow();
  });

  test.each([31, 33])('refuses a %i-byte public key', async (length) => {
    const { privateKey } = await x25519.generateKeyPair();
    await expect(x25519.sharedSecret(privateKey, new Uint8Array(length).fill(9))).rejects.toThrow();
  });
});

test('native and fallback give the same shared secret', async () => {
  const [native, fallback] = [nativeX25519(), fallbackX25519()];
  for (let i = 0; i < 20; i += 1) {
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const peer = await fallback.generateKeyPair();
    const [a, b] = [await native.importPrivateKey(secret), await fallback.importPrivateKey(secret)];
    expect(a.publicKey).toEqual(b.publicKey);
    expect(await native.sharedSecret(a.privateKey, peer.publicKey)).toEqual(await fallback.sharedSecret(b.privateKey, peer.publicKey));
  }
});

// Both implementations also check this themselves; this is ours, in case one ever stops.
test('an all-zero shared secret is refused', () => {
  expect(() => requireSafeSecret(new Uint8Array(32))).toThrow('unsafe');
  const almost = new Uint8Array(32);
  almost[31] = 1;
  expect(requireSafeSecret(almost)).toBe(almost);
});

test('a generated native private key cannot be exported', async () => {
  const { privateKey } = await nativeX25519().generateKeyPair();
  expect(privateKey.extractable).toBe(false);
  await expect(crypto.subtle.exportKey('pkcs8', privateKey)).rejects.toThrow();
});

// Works `times` times, then stops.
function failAfter(times, name) {
  let left = times;
  return async (...args) => {
    left -= 1;
    if (left < 0) throw new Error('no');
    return crypto.subtle[name](...args);
  };
}

describe('choosing an implementation', () => {
  test('uses native when it works, without loading the fallback', async () => {
    const loadFallback = vi.fn();
    expect((await loadX25519({ loadFallback })).kind).toBe('native');
    expect(loadFallback).not.toHaveBeenCalled();
  });

  test('loads the fallback when the browser refuses X25519', async () => {
    const subtle = { importKey: async () => { throw new DOMException('no', 'NotSupportedError'); } };
    expect((await loadX25519({ subtle })).kind).toBe('fallback');
  });

  test('loads the fallback when native gives a wrong answer', async () => {
    const subtle = {
      importKey: (...args) => crypto.subtle.importKey(...args),
      generateKey: (...args) => crypto.subtle.generateKey(...args),
      exportKey: (...args) => crypto.subtle.exportKey(...args),
      deriveBits: async () => new Uint8Array(32).fill(7).buffer,
    };
    expect((await loadX25519({ subtle })).kind).toBe('fallback');
  });

  test.each([
    ['makes keys that cannot be used', { deriveBits: failAfter(1, 'deriveBits') }],
    ['cannot make keys', { generateKey: async () => { throw new Error('no'); } }],
  ])('loads the fallback when native %s', async (_label, broken) => {
    const works = (name) => (...args) => crypto.subtle[name](...args);
    const subtle = { importKey: works('importKey'), exportKey: works('exportKey'), generateKey: works('generateKey'), deriveBits: works('deriveBits'), ...broken };
    expect((await loadX25519({ subtle })).kind).toBe('fallback');
  });

  test('says so when WebCrypto is missing altogether', async () => {
    await expect(loadX25519({ subtle: null })).rejects.toThrow('unsupported browser');
  });
});
