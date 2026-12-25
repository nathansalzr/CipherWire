import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { readSettings } from './settings.js';
import { ROOM, connect, pair, until } from './testing.js';

test('without settings it is only reachable from this computer', () => {
  expect(readSettings({})).toEqual({ hosts: ['127.0.0.1', '::1'], port: 24743, publicOrigin: 'http://localhost:24743', trustProxy: false, logSeconds: 60 });
});

test('settings for hosting', () => {
  expect(readSettings({ HOST: '0.0.0.0', PORT: '3000', PUBLIC_ORIGIN: 'https://chat.example', TRUST_PROXY: '1' }))
    .toEqual({ hosts: ['0.0.0.0'], port: 3000, publicOrigin: 'https://chat.example', trustProxy: true, logSeconds: 60 });
});

test.each(['localhost', '::1', '127.0.0.1'])('HOST=%s means all of this computer\'s own addresses', (host) => {
  expect(readSettings({ HOST: host }).hosts).toEqual(['127.0.0.1', '::1']);
});

test.each([
  ['a port that is not one', { PORT: '80a' }, 'PORT'],
  ['a port out of range', { PORT: '70000' }, 'PORT'],
  ['an address with a path', { PUBLIC_ORIGIN: 'https://chat.example/' }, 'PUBLIC_ORIGIN'],
  ['an address that is not the web', { PUBLIC_ORIGIN: 'ftp://chat.example' }, 'PUBLIC_ORIGIN'],
  ['an unclear proxy setting', { TRUST_PROXY: 'yes' }, 'TRUST_PROXY'],
  ['other computers without HTTPS', { HOST: '0.0.0.0' }, 'https'],
  ['other computers without saying if there is a proxy', { HOST: '0.0.0.0', PUBLIC_ORIGIN: 'https://chat.example' }, 'TRUST_PROXY'],
])('refuses %s', (_, env, word) => {
  expect(() => readSettings(env)).toThrow(word);
});

test('the real program: a chat, then a look at everything it printed', async () => {
  const port = 18_473;
  const site = mkdtempSync(path.join(tmpdir(), 'cipherwire-'));
  writeFileSync(path.join(site, 'index.html'), 'page');
  const child = spawn(process.execPath, ['relay/start.js', site], { env: { ...process.env, PORT: String(port), LOG_SECONDS: '1' } });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output += data; });
  try {
    await until(() => output.includes(`http://localhost:${port}`), 'the start line');
    const relay = { port, publicOrigin: `http://localhost:${port}` };
    const [a, b] = await pair(relay, ROOM);
    a.socket.send(Buffer.from('some message'));
    await b.next();
    const nuisance = await connect(relay);
    nuisance.socket.send('nonsense-from-a-visitor');
    await nuisance.closeCode();
    await until(() => output.includes('"BAD_MESSAGE":1'), 'the totals');
    expect(output).not.toMatch(new RegExp(`${ROOM}|127\\.0\\.0\\.1|::1|some message|nonsense`));
    // a second one on the same port says what is wrong, and stops
    const second = spawn(process.execPath, ['relay/start.js', site], { env: { ...process.env, PORT: String(port) } });
    let complaint = '';
    second.stderr.on('data', (data) => { complaint += data; });
    expect((await once(second, 'close'))[0]).toBe(1);
    expect(complaint).toContain(`Port ${port} is already in use`);
  } finally {
    child.kill();
    rmSync(site, { recursive: true });
  }
}, 15_000);

// Browsers try both addresses for "localhost". Whoever has the other one would count as this site
// and could read everything the chat has saved.
test('it answers on both of this computer\'s addresses, and does not start when one is taken', async () => {
  const port = 18_474;
  const site = mkdtempSync(path.join(tmpdir(), 'cipherwire-'));
  writeFileSync(path.join(site, 'index.html'), 'page');
  const run = () => {
    const child = spawn(process.execPath, ['relay/start.js', site], { env: { ...process.env, PORT: String(port) } });
    child.output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { child.output += data; });
    return child;
  };
  const good = run();
  try {
    await until(() => good.output.includes('is running'), 'the start line');
    for (const host of ['127.0.0.1', '[::1]']) {
      const answer = await new Promise((resolve, reject) => { http.get(`http://${host}:${port}/`, { headers: { host: `localhost:${port}` } }, resolve).on('error', reject); });
      expect(answer.statusCode).toBe(200);
      answer.resume();
    }
  } finally {
    good.kill();
    await once(good, 'close');
  }
  try {
    for (const host of ['127.0.0.1', '::1']) {
      const other = net.createServer().listen(port, host);
      await once(other, 'listening');
      const child = run();
      expect((await once(child, 'close'))[0]).toBe(1);
      expect(child.output).toContain(`Port ${port} is already in use`);
      expect(child.output).not.toContain('is running');
      other.close();
      await once(other, 'close');
    }
  } finally {
    rmSync(site, { recursive: true });
  }
}, 15_000);
