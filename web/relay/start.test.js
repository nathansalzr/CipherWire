import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { readSettings } from './settings.js';
import { ROOM, connect, pair, until } from './testing.js';

test('without settings it is only reachable from this computer', () => {
  expect(readSettings({})).toEqual({ host: '127.0.0.1', port: 8080, publicOrigin: 'http://localhost:8080', trustProxy: false, logSeconds: 60 });
});

test('settings for hosting', () => {
  expect(readSettings({ HOST: '0.0.0.0', PORT: '3000', PUBLIC_ORIGIN: 'https://chat.example', TRUST_PROXY: '1' }))
    .toEqual({ host: '0.0.0.0', port: 3000, publicOrigin: 'https://chat.example', trustProxy: true, logSeconds: 60 });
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
