import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { Channel } from '../client/crypto/channel.js';
import { createRoomSecret, deriveRoom } from '../client/crypto/room.js';
import { loadX25519 } from '../client/crypto/x25519.js';
import { MAX_FRAME_BYTES } from '../shared/limits.js';
import { CLOSE } from '../shared/relay-messages.js';
import { ROOM, connect, join, pair, request, room, sleep, startRelay, until } from './testing.js';

let relay;
const start = async (options) => { relay = await startRelay(options); return relay; };
afterEach(() => relay?.close());
const isEmpty = () => ['connections', 'rooms', 'addresses'].every((name) => relay.counts()[name] === 0);

// --- rooms ---

test('two people in a room are paired and exchange bytes both ways, unchanged', async () => {
  await start();
  const a = await join(relay, ROOM);
  expect(await a.next()).toEqual({ type: 'waiting' });
  const b = await join(relay, ROOM);
  expect(await b.next()).toEqual({ type: 'paired', initiator: true });
  expect(await a.next()).toEqual({ type: 'paired', initiator: false });
  const [one, two] = [new Uint8Array(randomBytes(300)), new Uint8Array(randomBytes(MAX_FRAME_BYTES))];
  a.socket.send(one);
  b.socket.send(two);
  expect(await b.next()).toEqual(one);
  expect(await a.next()).toEqual(two);
});

test('a real encrypted chat goes through, and the relay handles none of its words', async () => {
  await start();
  const x25519 = await loadX25519();
  const keys = await deriveRoom(createRoomSecret());
  const clients = await pair(relay, keys.id);
  const [waiting, starting] = await Promise.all([false, true].map(async (initiator) =>
    Channel.create({ x25519, initiator, identity: await x25519.generateKeyPair(), room: keys })));
  const [a, b] = clients;
  b.socket.send(await starting.start());
  a.socket.send((await waiting.receive(await a.next())).reply);
  b.socket.send((await starting.receive(await b.next())).reply);
  const { reply, event } = await waiting.receive(await a.next());
  a.socket.send(reply);
  expect(event.type).toBe('open');
  expect((await starting.receive(await b.next())).event.type).toBe('open');
  b.socket.send(await starting.sendText('meet at noon'));
  const frame = await a.next();
  expect(Buffer.from(frame).includes('meet at noon')).toBe(false);
  expect((await waiting.receive(frame)).event).toEqual({ type: 'text', text: 'meet at noon' });
});

test('a third person is refused and the two inside notice nothing', async () => {
  await start();
  const [a, b] = await pair(relay);
  expect(await (await join(relay, ROOM)).closeCode()).toBe(CLOSE.ROOM_FULL);
  a.socket.send(Uint8Array.of(7));
  expect(await b.next()).toEqual(Uint8Array.of(7));
});

test('rooms do not hear each other', async () => {
  await start();
  const [a, b] = await pair(relay, room(1));
  const others = await pair(relay, room(2));
  a.socket.send(Uint8Array.of(1));
  await b.next();
  await sleep(30);
  expect(others.map((client) => client.received.filter((item) => item instanceof Uint8Array))).toEqual([[], []]);
});

// Every pairing needs a new handshake, so the one left behind starts again too. A frame meant
// for the person who left can then never reach the next one.
test('when one leaves the other is told, and both can come back', async () => {
  await start();
  const [a, b] = await pair(relay);
  a.socket.terminate();
  expect(await b.closeCode()).toBe(CLOSE.PEER_LEFT);
  await until(isEmpty, 'everything to be released');
  await pair(relay);
});

// --- one failure never stops the rest ---

test('a failed accept is counted and the next visitor gets in', async () => {
  await start();
  relay.server._handle.onconnection(-4066); // what the system reports when it is out of sockets
  relay.server.emit('error', new Error('accept failed'));
  await pair(relay);
  expect(relay.counts().errors).toBe(2);
});

