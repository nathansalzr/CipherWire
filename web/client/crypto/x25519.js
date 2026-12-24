// X25519 key agreement. The browser's own version is used where it really works; otherwise
// a small library is downloaded (x25519-fallback.js). Both have the same four functions,
// and callers never look inside privateKey: it is a CryptoKey here and bytes there.
import { concat, requireBytes, sameBytes } from './bytes.js';

export const KEY_BYTES = 32;
// What comes before the 32 raw bytes in a PKCS #8 X25519 private key (RFC 8410).
const PKCS8_START = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);
// Combined with a private key, this gives its public key.
export const BASE_POINT = new Uint8Array(KEY_BYTES);
BASE_POINT[0] = 9;

// An all-zero result means the other key was one of the few that ignore ours.
export function requireSafeSecret(secret) {
  if (secret.every((byte) => byte === 0)) throw new Error('unsafe public key');
  return secret;
}

export function nativeX25519(subtle = globalThis.crypto.subtle) {
  async function sharedSecret(privateKey, peerPublicKey) {
    requireBytes(peerPublicKey, KEY_BYTES, 'public key');
    const peer = await subtle.importKey('raw', peerPublicKey, 'X25519', false, []);
    return requireSafeSecret(new Uint8Array(await subtle.deriveBits({ name: 'X25519', public: peer }, privateKey, 256)));
  }

  return {
    kind: 'native',
    sharedSecret,
    async generateKeyPair() {
      const { privateKey, publicKey } = await subtle.generateKey('X25519', false, ['deriveBits']);
      return { privateKey, publicKey: new Uint8Array(await subtle.exportKey('raw', publicKey)) };
    },
    async importPrivateKey(bytes) {
      requireBytes(bytes, KEY_BYTES, 'private key');
      const privateKey = await subtle.importKey('pkcs8', concat(PKCS8_START, bytes), 'X25519', false, ['deriveBits']);
      return { privateKey, publicKey: await sharedSecret(privateKey, BASE_POINT) };
    },
  };
}

// RFC 7748, 6.1: Alice's private key and her public key.
const fromHex = (text) => Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));
const KNOWN_PRIVATE = fromHex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
const KNOWN_PUBLIC = fromHex('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');

async function works(x25519) {
  try {
    const { publicKey } = await x25519.importPrivateKey(KNOWN_PRIVATE);
    if (!sameBytes(publicKey, KNOWN_PUBLIC)) return false;
    // and the way the handshake uses it: two new pairs that must agree
    const [a, b] = [await x25519.generateKeyPair(), await x25519.generateKeyPair()];
    return sameBytes(await x25519.sharedSecret(a.privateKey, b.publicKey), await x25519.sharedSecret(b.privateKey, a.publicKey));
  } catch {
    return false;
  }
}

// Decided by trying it, never by the browser's name or version.
export async function loadX25519({
  subtle = globalThis.crypto?.subtle,
  loadFallback = () => import('./x25519-fallback.js'),
} = {}) {
  if (!subtle) throw new Error('unsupported browser: no WebCrypto');
  const native = nativeX25519(subtle);
  if (await works(native)) return native;
  return (await loadFallback()).fallbackX25519();
}
