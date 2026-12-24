// Helpers for tests only. Never import this from the app.
export const hex = (bytes) => Buffer.from(bytes).toString('hex');
export const unhex = (text) => new Uint8Array(Buffer.from(text, 'hex'));

// A copy of `bytes` with one bit changed.
export function flipBit(bytes, index) {
  const copy = bytes.slice();
  copy[index] ^= 1;
  return copy;
}