test('an error while setting a connection up is counted, and leaves nothing behind', async () => {
  await start();
  const original = net.Socket.prototype.setNoDelay;
  net.Socket.prototype.setNoDelay = function (...args) {
    if (this.localPort === relay.port) throw new Error('setup failed'); // the relay's end only
    return original.apply(this, args);
  };
  const outcome = connect(relay).then((client) => client.closeCode(), () => 'refused');
  await until(() => relay.counts().errors > 0, 'the error').finally(() => { net.Socket.prototype.setNoDelay = original; });
  await outcome;
  await until(isEmpty, 'everything to be released');
  await pair(relay);
});

const bad = {
  'text that is not JSON': (s) => s.send('hello'),
  'JSON null': (s) => s.send('null'),
  'a join without a room': (s) => s.send('{}'),
  'a room id that is too short': (s) => s.send(JSON.stringify({ join: 'ab' })),
  'a room id in capitals': (s) => s.send(JSON.stringify({ join: 'A'.repeat(32) })),
  'a room id that is a list': (s) => s.send(JSON.stringify({ join: [ROOM] })),
  'a join sent as bytes': (s) => s.send(Buffer.from(JSON.stringify({ join: ROOM }))),
  'a second join': (s) => { s.send(JSON.stringify({ join: ROOM })); s.send(JSON.stringify({ join: ROOM })); },
  'bytes while alone': (s) => { s.send(JSON.stringify({ join: ROOM })); s.send(Buffer.alloc(3)); },
};
test.each(Object.entries(bad))('%s ends that connection only', async (_, misbehave) => {
  await start();
  const good = await pair(relay, room(1));
  const client = await connect(relay);
  misbehave(client.socket);
  expect(await client.closeCode()).toBe(CLOSE.BAD_MESSAGE);
  good[0].socket.send(Uint8Array.of(1));
  expect(await good[1].next()).toEqual(Uint8Array.of(1));
});

test('an error inside the relay ends that connection only', async () => {
  await start();
  const client = await connect(relay);
  const original = JSON.stringify;
  const message = original({ join: ROOM });
  JSON.stringify = (value, ...rest) => {
    if (value?.type === 'waiting') throw new Error('a mistake of ours');
    return original(value, ...rest);
  };
  client.socket.send(message);
  await client.closeCode().finally(() => { JSON.stringify = original; });
  await until(isEmpty, 'everything to be released');
  expect(relay.counts().errors).toBe(1);
  await pair(relay);
});

test('a message in too many pieces ends the connection', async () => {
  await start();
  const client = await connect(relay);
  for (let i = 0; i < 20; i += 1) client.socket.send('', { fin: false });
  expect(await client.closeCode()).toBe(1008);
});

test('raw garbage, oversized and broken frames never crash it', async () => {
  await start();
  const big = await connect(relay);
  big.socket.send(Buffer.alloc(MAX_FRAME_BYTES + 1));
  expect(await big.closeCode()).toBe(1009);
  const broken = await connect(relay);
  broken.socket._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]));
  await broken.closeCode();
  const raw = net.connect(relay.port, '127.0.0.1');
  raw.on('error', () => {});
  raw.write(randomBytes(500));
  await new Promise((resolve) => { raw.on('close', resolve); raw.resume(); });
  await until(isEmpty, 'everything to be released');
  await pair(relay);
});

// --- limits ---

test('a reader that stops is cut off, and others keep their speed', async () => {
  await start({ limits: { messagesPerSecond: 1e6, messageBurst: 1e6 } });
  const [slow, fast] = await pair(relay, room(1));
  const [c, d] = await pair(relay, room(2));
  slow.socket.pause();
  const flood = setInterval(() => { for (let i = 0; i < 20; i += 1) fast.socket.send(Buffer.alloc(MAX_FRAME_BYTES)); }, 1);
  let worst = 0;
  while (fast.closed === null) {
    const before = performance.now();
    c.socket.send(Uint8Array.of(1));
    await d.next();
    worst = Math.max(worst, performance.now() - before);
  }
  clearInterval(flood);
  expect(fast.closed).toBe(CLOSE.PEER_LEFT);
  expect(worst).toBeLessThan(500);
  await until(() => relay.counts().rooms === 1 && relay.counts().connections === 2, 'only the good room to remain');
});

