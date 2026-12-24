import { describe, expect, test } from 'vitest';
import vector from './vectors/noise-xxpsk3.json' with { type: 'json' };
import { flipBit, hex, unhex } from './testing.js';
import { nativeX25519 } from './x25519.js';
import { fallbackX25519 } from './x25519-fallback.js';
import { CipherState, Handshake, MAX_MESSAGES, PROTOCOL_NAME } from './noise.js';

const EMPTY = new Uint8Array();

async function vectorPair(x25519) {
  const side = async (name, initiator) =>
    Handshake.create({
      x25519,
      initiator,
      prologue: unhex(vector[`${name}_prologue`]),
      psk: unhex(vector[`${name}_psks`][0]),
      staticKeys: await x25519.importPrivateKey(unhex(vector[`${name}_static`])),
      ephemeralKeys: await x25519.importPrivateKey(unhex(vector[`${name}_ephemeral`])),
    });
  return [await side('init', true), await side('resp', false)];
}

async function freshPair({ initiator = {}, responder = {} } = {}) {
  const x25519 = nativeX25519();
  const common = { x25519, prologue: EMPTY, psk: new Uint8Array(32).fill(5) };
  return [
    await Handshake.create({ ...common, initiator: true, staticKeys: await x25519.generateKeyPair(), ...initiator }),
    await Handshake.create({ ...common, initiator: false, staticKeys: await x25519.generateKeyPair(), ...responder }),
  ];
}

async function finish([a, b]) {
  await b.read(await a.write(EMPTY));
  await a.read(await b.write(EMPTY));
  await b.read(await a.write(EMPTY));
  return [await a.split(), await b.split()];
}

test('the vector is for the protocol we use', () => {
  expect(PROTOCOL_NAME).toBe(vector.protocol_name);
});

describe.each([['native', nativeX25519()], ['fallback', fallbackX25519()]])('published vector, %s X25519', (_name, x25519) => {
  test('every byte matches in both directions', async () => {
    const [a, b] = await vectorPair(x25519);
    const [handshake, transport] = [vector.messages.slice(0, 3), vector.messages.slice(3)];
    for (const [i, { payload, ciphertext }] of handshake.entries()) {
      const [from, to] = i % 2 === 0 ? [a, b] : [b, a];
      expect(hex(await from.write(unhex(payload)))).toBe(ciphertext);
      expect(hex(await to.read(unhex(ciphertext)))).toBe(payload);
    }
    const [sessionA, sessionB] = [await a.split(), await b.split()];
    expect(hex(sessionA.handshakeHash)).toBe(vector.handshake_hash);
    expect(hex(sessionB.handshakeHash)).toBe(vector.handshake_hash);
    for (const [i, { payload, ciphertext }] of transport.entries()) {
      const [from, to] = i % 2 === 0 ? [sessionB, sessionA] : [sessionA, sessionB]; // the responder is next
      expect(hex(await from.send.encrypt(unhex(payload)))).toBe(ciphertext);
      expect(hex(await to.receive.decrypt(unhex(ciphertext)))).toBe(payload);
    }
  });
});

describe('handshake', () => {
  test('each side learns the other side\'s real identity key', async () => {
    const x25519 = nativeX25519();
    const [alice, bob] = [await x25519.generateKeyPair(), await x25519.generateKeyPair()];
    const [a, b] = await finish(await freshPair({ initiator: { staticKeys: alice }, responder: { staticKeys: bob } }));
    expect(a.peerKey).toEqual(bob.publicKey);
    expect(b.peerKey).toEqual(alice.publicKey);
  });

  test('a side without the room secret is refused at the third message', async () => {
    const [a, b] = await freshPair({ initiator: { psk: new Uint8Array(32).fill(6) } });
    await b.read(await a.write(EMPTY));
    await a.read(await b.write(EMPTY));
    const third = await a.write(EMPTY);
    await expect(b.read(third)).rejects.toThrow();
    await expect(b.split()).rejects.toThrow();
  });

  test('a different prologue is refused', async () => {
    const [a, b] = await freshPair({ initiator: { prologue: new Uint8Array([1]) } });
    const first = await a.write(EMPTY);
    await expect(b.read(first)).rejects.toThrow();
  });

  test('a changed byte anywhere in any message is refused', async () => {
    for (const target of [0, 1, 2]) {
      const length = [48, 96, 64][target];
      for (const index of [0, 31, 32, length - 1]) {
        const [a, b] = await freshPair();
        const sides = [a, b, a, b];
        for (let i = 0; i < target; i += 1) await sides[i + 1].read(await sides[i].write(EMPTY));
        const message = await sides[target].write(EMPTY);
        expect(message).toHaveLength(length);
        await expect(sides[target + 1].read(flipBit(message, index))).rejects.toThrow();
      }
    }
  });

  test('after one failure the handshake cannot be continued', async () => {
    const [a, b] = await freshPair();
    const first = await a.write(EMPTY);
    await expect(b.read(flipBit(first, 40))).rejects.toThrow();
    await expect(b.read(first)).rejects.toThrow('handshake is over');
  });

  test.each([0, 31, 47])('a first message cut to %i bytes is refused', async (length) => {
    const [a, b] = await freshPair();
    const first = await a.write(EMPTY);
    await expect(b.read(first.slice(0, length))).rejects.toThrow();
  });

  test('steps out of turn are refused', async () => {
    const [a, b] = await freshPair();
    await expect(b.write(EMPTY)).rejects.toThrow('out of turn');
    const [c] = await freshPair();
    await expect(c.read(new Uint8Array(48))).rejects.toThrow('out of turn');
    await expect(a.split()).rejects.toThrow('not finished');
    await expect(b.read(new Uint8Array(48))).rejects.toThrow('handshake is over');
  });

  test('can only be split once: two copies of a cipher would share nonces', async () => {
    const [a, b] = await freshPair();
    await finish([a, b]);
    await expect(a.split()).rejects.toThrow('not finished');
  });

  test('the room key is copied, so the caller may wipe theirs', async () => {
    const psk = new Uint8Array(32).fill(5);
    const sides = await freshPair({ initiator: { psk } });
    psk.fill(0);
    await finish(sides);
  });

  test('the same people and room get new keys every time', async () => {
    const x25519 = nativeX25519();
    const keys = { initiator: { staticKeys: await x25519.generateKeyPair() }, responder: { staticKeys: await x25519.generateKeyPair() } };
    const [first] = await finish(await freshPair(keys));
    const [, second] = await finish(await freshPair(keys));
    await expect(second.receive.decrypt(await first.send.encrypt(new Uint8Array([1])))).rejects.toThrow();
  });

  test.each([0, 31, 33])('a %i-byte room key is refused', async (length) => {
    await expect(freshPair({ initiator: { psk: new Uint8Array(length) } })).rejects.toThrow('32 bytes');
  });
});

