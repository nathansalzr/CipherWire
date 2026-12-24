// Attacks on what the relay can hold: memory, connections and time.
import { once } from 'node:events';
import net from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { ROOM, connect, join, pair, request, sleep, startRelay, until } from './testing.js';

let relay;
const start = async (options) => { relay = await startRelay(options); return relay; };
afterEach(() => relay?.close());

// Sends raw bytes and collects the answer until the relay hangs up.
async function raw(bytes) {
  const socket = net.connect(relay.port, '127.0.0.1').on('error', () => {});
  let answer = '';
  socket.on('data', (data) => { answer += data; });
  socket.write(bytes);
  await once(socket, 'close');
  return answer;
}

// Each piece is kept separately until the message is whole, at a cost far above its size.
test('a message that arrives in tiny pieces is cut off', async () => {
  await start();
  const client = await connect(relay);
  const line = client.socket._socket;
  line.setNoDelay(true);
  line.write(Buffer.from([0x82, 0xfe, 0x40, 0x00, 0, 0, 0, 0])); // bytes, 16 KB of them to come
  // Pauses, or the system hands several over as one. Far fewer than 16 KB in any case.
  for (let i = 0; i < 3000 && client.closed === null; i += 1) {
    line.write(Buffer.of(0));
    await new Promise(setImmediate);
  }
  expect(await client.closeCode()).toBe(1008);
});

test('a frame of the full size in ordinary pieces is fine', async () => {
  await start();
  const [a, b] = await pair(relay);
  const line = a.socket._socket;
  line.write(Buffer.from([0x82, 0xfe, 0x40, 0x00, 0, 0, 0, 0]));
  for (let i = 0; i < 32; i += 1) {
    line.write(Buffer.alloc(512));
    await sleep(1);
  }
  expect((await b.next()).length).toBe(16 * 1024);
});

test('someone who stops reading, says goodbye and stays is removed, and the relay can stop', async () => {
  await start({ limits: { messagesPerSecond: 1e6, messageBurst: 1e6, unsentBytes: 1e9, closeMs: 100 } });
  const [stuck, partner] = await pair(relay);
  stuck.socket.pause();
  for (let i = 0; i < 600; i += 1) partner.socket.send(Buffer.alloc(16 * 1024)); // more than the system buffers
  await until(() => relay.totals.frames === 600, 'the frames to arrive');
  stuck.socket._socket.end();
  await sleep(50);
  partner.socket.close();
  await until(() => relay.counts().connections === 0, 'both to be released');
});

test('stopping does not wait for anyone', async () => {
  await start({ limits: { closeMs: 100 } });
  const client = await connect(relay);
  client.socket.pause();
  net.connect(relay.port, '127.0.0.1').on('error', () => {});
  await sleep(50);
  const before = performance.now();
  await relay.close();
  expect(performance.now() - before).toBeLessThan(1000);
});

test('someone who asks for pages and never reads them runs out of time', async () => {
  const body = Buffer.alloc(200_000);
  await start({ files: new Map([['/', { type: 'text/html', cache: 'no-cache', body }]]), limits: { sockets: 3, visitMs: 300 } });
  const greedy = Array.from({ length: 3 }, () => net.connect(relay.port, '127.0.0.1').on('error', () => {}).pause());
  for (const socket of greedy) socket.write('GET / HTTP/1.1\r\nHost: chat.test\r\n\r\n'.repeat(50));
  await until(() => request(relay, { path: '/healthz' }).then(({ status }) => status === 200, () => false), 'a place for a new visitor');
});

test('that time does not apply to a live connection', async () => {
  await start({ limits: { visitMs: 100 } });
  const [a, b] = await pair(relay);
  await sleep(250);
  expect([a.closed, b.closed]).toEqual([null, null]);
});

test('a large IPv6 network has a share too, given back afterwards', async () => {
  await start({ trustProxy: true, limits: { connectionsPerNetwork: 2 } });
  const from = (ip) => ({ headers: { 'x-real-ip': ip } });
  const first = await connect(relay, from('2001:db8:1:1::1'));
  await connect(relay, from('2001:db8:1:2::1'));
  await expect(connect(relay, from('2001:db8:1:3::1'))).rejects.toThrow('429');
  await connect(relay, from('2001:db8:2:1::1'));
  for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) await connect(relay, from(ip)); // IPv4 has no such groups
  first.socket.close();
  await until(() => relay.counts().connections === 5);
  await connect(relay, from('2001:db8:1:3::1'));
});

test('addresses that left are forgotten', async () => {
  await start({ limits: { joinsPerMinute: 60_000 } });
  const client = await join(relay, ROOM);
  await client.next();
  expect(relay.counts().remembered).toBeGreaterThan(0);
  client.socket.close();
  await until(() => relay.counts().remembered === 0, 'the address to be forgotten');
});

const upgrade = 'GET /ws HTTP/1.1\r\nHost: chat.test\r\nOrigin: http://chat.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n';
test.each([
  ['nonsense', 'nonsense\r\n\r\n', 400],
  ['headers that are too long', `GET / HTTP/1.1\r\nHost: chat.test\r\nX: ${'x'.repeat(20_000)}\r\n\r\n`, 431],
  ['an unfinished request', 'GET / HTTP/1.1\r\n', 408],
  ['an odd Expect', 'GET /nothing HTTP/1.1\r\nHost: chat.test\r\nExpect: cake\r\nConnection: close\r\n\r\n', 404],
  ['a refused live connection', upgrade.replace('Origin: http://chat.test', 'Origin: http://evil.test') + '\r\n', 403],
  ['a broken live connection', `${upgrade}\r\n`, 400],
])('the answer to %s has the security headers and no text', async (_, bytes, status) => {
  await start({ limits: { requestMs: 200 } });
  const [head, body] = (await raw(bytes)).split('\r\n\r\n');
  expect(head).toContain(`HTTP/1.1 ${status} `);
  expect(head).toContain("Content-Security-Policy: default-src 'none'");
  expect(head).toContain('X-Frame-Options: DENY');
  expect(body).toBe('');
});