test('sending too fast ends the connection, a short burst does not', async () => {
  await start({ limits: { messagesPerSecond: 1, messageBurst: 6 } });
  const [a, b] = await pair(relay);
  for (let i = 0; i < 5; i += 1) a.socket.send(Uint8Array.of(i)); // with the join, six
  for (let i = 0; i < 5; i += 1) expect(await b.next()).toEqual(Uint8Array.of(i));
  a.socket.send(Uint8Array.of(9));
  expect(await a.closeCode()).toBe(CLOSE.TOO_MANY);
});

test.each(['ping', 'pong'])('%s floods count too', async (kind) => {
  await start({ limits: { messagesPerSecond: 1, messageBurst: 6 } });
  const client = await connect(relay);
  for (let i = 0; i < 10; i += 1) client.socket[kind]();
  expect(await client.closeCode()).toBe(CLOSE.TOO_MANY);
});

test('silent connections up to the cap run out of time, and new visitors get in', async () => {
  await start({ limits: { connections: 3, connectionsPerAddress: 10, joinMs: 300 } });
  const silent = await Promise.all([connect(relay), connect(relay), connect(relay)]);
  await expect(connect(relay)).rejects.toThrow('refused with 503');
  for (const client of silent) expect(await client.closeCode()).toBe(CLOSE.TOO_SLOW);
  await pair(relay);
});

test('someone who ignores the goodbye does not keep the place', async () => {
  await start({ limits: { joinMs: 50, closeMs: 100 } });
  const client = await connect(relay);
  client.socket.pause();
  await until(isEmpty, 'everything to be released');
});

test('nor can they still take a room', async () => {
  await start({ limits: { joinMs: 50, closeMs: 500 } });
  const client = await connect(relay);
  client.socket.pause();
  await until(() => relay.totals.ended.TOO_SLOW === 1, 'the goodbye');
  client.join(ROOM);
  await sleep(100);
  expect(relay.counts()).toMatchObject({ connections: 1, rooms: 0 });
});

test('one address has a share of the connections, given back afterwards', async () => {
  await start({ limits: { connectionsPerAddress: 2 } });
  const [first] = [await connect(relay), await connect(relay)];
  await expect(connect(relay)).rejects.toThrow('refused with 429');
  first.socket.close();
  await until(() => relay.counts().connections === 1);
  await connect(relay);
});

test('connections that never send a request are bounded too', async () => {
  await start({ limits: { sockets: 5, socketsPerAddress: 3, requestMs: 200 } });
  const raw = Array.from({ length: 4 }, () => net.connect(relay.port, '127.0.0.1').on('error', () => {}).resume());
  let open = 4;
  raw.forEach((socket) => socket.on('close', () => { open -= 1; }));
  await until(() => open === 3, 'the fourth to be refused');
  await until(() => open === 0, 'the rest to run out of time');
  expect((await request(relay, { path: '/healthz' })).status).toBe(200);
});

test('silent sockets from one large IPv6 network are bounded too, and given back', async () => {
  await start({ limits: { socketsPerNetwork: 2 } });
  const visit = (address) => {
    const socket = Object.defineProperty(new net.Socket(), 'remoteAddress', { value: address });
    relay.server.emit('connection', socket);
    return socket;
  };
  const [first, second, third] = [1, 2, 3].map((n) => visit(`2001:db8:1:${n}::1`));
  expect([first, second, third].map((socket) => socket.destroyed)).toEqual([false, false, true]);
  expect(visit('2001:db8:2:1::1').destroyed).toBe(false);
  first.destroy();
  await once(first, 'close');
  expect(visit('2001:db8:1:4::1').destroyed).toBe(false);
});

test('all sockets together are bounded, whoever they belong to', async () => {
  await start({ limits: { sockets: 2, socketsPerAddress: 10 } });
  let closed = 0;
  for (let i = 0; i < 3; i += 1) net.connect(relay.port, '127.0.0.1').on('error', () => {}).on('close', () => { closed += 1; }).resume();
  await until(() => closed === 1, 'the third to be refused');
  await sleep(50);
  expect(closed).toBe(1);
});

test('one address can only join so many rooms a minute', async () => {
  await start({ limits: { joinsPerMinute: 3 } });
  for (let i = 0; i < 3; i += 1) await (await join(relay, room(i))).next();
  expect(await (await join(relay, room(9))).closeCode()).toBe(CLOSE.TOO_MANY);
});

