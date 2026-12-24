export const utf8 = (text) => new TextEncoder().encode(text);

export function concat(...parts) {
  const all = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

// For public values only: it stops at the first difference, so its timing tells where that is.
export const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

export function requireBytes(value, length, name) {
  if (!(value instanceof Uint8Array) || value.length !== length) throw new Error(`${name} must be ${length} bytes`);
}
