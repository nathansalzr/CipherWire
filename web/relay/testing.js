// Helpers for the relay's tests.
import { once } from 'node:events';
import http from 'node:http';
import { WebSocket } from 'ws';
import { createRelay } from './relay.js';

export const ROOM = 'a'.repeat(32);
export const room = (n) => n.toString(16).padStart(32, '0');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, what = 'condition') {
  for (let i = 0; i < 300; i += 1) {
    if (await check()) return;
    await sleep(10);
  }
  throw new Error(`waited too long for: ${what}`);
}

// A relay on a free port. Its public address is only a name here: tests send it as Host.
export async function startRelay({ limits, trustProxy = false, files = new Map(), publicOrigin = 'http://chat.test' } = {}) {
  const relay = createRelay({ publicOrigin, trustProxy, files, limits: { tickMs: 10, ...limits } });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  relay.port = relay.server.address().port;
  relay.publicOrigin = publicOrigin;
  return relay;
}

const standard = (relay) => ({ host: new URL(relay.publicOrigin).host, origin: relay.publicOrigin });
const without = (headers) => Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined));

// Opens a connection and keeps everything it receives: JSON notices and bytes, in order.
export async function connect(relay, { headers, path = '/ws' } = {}) {
  const { origin, ...rest } = { ...standard(relay), ...headers };
  const socket = new WebSocket(`ws://127.0.0.1:${relay.port}${path}`, { headers: without({ origin, ...rest }) });
  const client = { socket, received: [], closed: null };
  socket.on('message', (data, binary) => client.received.push(binary ? new Uint8Array(data) : JSON.parse(data)));
  socket.on('close', (code) => { client.closed = code; });
  socket.on('error', () => {});
  let next = 0;
  client.next = async () => {
    await until(() => client.received.length > next || client.closed !== null, 'a message');
    if (client.received.length <= next) throw new Error(`closed with ${client.closed}`);
    next += 1;
    return client.received[next - 1];
  };
  client.closeCode = async () => {
    await until(() => client.closed !== null, 'the connection to close');
    return client.closed;
  };
  client.join = (id) => socket.send(JSON.stringify({ join: id }));
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('unexpected-response', (_, response) => {
      reject(new Error(`refused with ${response.statusCode}`));
      socket.terminate();
    });
    socket.once('error', reject);
  });
  return client;
}

export async function join(relay, id, options) {
  const client = await connect(relay, options);
  client.join(id);
  return client;
}

// Two people in one room, both told so. The first to arrive waits; the second starts.
export async function pair(relay, id = ROOM, options) {
  const waiting = await join(relay, id, options);
  await waiting.next();
  const starting = await join(relay, id, options);
  await Promise.all([waiting.next(), starting.next()]);
  return [waiting, starting];
}

export function request(relay, { path = '/', method = 'GET', headers } = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = http.request({
      host: '127.0.0.1', port: relay.port, path, method, agent: false, setHost: false,
      headers: without({ host: standard(relay).host, ...headers }),
    }, async (response) => {
      let body = '';
      for await (const part of response) body += part;
      resolve({ status: response.statusCode, headers: response.headers, body });
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}
