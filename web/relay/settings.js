// Settings come from environment variables. The defaults are for this computer only.
const THIS_COMPUTER = ['127.0.0.1', '::1', 'localhost'];
// Browsers keep what a page saves per address and port. A port that other programs rarely use
// keeps them from ending up with CipherWire's.
const PORT = '24743';

function wholeNumber(name, text, max) {
  const number = Number(text);
  if (!/^\d+$/.test(text) || number < 1 || number > max) throw new Error(`${name} must be a number from 1 to ${max}`);
  return number;
}

export function readSettings(env) {
  const host = env.HOST ?? '127.0.0.1';
  const port = wholeNumber('PORT', env.PORT ?? PORT, 65_535);
  const publicOrigin = env.PUBLIC_ORIGIN ?? `http://localhost:${port}`;
  const url = URL.parse(publicOrigin);
  if (!['http:', 'https:'].includes(url?.protocol) || url.origin !== publicOrigin) {
    throw new Error('PUBLIC_ORIGIN must look like https://chat.example, with nothing after it');
  }
  // Without HTTPS anyone on the way could change the page, and with it the encryption.
  const isPublic = !THIS_COMPUTER.includes(host);
  if (isPublic && url.protocol !== 'https:') {
    throw new Error('to be reachable from other computers, PUBLIC_ORIGIN must start with https');
  }
  // Behind a proxy all visitors seem to have one address, and would share one visitor's limits.
  if (isPublic && env.TRUST_PROXY === undefined) {
    throw new Error('to be reachable from other computers, set TRUST_PROXY: 1 behind a proxy that sets X-Real-IP, otherwise 0');
  }
  if (!['0', '1'].includes(env.TRUST_PROXY ?? '0')) throw new Error('TRUST_PROXY must be 1 or 0');
  // "localhost" is both of these. Someone else on the other one would count as this site.
  const hosts = isPublic ? [host] : ['127.0.0.1', '::1'];
  return { hosts, port, publicOrigin, trustProxy: env.TRUST_PROXY === '1', logSeconds: wholeNumber('LOG_SECONDS', env.LOG_SECONDS ?? '60', 86_400) };
}
