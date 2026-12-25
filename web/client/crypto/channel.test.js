import { beforeAll, describe, expect, test, vi } from 'vitest';
import { MAX_FRAME_BYTES, MAX_TEXT_CHARS } from '../../shared/limits.js';
import { flipBit, hex } from './testing.js';
import { nativeX25519 } from './x25519.js';
import { utf8 } from './bytes.js';
import { Channel } from './channel.js';
import { Handshake } from './noise.js';
import { createRoomSecret, deriveRoom } from './room.js';

const x25519 = nativeX25519();
let alice;
let bob;
let secret;

beforeAll(async () => {
  [alice, bob] = [await x25519.generateKeyPair(), await x25519.generateKeyPair()];
  secret = createRoomSecret();
});

const pair = async (secretA = secret, secretB = secret) => [
  await Channel.create({ x25519, initiator: true, identity: alice, room: await deriveRoom(secretA) }),
  await Channel.create({ x25519, initiator: false, identity: bob, room: await deriveRoom(secretB) }),
];

// Someone who speaks the handshake but not our rules for what goes inside it.
async function rawPeer({ initiator, prologue, psk }) {
  return Handshake.create({ x25519, initiator, prologue: utf8(prologue), psk, staticKeys: await x25519.generateKeyPair() });
}

// An open channel whose other side, knowing the secret, can encrypt any bytes it likes.
async function withRawResponder() {
  const room = await deriveRoom(secret);
  const [a] = await pair();
  const peer = await rawPeer({ initiator: false, prologue: `cipherwire v2|${room.id}`, psk: room.key });
  await peer.read(await a.start());
  await peer.read((await a.receive(await peer.write(new Uint8Array()))).reply);
  return { a, send: (await peer.split()).send };
}

// The inside of a message: these bytes, then padding.
const block = (...start) => {
  const bytes = new Uint8Array(256);
  bytes.set(start);
  return bytes;
};

async function connected() {
  const [a, b] = await pair();
  const second = (await b.receive(await a.start())).reply;
  const third = (await a.receive(second)).reply;
  const opened = await b.receive(third);
  const confirmed = await a.receive(opened.reply);
  return { a, b, opened, confirmed };
}

describe('room', () => {
  test('secrets are 32 random bytes', () => {
    expect(createRoomSecret()).toHaveLength(32);
    expect(hex(createRoomSecret())).not.toBe(hex(createRoomSecret()));
  });

  test('the same secret always gives the same room, and the id reveals neither secret nor key', async () => {
    const [one, two, other] = [await deriveRoom(secret), await deriveRoom(secret), await deriveRoom(createRoomSecret())];
    expect(one).toEqual(two);
    expect(one.id).toMatch(/^[0-9a-f]{32}$/);
    expect(one.id).not.toBe(other.id);
    expect(hex(one.key)).not.toContain(one.id);
    expect(hex(secret)).not.toContain(one.id);
  });

  // Calculated separately with Python's hmac module. If this fails, existing links stop working.
  test('known answer', async () => {
    const room = await deriveRoom(Uint8Array.from({ length: 32 }, (_, i) => i));
    expect(room.id).toBe('6a611f0bad61b80867269f9353a41dc5');
    expect(hex(room.key)).toBe('168a832048b0fefb483643422973bc7945e405cc0ed4496436d222d254cf07b3');
  });

  test('a secret of the wrong length is refused', async () => {
    await expect(deriveRoom(new Uint8Array(31))).rejects.toThrow('32 bytes');
  });
});

