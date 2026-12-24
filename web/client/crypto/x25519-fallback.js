// X25519 for browsers without their own. Only downloaded when needed (see loadX25519).
// Weaker in one way: the private key is ordinary bytes that page code can read.
import { x25519 } from '@noble/curves/ed25519.js';
import { requireBytes } from './bytes.js';
import { KEY_BYTES, requireSafeSecret } from './x25519.js';

export function fallbackX25519() {
  const pairOf = (privateKey) => ({ privateKey, publicKey: x25519.getPublicKey(privateKey) });
  return {
    kind: 'fallback',
    async generateKeyPair() {
      return pairOf(x25519.utils.randomSecretKey());
    },
    async importPrivateKey(bytes) {
      requireBytes(bytes, KEY_BYTES, 'private key');
      return pairOf(bytes.slice());
    },
    async sharedSecret(privateKey, peerPublicKey) {
      requireBytes(peerPublicKey, KEY_BYTES, 'public key');
      return requireSafeSecret(x25519.getSharedSecret(privateKey, peerPublicKey));
    },
  };
}
