// The page's files and the headers every answer carries.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary',
};

// Reads the whole build once. Later requests are only looked up in this list, so no request
// can name a file outside it.
export function loadFiles(folder) {
  const files = new Map();
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const address = `/${path.relative(folder, full).split(path.sep).join('/')}`;
    const type = TYPES[path.extname(entry.name)];
    if (!type) throw new Error(`no content type for ${address}`);
    // Built files have a hash of their content in the name, so they never change.
    const cache = address.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    const body = readFileSync(full);
    // Compressed once, here. Only files that are the same for everyone, so sizes give nothing away.
    const gzip = /^text|svg/.test(type) ? gzipSync(body, { level: 9 }) : null;
    files.set(address === '/index.html' ? '/' : address, { type, cache, body, gzip });
  }
  if (!files.has('/')) throw new Error('index.html is missing');
  return files;
}

export function securityHeaders(publicOrigin) {
  const { protocol, host } = new URL(publicOrigin);
  const secure = protocol === 'https:';
  return {
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self'",
      "font-src 'self'",
      `connect-src 'self' ${secure ? 'wss' : 'ws'}://${host}`, // older Safari doesn't count ws as 'self'
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      // the page can't turn text into HTML or script, not even by mistake
      "require-trusted-types-for 'script'",
      "trusted-types 'none'",
    ].join('; '),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    ...(secure && { 'Strict-Transport-Security': 'max-age=31536000' }),
  };
}

// "gzip;q=0" means no.
const takesGzip = (accepted = '') => accepted.split(',').some((one) => /^\s*gzip\s*(;\s*q=(1|0\.\d*[1-9]).*)?$/i.test(one));

export function siteHandler({ files, headers, publicOrigin }) {
  const { host } = new URL(publicOrigin);
  return (request, response) => {
    const answer = (status, extra, body = '') => {
      response.writeHead(status, { ...headers, 'Content-Length': Buffer.byteLength(body), ...extra });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    const address = request.url.split('?')[0];
    if (address === '/healthz') return answer(200);
    if (request.headers.host !== host) return answer(403);
    if (request.method !== 'GET' && request.method !== 'HEAD') return answer(405, { Allow: 'GET, HEAD' });
    const file = files.get(address);
    if (!file) return answer(404);
    const about = { 'Content-Type': file.type, 'Cache-Control': file.cache, ...(file.gzip && { Vary: 'Accept-Encoding' }) };
    if (file.gzip && takesGzip(request.headers['accept-encoding'])) return answer(200, { ...about, 'Content-Encoding': 'gzip' }, file.gzip);
    return answer(200, about, file.body);
  };
}
