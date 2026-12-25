import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { loadFiles } from './site.js';
import { request, startRelay } from './testing.js';

let folder;
let relay;
beforeAll(async () => {
  folder = mkdtempSync(path.join(tmpdir(), 'cipherwire-'));
  mkdirSync(path.join(folder, 'assets'));
  writeFileSync(path.join(folder, 'index.html'), '<!doctype html>hello');
  writeFileSync(path.join(folder, 'assets', 'app-1234.js'), 'let a;');
  relay = await startRelay({ files: loadFiles(folder) });
});
afterAll(async () => {
  await relay.close();
  rmSync(folder, { recursive: true });
});

test('serves the built files with their types', async () => {
  const page = await request(relay);
  expect([page.status, page.body, page.headers['content-type'], page.headers['cache-control']])
    .toEqual([200, '<!doctype html>hello', 'text/html; charset=utf-8', 'no-cache']);
  const script = await request(relay, { path: '/assets/app-1234.js' });
  expect([script.status, script.body, script.headers['content-type']]).toEqual([200, 'let a;', 'text/javascript; charset=utf-8']);
  expect(script.headers['cache-control']).toBe('public, max-age=31536000, immutable');
});

test('files go out compressed to those who take that', async () => {
  const path = '/assets/app-1234.js';
  const packed = await request(relay, { path, headers: { 'Accept-Encoding': 'br, gzip' } });
  expect([packed.headers['content-encoding'], packed.headers.vary]).toEqual(['gzip', 'Accept-Encoding']);
  expect(Number(packed.headers['content-length'])).toBe(gzipSync('let a;', { level: 9 }).length);
  for (const no of ['br', 'gzip;q=0', 'x-gzipped']) {
    const plain = await request(relay, { path, headers: { 'Accept-Encoding': no } });
    expect([plain.headers['content-encoding'], plain.body]).toEqual([undefined, 'let a;']);
  }
});

test('a link still works when another site adds to it', async () => {
  expect((await request(relay, { path: '/?from=mail' })).status).toBe(200);
});

test('HEAD gives the headers only, other methods are refused', async () => {
  const head = await request(relay, { method: 'HEAD' });
  expect([head.status, head.body, head.headers['content-length']]).toEqual([200, '', '20']);
  expect((await request(relay, { method: 'POST' })).status).toBe(405);
});

test.each(['/nothing', '/../package.json', '/%2e%2e/package.json', '/assets', '/assets/', '//', '/index.html/', '/__proto__',
  '/assets\\app-1234.js', 'http://chat.test/'])('%s is not found', async (address) => {
  expect((await request(relay, { path: address })).status).toBe(404);
});

test.each([['a page', {}], ['a missing page', { path: '/nothing' }], ['a refusal', { headers: { host: 'evil.test' } }]])(
  '%s comes with every security header', async (_, options) => {
    const { headers } = await request(relay, options);
    const policy = headers['content-security-policy'].split('; ');
    expect(policy).toEqual(expect.arrayContaining(["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'",
      "base-uri 'none'", "form-action 'none'", "require-trusted-types-for 'script'", "connect-src 'self' ws://chat.test"]));
    expect(policy.join()).not.toMatch(/unsafe|\*|data:/);
    expect(headers).toMatchObject({
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
    });
    expect(headers['permissions-policy']).toContain('camera=(), microphone=(), geolocation=()');
    expect(headers).not.toHaveProperty('strict-transport-security'); // http here
  });

test('HTTPS adds HSTS and a secure live connection', async () => {
  const secure = await startRelay({ publicOrigin: 'https://chat.test' });
  const { headers } = await request(secure);
  await secure.close();
  expect(headers['strict-transport-security']).toMatch(/^max-age=\d{8}$/);
  expect(headers['content-security-policy']).toContain("connect-src 'self' wss://chat.test");
});

test.each(['evil.test', 'chat.test:80', 'chat.test.evil.test', 'CHAT.test'])('Host %s is refused', async (host) => {
  const { status, body } = await request(relay, { headers: { host } });
  expect([status, body]).toEqual([403, '']);
});

test('the health check answers any Host and says nothing', async () => {
  const { status, body } = await request(relay, { path: '/healthz', headers: { host: '10.0.0.1' } });
  expect([status, body]).toEqual([200, '']);
});