describe('opening', () => {
  test('both sides open with the other\'s identity key', async () => {
    const { opened, confirmed } = await connected();
    expect(opened.event).toEqual({ type: 'open', peerKey: alice.publicKey });
    expect(confirmed).toEqual({ event: { type: 'open', peerKey: bob.publicKey } });
  });

  test('the starting side is not open, and cannot send, until the other side has proved it knows the secret', async () => {
    const [a, b] = await pair();
    const step = await a.receive((await b.receive(await a.start())).reply);
    expect(step.event).toBeUndefined();
    expect(a.isOpen).toBe(false);
    await expect(a.sendText('too early')).rejects.toThrow('not open');
  });

  // The relay knows the room id, so only the room key stands in its way.
  const relayRoom = async () => ({ id: (await deriveRoom(secret)).id, key: new Uint8Array(32) });

  test('a relay that knows the room id but not the secret cannot open a channel as the starting side', async () => {
    const [, b] = await pair();
    const relay = await Channel.create({ x25519, initiator: true, identity: alice, room: await relayRoom() });
    const third = (await relay.receive((await b.receive(await relay.start())).reply)).reply;
    await expect(b.receive(third)).rejects.toThrow();
    expect(b.isOpen).toBe(false);
  });

  test('nor as the answering side', async () => {
    const [a] = await pair();
    const { id, key } = await relayRoom();
    const relay = await rawPeer({ initiator: false, prologue: `cipherwire v2|${id}`, psk: key });
    await relay.read(await a.start());
    await a.receive(await relay.write(new Uint8Array()));
    // It can't read the third message, so the best it can send back is a made-up confirmation.
    await expect(a.receive(crypto.getRandomValues(new Uint8Array(272)))).rejects.toThrow();
    expect(a.isOpen).toBe(false);
  });

  test.each([
    ['another room', (room) => ({ ...room, id: '0'.repeat(32) })],
    ['another room key', (room) => ({ ...room, key: new Uint8Array(32) })],
  ])('%s alone is enough to refuse', async (_label, change) => {
    const room = await deriveRoom(secret);
    const a = await Channel.create({ x25519, initiator: true, identity: alice, room: change(room) });
    const b = await Channel.create({ x25519, initiator: false, identity: bob, room });
    await expect((async () => {
      await b.receive((await a.receive((await b.receive(await a.start())).reply)).reply);
    })()).rejects.toThrow();
  });

  test('another version is refused', async () => {
    const room = await deriveRoom(secret);
    const [, b] = await pair();
    const old = await rawPeer({ initiator: true, prologue: `cipherwire v1|${room.id}`, psk: room.key });
    await expect(b.receive(await old.write(new Uint8Array()))).rejects.toThrow();
  });

  test('a handshake that carries extra content is refused', async () => {
    const room = await deriveRoom(secret);
    const [, b] = await pair();
    const peer = await rawPeer({ initiator: true, prologue: `cipherwire v2|${room.id}`, psk: room.key });
    await expect(b.receive(await peer.write(utf8('hello')))).rejects.toThrow('malformed handshake');
  });
});

describe('messages', () => {
  test.each(['hi', '', 'ünïcödé 🔐', '\ufeffstarts with a byte order mark', 'x'.repeat(MAX_TEXT_CHARS), '漢'.repeat(MAX_TEXT_CHARS)])('text arrives unchanged (%#)', async (text) => {
    const { a, b } = await connected();
    const frame = await a.sendText(text);
    expect(frame.length).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    expect(await b.receive(frame)).toEqual({ event: { type: 'text', text } });
  });

  test('works both ways at once', async () => {
    const { a, b } = await connected();
    const [toB, toA] = await Promise.all([a.sendText('to b'), b.sendText('to a')]);
    expect((await b.receive(toB)).event.text).toBe('to b');
    expect((await a.receive(toA)).event.text).toBe('to a');
  });

  test('short texts all have the same size on the wire', async () => {
    const { a } = await connected();
    const sizes = await Promise.all(['', 'yes', 'x'.repeat(200)].map(async (text) => (await a.sendText(text)).length));
    expect(new Set(sizes).size).toBe(1);
    const longer = await Promise.all(['x'.repeat(300), 'x'.repeat(500)].map(async (text) => (await a.sendText(text)).length));
    expect(longer).toEqual([512 + 16, 512 + 16]);
  });

  test('too long a text is refused and the channel stays open', async () => {
    const { a, b } = await connected();
    await expect(a.sendText('x'.repeat(MAX_TEXT_CHARS + 1))).rejects.toThrow('too long');
    expect((await b.receive(await a.sendText('ok'))).event.text).toBe('ok');
  });

  test.each([
    ['altered', 'could not decrypt', async (a) => flipBit(await a.sendText('hi'), 5)],
    ['plaintext', 'could not decrypt', async () => new TextEncoder().encode('{"type":"chat","text":"hi"}')],
    ['empty', 'could not decrypt', async () => new Uint8Array()],
    ['oversized', 'malformed frame', async () => new Uint8Array(MAX_FRAME_BYTES + 1)],
    ['not bytes', 'malformed frame', async () => 'hi'],
  ])('a frame that is %s closes the channel on that side', async (_label, error, make) => {
    const { a, b } = await connected();
    await expect(b.receive(await make(a))).rejects.toThrow(error);
    expect(b.isOpen).toBe(false);
    await expect(b.sendText('still here?')).rejects.toThrow('not open');
  });

  test('replayed and reflected frames close the channel', async () => {
    const one = await connected();
    const frame = await one.a.sendText('pay');
    await one.b.receive(frame);
    await expect(one.b.receive(frame)).rejects.toThrow();
    const two = await connected();
    const own = await two.a.sendText('hello');
    await expect(two.a.receive(own)).rejects.toThrow();
  });

  test('a frame from an earlier session is refused', async () => {
    const [old, now] = [await connected(), await connected()];
    await expect(now.b.receive(await old.a.sendText('hi'))).rejects.toThrow();
  });

  test('frames handed over at the same moment are read in order', async () => {
    const { a, b } = await connected();
    const frames = await Promise.all(['1', '2', '3'].map((text) => a.sendText(text)));
    const read = await Promise.all(frames.map((frame) => b.receive(frame)));
    expect(read.map(({ event }) => event.text)).toEqual(['1', '2', '3']);
  });
});

