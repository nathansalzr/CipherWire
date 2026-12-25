// Invite links. The room's secret comes after the #, the part of an address that browsers
// keep to themselves and never send to a server.
const SECRET_TEXT = /^#[\w-]{43}$/; // 32 bytes in base64url

export function inviteLink(origin, secret) {
  const text = btoa(String.fromCharCode(...secret)).replaceAll('+', '-').replaceAll('/', '_').replace('=', '');
  return `${origin}/#${text}`;
}

// -> the secret, or null if this is not an invite
export function readInvite(hash) {
  if (!SECRET_TEXT.test(hash)) return null;
  const secret = Uint8Array.from(atob(hash.slice(1).replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
  // One secret, one way to write it: the last letter has two bits that say nothing.
  return inviteLink('', secret) === `/${hash}` ? secret : null;
}