describe('transport cipher', () => {
  test('AES-256-GCM known answer (GCM specification, test case 14)', async () => {
    const cipher = await CipherState.create(new Uint8Array(32));
    expect(hex(await cipher.encrypt(new Uint8Array(16)))).toBe('cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919');
  });

  // Compared with WebCrypto called directly: a counter that wrapped would repeat a nonce.
  test.each([
    [0, '000000000000000000000000'],
    [255, '0000000000000000000000ff'],
    [256, '000000000000000000000100'],
    [65536, '000000000000000000010000'],
    [2 ** 32 - 1, '0000000000000000ffffffff'],
  ])('message %i uses its own nonce', async (counter, iv) => {
    const raw = new Uint8Array(32).fill(3);
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
    const expected = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: unhex(iv) }, key, new Uint8Array([1]));
    expect(hex(await (await CipherState.create(raw, counter)).encrypt(new Uint8Array([1])))).toBe(hex(new Uint8Array(expected)));
  });

  test('the counter carries on past 256 messages', async () => {
    const [out, into] = await twoEnds(254);
    const sent = [];
    for (let i = 0; i < 4; i += 1) sent.push(await out.encrypt(bytes(7)));
    expect(new Set(sent.map(hex)).size).toBe(4);
    const later = await CipherState.create(lastKey, 257);
    expect(await later.decrypt(sent[3])).toEqual(bytes(7));
    for (const message of sent) await into.decrypt(message);
  });

  let lastKey;
  const twoEnds = async (start) => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    lastKey = key;
    return [await CipherState.create(key, start), await CipherState.create(key, start)];
  };
  const bytes = (n) => new Uint8Array([n]);

  test('a replayed message is refused', async () => {
    const [out, into] = await twoEnds();
    const message = await out.encrypt(bytes(1));
    await into.decrypt(message);
    await expect(into.decrypt(message)).rejects.toThrow();
  });

  test('a reordered message is refused', async () => {
    const [out, into] = await twoEnds();
    await out.encrypt(bytes(1));
    const second = await out.encrypt(bytes(2));
    await expect(into.decrypt(second)).rejects.toThrow();
  });

  test('one failure closes the cipher for good', async () => {
    const [out, into] = await twoEnds();
    const message = await out.encrypt(bytes(1));
    await expect(into.decrypt(flipBit(message, 0))).rejects.toThrow();
    await expect(into.decrypt(message)).rejects.toThrow('closed');
  });

  test('nothing after a failed message is read, even if it was already waiting', async () => {
    const [out, into] = await twoEnds();
    const [first, second] = [await out.encrypt(bytes(1)), await out.encrypt(bytes(2))];
    const results = await Promise.allSettled([into.decrypt(flipBit(first, 0)), into.decrypt(second)]);
    expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
  });

  test('messages encrypted at the same moment never share a nonce and stay in order', async () => {
    const [out, into] = await twoEnds();
    const sent = await Promise.all([1, 2, 3, 4, 5].map((n) => out.encrypt(bytes(n))));
    const read = await Promise.all(sent.map((message) => into.decrypt(message)));
    expect(read.map(([n]) => n)).toEqual([1, 2, 3, 4, 5]);
  });

  test('stops at the message limit instead of reusing a nonce', async () => {
    const [out] = await twoEnds(MAX_MESSAGES - 1);
    await out.encrypt(bytes(1));
    await expect(out.encrypt(bytes(2))).rejects.toThrow('limit');
  });
});
