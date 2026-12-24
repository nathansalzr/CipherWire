// Noise_XXpsk3_25519_AESGCM_SHA256, following the Noise specification, revision 34
// (https://noiseprotocol.org/noise.html). Names here match the specification's, so the two
// can be read side by side. Only this one pattern is implemented: nothing is negotiated.
import { concat, requireBytes, utf8 } from './bytes.js';
import { KEY_BYTES } from './x25519.js';

export const PROTOCOL_NAME = 'Noise_XXpsk3_25519_AESGCM_SHA256';
const TAG_BYTES = 16;
// Far below Noise's own limit of 2^64 - 2: a chat never gets near it, and the counter stays
// an exact JavaScript number.
export const MAX_MESSAGES = 2 ** 32;

// Who sends what: message 1 and 3 go from the initiator, message 2 from the responder.
const PATTERN = [
  ['e'],
  ['e', 'ee', 's', 'es'],
  ['s', 'se', 'psk'],
];

const { subtle } = globalThis.crypto;
const EMPTY = new Uint8Array();

const hash = async (data) => new Uint8Array(await subtle.digest('SHA-256', data));

async function hkdf(chainingKey, input, outputs) {
  const hmac = async (key, data) => {
    const imported = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await subtle.sign('HMAC', imported, data));
  };
  const temp = await hmac(chainingKey, input);
  const result = [];
  let last = EMPTY;
  for (let i = 1; i <= outputs; i += 1) {
    last = await hmac(temp, concat(last, new Uint8Array([i])));
    result.push(last);
  }
  return result;
}

// 32 zero bits, then the counter as a 64-bit big-endian number.
function nonceFor(counter) {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(4, BigInt(counter));
  return nonce;
}

// One direction of messages. Each gets the next number as its nonce, so a message that was
// altered, repeated, dropped or moved fails. A failure closes the cipher: the two sides no
// longer agree on the count, and the way on is a new handshake.
export class CipherState {
  #key;
  #counter;
  #closed = false;
  #queue = Promise.resolve();

  static async create(rawKey, counter = 0) {
    const key = await subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return new CipherState(key, counter);
  }

  constructor(key, counter) {
    this.#key = key;
    this.#counter = counter;
  }