describe('confirmations', () => {
  test('the sender hears how many of its texts arrived and how many were shown', async () => {
    const { a, b } = await connected();
    for (const text of ['one', 'two', 'three']) await b.receive(await a.sendText(text));
    expect(await a.receive(await b.confirm(0))).toEqual({ event: { type: 'confirmed', arrived: 3, shown: 0 } });
    expect(await a.receive(await b.confirm(2))).toEqual({ event: { type: 'confirmed', arrived: 3, shown: 2 } });
    await b.receive(await a.sendText('four'));
    expect(await a.receive(await b.confirm(2))).toEqual({ event: { type: 'confirmed', arrived: 4, shown: 2 } });
  });

  test('a confirmation looks like any short text on the wire', async () => {
    const { a, b } = await connected();
    const text = await a.sendText('hi');
    await b.receive(text);
    expect(await b.confirm(1)).toHaveLength(text.length);
  });

  test.each([[2], [-1], [0.5], [undefined]])('no more can be confirmed as shown than arrived, not %s', async (count) => {
    const { a, b } = await connected();
    await b.receive(await a.sendText('one'));
    await expect(b.confirm(count)).rejects.toThrow('cannot confirm');
    expect(b.isOpen).toBe(true);
  });

  test('a confirmation always has something new to say', async () => {
    const { a, b } = await connected();
    await expect(b.confirm(0)).rejects.toThrow('cannot confirm');
    await b.receive(await a.sendText('one'));
    await b.confirm(1);
    await expect(b.confirm(1)).rejects.toThrow('cannot confirm');
    await expect(b.confirm(0)).rejects.toThrow('cannot confirm');
  });

  const counts = (arrived, shown) => [2, 0, 8, 0, 0, 0, arrived, 0, 0, 0, shown];
  test.each([
    ['more arrived than were sent', [counts(3, 0)]],
    ['more shown than arrived', [counts(1, 2)]],
    ['nothing new', [counts(1, 1), counts(1, 1)]],
    ['fewer arrived than before', [counts(2, 0), counts(1, 1)]],
    ['fewer shown than before', [counts(1, 1), counts(2, 0)]],
    ['the wrong size', [[2, 0, 4, 0, 0, 0, 1]]],
  ])('a confirmation with %s closes the channel', async (_label, messages) => {
    const { a, send } = await withRawResponder();
    await a.receive(await send.encrypt(block(0, 0, 0)));
    await a.sendText('one');
    await a.sendText('two');
    for (const bytes of messages.slice(0, -1)) await a.receive(await send.encrypt(block(...bytes)));
    await expect(a.receive(await send.encrypt(block(...messages.at(-1))))).rejects.toThrow('malformed message');
    expect(a.isOpen).toBe(false);
  });
});

describe('a person with the link who breaks the rules inside the encryption', () => {
  test('text before the confirmation is refused', async () => {
    const { a, send } = await withRawResponder();
    await expect(a.receive(await send.encrypt(block(1, 0, 2, 104, 105)))).rejects.toThrow('malformed message');
    expect(a.isOpen).toBe(false);
  });

  test.each([
    ['an unknown kind', block(9, 0, 1, 65)],
    ['a second confirmation', block(0, 0, 0)],
    ['a length past the end', block(1, 0xff, 0xff)],
    ['no header', new Uint8Array(2)],
    ['invalid UTF-8', block(1, 0, 1, 0xff)],
    ['a text over the limit', (() => {
      const length = MAX_TEXT_CHARS + 1;
      const bytes = new Uint8Array(3 + length).fill(65);
      bytes.set([1, length >> 8, length & 0xff]);
      return bytes;
    })()],
  ])('%s closes the channel', async (_label, plaintext) => {
    const { a, send } = await withRawResponder();
    await a.receive(await send.encrypt(block(0, 0, 0)));
    expect(a.isOpen).toBe(true);
    await expect(a.receive(await send.encrypt(plaintext))).rejects.toThrow();
    expect(a.isOpen).toBe(false);
  });
});