test('a handshake that does not move on is ended', async () => {
  await start({ limits: { handshakeMs: 100 } });
  const [a, b] = await pair(relay);
  for (let i = 0; i < 3; i += 1) b.socket.send(Uint8Array.of(i)); // one side alone can't finish it
  expect(await a.closeCode()).toBe(CLOSE.TOO_SLOW);
  expect(await b.closeCode()).toBe(CLOSE.TOO_SLOW);
});

test('a chat past the handshake stays, until nobody has said anything for too long', async () => {
  await start({ limits: { handshakeMs: 100, quietMs: 400 } });
  const [a, b] = await pair(relay);
  for (const client of [a, b]) for (let i = 0; i < 2; i += 1) client.socket.send(Uint8Array.of(i));
  await sleep(200);
  expect([a.closed, b.closed]).toEqual([null, null]);
  a.socket.send(Uint8Array.of(3)); // one side talking keeps it open for both
  await sleep(250);
  expect([a.closed, b.closed]).toEqual([null, null]);
  expect(await a.closeCode()).toBe(CLOSE.QUIET);
  expect(await b.closeCode()).toBe(CLOSE.QUIET);
});

test('waiting alone also ends', async () => {
  await start({ limits: { quietMs: 100 } });
  expect(await (await join(relay, ROOM)).closeCode()).toBe(CLOSE.QUIET);
});

test('a line that went dead is noticed, a live one stays', async () => {
  await start({ limits: { pingMs: 100 } });
  const [a, b] = await pair(relay);
  await sleep(350);
  expect([a.closed, b.closed]).toEqual([null, null]);
  a.socket.pause(); // no longer answers
  expect(await b.closeCode()).toBe(CLOSE.PEER_LEFT);
  await until(isEmpty, 'everything to be released');
});

test('many abrupt endings leave nothing behind', async () => {
  await start({ limits: { connectionsPerAddress: 100, socketsPerAddress: 100, joinsPerMinute: 1000 } });
  const clients = (await Promise.all(Array.from({ length: 20 }, (_, i) => pair(relay, room(i))))).flat();
  clients.forEach((client, i) => (i % 3 ? client.socket.terminate() : client.socket.close()));
  await until(isEmpty, 'everything to be released');
});

// --- who may connect ---

const look = [
  ['no Origin', { origin: undefined }], ['Origin null', { origin: 'null' }],
  ['another site', { origin: 'http://evil.test' }], ['our name inside another', { origin: 'http://chat.test.evil.test' }],
  ['another scheme', { origin: 'https://chat.test' }], ['another port', { origin: 'http://chat.test:81' }],
  ['the wrong Host', { host: 'evil.test' }],
];
test.each(look)('a live connection with %s is refused', async (_, headers) => {
  await start();
  await expect(connect(relay, { headers })).rejects.toThrow('refused with 403');
  expect(relay.counts().connections).toBe(0);
});

test('only /ws takes live connections', async () => {
  await start();
  await expect(connect(relay, { path: '/other' })).rejects.toThrow('refused with 404');
});

// --- visitor addresses ---

test('X-Real-IP counts only behind the proxy', async () => {
  const from = (ip) => ({ headers: { 'x-real-ip': ip } });
  await start({ limits: { connectionsPerAddress: 1 } });
  await connect(relay, from('203.0.113.1'));
  await expect(connect(relay, from('203.0.113.2'))).rejects.toThrow('429');
  await relay.close();

  await start({ trustProxy: true, limits: { connectionsPerAddress: 1, socketsPerAddress: 1 } });
  await connect(relay, from('203.0.113.1'));
  await connect(relay, from('203.0.113.2'));
  await expect(connect(relay, from('203.0.113.1'))).rejects.toThrow('429');
  // one home network has a whole /64 of IPv6 addresses
  await connect(relay, from('2001:db8:1:2::1'));
  await expect(connect(relay, from('2001:DB8:1:2:ffff::9'))).rejects.toThrow('429');
  await connect(relay, from('2001:db8:1:3::1'));
  // missing or made up: all of them share one place
  await connect(relay, from(undefined));
  await expect(connect(relay, from('not an address'))).rejects.toThrow('429');
});