  // One at a time, in the order asked: WebCrypto answers later, and two calls in the
  // meantime must not use the same number.
  #next(operation, data, ad) {
    const run = this.#queue.then(async () => {
      if (this.#closed) throw new Error('cipher is closed');
      if (this.#counter >= MAX_MESSAGES) throw new Error('message limit reached');
      const algorithm = { name: 'AES-GCM', iv: nonceFor(this.#counter), additionalData: ad };
      this.#counter += 1;
      try {
        return new Uint8Array(await subtle[operation](algorithm, this.#key, data));
      } catch {
        this.#closed = true;
        throw new Error(`could not ${operation} message`);
      }
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  encrypt(plaintext, ad = EMPTY) {
    return this.#next('encrypt', plaintext, ad);
  }

  decrypt(ciphertext, ad = EMPTY) {
    return this.#next('decrypt', ciphertext, ad);
  }
}

class SymmetricState {
  #ck;
  #h;
  #cipher = null; // no key yet

  constructor() {
    // The name is exactly 32 bytes, the length of the hash, so it is used as it is.
    this.#h = utf8(PROTOCOL_NAME);
    requireBytes(this.#h, 32, 'protocol name');
    this.#ck = this.#h;
  }

  get hasKey() {
    return this.#cipher !== null;
  }

  get handshakeHash() {
    return this.#h.slice();
  }

  async mixKey(input) {
    const [ck, key] = await hkdf(this.#ck, input, 2);
    this.#ck = ck;
    this.#cipher = await CipherState.create(key);
  }

  async mixHash(data) {
    this.#h = await hash(concat(this.#h, data));
  }

  async mixKeyAndHash(input) {
    const [ck, h, key] = await hkdf(this.#ck, input, 3);
    this.#ck = ck;
    await this.mixHash(h);
    this.#cipher = await CipherState.create(key);
  }

  async encryptAndHash(plaintext) {
    const ciphertext = this.#cipher ? await this.#cipher.encrypt(plaintext, this.#h) : plaintext;
    await this.mixHash(ciphertext);
    return ciphertext;
  }

  async decryptAndHash(ciphertext) {
    const plaintext = this.#cipher ? await this.#cipher.decrypt(ciphertext, this.#h) : ciphertext;
    await this.mixHash(ciphertext);
    return plaintext;
  }

  async split() {
    const [first, second] = await hkdf(this.#ck, EMPTY, 2);
    return [await CipherState.create(first), await CipherState.create(second)];
  }
}

export class Handshake {
  #x25519;
  #initiator;
  #symmetric = new SymmetricState();
  #psk;
  #s;
  #e;
  #rs = null;
  #re = null;
  #step = 0;
  #over = false;

  // staticKeys is the long-term identity. ephemeralKeys is only passed by the test vectors.
  static async create({ x25519, initiator, prologue, psk, staticKeys, ephemeralKeys }) {
    requireBytes(psk, 32, 'room key');
    const handshake = new Handshake();
    handshake.#x25519 = x25519;
    handshake.#initiator = initiator;
    handshake.#psk = psk.slice();
    handshake.#s = staticKeys;
    handshake.#e = ephemeralKeys ?? (await x25519.generateKeyPair());
    await handshake.#symmetric.mixHash(prologue);
    return handshake;
  }

  // Runs one message. Any failure ends the handshake: nothing may be tried again on it.
  async #message(writing, work) {
    if (this.#over) throw new Error('handshake is over');
    const initiatorsTurn = this.#step % 2 === 0;
    if (this.#step >= PATTERN.length || writing !== (initiatorsTurn === this.#initiator)) {
      this.#over = true;
      throw new Error('handshake message out of turn');
    }
    this.#over = true; // until this message has succeeded
    const result = await work(PATTERN[this.#step]);
    this.#step += 1;
    this.#over = false;
    return result;
  }

  // The first letter is the initiator's key, the second the responder's.
  async #mixSecret(token) {
    const mine = this.#initiator ? token[0] : token[1];
    const theirs = this.#initiator ? token[1] : token[0];
    const own = mine === 'e' ? this.#e : this.#s;
    const peer = theirs === 'e' ? this.#re : this.#rs;
    await this.#symmetric.mixKey(await this.#x25519.sharedSecret(own.privateKey, peer));
  }

  // With a pre-shared key, ephemeral keys go into the key as well as the hash.
  async #mixEphemeral(publicKey) {
    await this.#symmetric.mixHash(publicKey);
    await this.#symmetric.mixKey(publicKey);
  }

  write(payload) {
    return this.#message(true, async (tokens) => {
      const parts = [];
      for (const token of tokens) {
        if (token === 'e') {
          parts.push(this.#e.publicKey);
          await this.#mixEphemeral(this.#e.publicKey);
        } else if (token === 's') parts.push(await this.#symmetric.encryptAndHash(this.#s.publicKey));
        else if (token === 'psk') await this.#symmetric.mixKeyAndHash(this.#psk);
        else await this.#mixSecret(token);
      }
      parts.push(await this.#symmetric.encryptAndHash(payload));
      return concat(...parts);
    });
  }

  read(message) {
    return this.#message(false, async (tokens) => {
      let at = 0;
      const take = (length) => {
        if (message.length < at + length) throw new Error('handshake message is too short');
        at += length;
        return message.slice(at - length, at);
      };
      for (const token of tokens) {
        if (token === 'e') {
          this.#re = take(KEY_BYTES);
          await this.#mixEphemeral(this.#re);
        } else if (token === 's') {
          this.#rs = await this.#symmetric.decryptAndHash(take(KEY_BYTES + (this.#symmetric.hasKey ? TAG_BYTES : 0)));
        } else if (token === 'psk') await this.#symmetric.mixKeyAndHash(this.#psk);
        else await this.#mixSecret(token);
      }
      return this.#symmetric.decryptAndHash(message.slice(at));
    });
  }

  // After the third message: one cipher per direction, and who is on the other side.
  async split() {
    if (this.#over || this.#step !== PATTERN.length) throw new Error('handshake is not finished');
    this.#over = true;
    const [fromInitiator, fromResponder] = await this.#symmetric.split();
    const session = {
      send: this.#initiator ? fromInitiator : fromResponder,
      receive: this.#initiator ? fromResponder : fromInitiator,
      peerKey: this.#rs,
      handshakeHash: this.#symmetric.handshakeHash,
    };
    // Not needed again. Letting go of them is all JavaScript allows: it can't wipe memory.
    this.#symmetric = this.#psk = this.#e = this.#s = null;
    return session;
  }
}