describe('misuse by our own code', () => {
  test('a channel never opens with our own key, for example in a second tab', async () => {
    const room = await deriveRoom(secret);
    const [a, b] = [
      await Channel.create({ x25519, initiator: true, identity: alice, room }),
      await Channel.create({ x25519, initiator: false, identity: alice, room }),
    ];
    const second = (await b.receive(await a.start())).reply;
    await expect(a.receive(second)).rejects.toThrow('your own key');
    expect(a.isOpen).toBe(false);
  });

  test('the answering side refuses its own key too', async () => {
    const room = await deriveRoom(secret);
    const b = await Channel.create({ x25519, initiator: false, identity: alice, room });
    const peer = await Handshake.create({ x25519, initiator: true, prologue: utf8(`cipherwire v2|${room.id}`), psk: room.key, staticKeys: alice });
    await peer.read((await b.receive(await peer.write(new Uint8Array()))).reply);
    await expect(b.receive(await peer.write(new Uint8Array()))).rejects.toThrow('your own key');
    expect(b.isOpen).toBe(false);
  });

  test('a misplaced start() is refused and does no harm', async () => {
    const [a, b] = await pair();
    await expect(b.start()).rejects.toThrow('cannot start');
    const first = await a.start();
    await expect(a.start()).rejects.toThrow('cannot start');
    const third = (await a.receive((await b.receive(first)).reply)).reply;
    expect((await b.receive(third)).event.type).toBe('open');
  });

  test.each([[['y'.repeat(70000)]], [undefined], [7]])('only text can be sent (%#)', async (value) => {
    const { a, b } = await connected();
    await expect(a.sendText(value)).rejects.toThrow('must be text');
    expect((await b.receive(await a.sendText('ok'))).event.text).toBe('ok');
  });

  test('half an emoji is refused instead of silently changed', async () => {
    const { a } = await connected();
    await expect(a.sendText('🔐'.slice(0, 1))).rejects.toThrow('must be text');
  });

  test('close() ends it for good', async () => {
    const { a, b } = await connected();
    const frame = await a.sendText('hi');
    b.close();
    expect(b.isOpen).toBe(false);
    await expect(b.receive(frame)).rejects.toThrow('closed');
    await expect(b.sendText('hi')).rejects.toThrow('not open');
  });

  test('close() during the last handshake step wins', async () => {
    const [a, b] = await pair();
    const third = (await a.receive((await b.receive(await a.start())).reply)).reply;
    const opening = b.receive(third);
    await Promise.resolve();
    await Promise.resolve(); // the step is under way now
    b.close();
    await expect(opening).rejects.toThrow('closed');
    expect(b.isOpen).toBe(false);
  });

  test('close() after the very last calculation still wins', async () => {
    const [a, b] = await pair();
    const third = (await a.receive((await b.receive(await a.start())).reply)).reply;
    const real = crypto.subtle.encrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => {
      const result = await real(...args); // the confirmation, the only thing left to encrypt
      b.close();
      return result;
    });
    try {
      await expect(b.receive(third)).rejects.toThrow('closed');
    } finally {
      spy.mockRestore();
    }
    expect(b.isOpen).toBe(false);
  });

  test('a text still being read when the channel closes is not shown', async () => {
    const { a, b } = await connected();
    const frame = await a.sendText('too late');
    const real = crypto.subtle.decrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      const result = await real(...args);
      b.close();
      return result;
    });
    try {
      await expect(b.receive(frame)).rejects.toThrow('closed');
    } finally {
      spy.mockRestore();
    }
  });

  test('junk arriving during the last handshake step does not disturb that step', async () => {
    const [a, b] = await pair();
    const third = (await a.receive((await b.receive(await a.start())).reply)).reply;
    const [step, junk] = await Promise.allSettled([b.receive(third), b.receive(new Uint8Array(272))]);
    expect(step.value.event.type).toBe('open');
    expect(junk.reason.message).toBe('could not decrypt message');
    expect(b.isOpen).toBe(false);
  });

  test('a frame that arrives while the one before it is still being read waits its turn', async () => {
    const [a, b] = await pair();
    const opened = await b.receive(await a.start());
    const third = (await a.receive(opened.reply)).reply;
    const confirm = (await b.receive(third)).reply;
    const text = await b.sendText('right behind it');
    const [, second] = await Promise.all([a.receive(confirm), a.receive(text)]);
    expect(second.event.text).toBe('right behind it');
  });
});
