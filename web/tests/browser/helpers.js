import { test as base } from '@playwright/test';

// Opens the empty test page and puts the modules on it as `app`. Every test starts with an
// empty browser profile; tabs opened in one test share theirs.
export async function open(page) {
  await page.goto('/tests/browser/blank.html');
  await page.evaluate(async () => {
    const modules = await Promise.all([
      import('/client/crypto/x25519.js'),
      import('/client/crypto/x25519-fallback.js'),
      import('/client/crypto/room.js'),
      import('/client/crypto/channel.js'),
      import('/client/trust/store.js'),
      import('/client/trust/identity.js'),
      import('/client/trust/contacts.js'),
    ]);
    window.app = Object.assign({}, ...modules, {
      hex: (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''),
      key: (n) => new Uint8Array(32).fill(n),
    });
    window.store = await window.app.openStore();
  });
  return page;
}

export const test = base.extend({
  page: async ({ page }, use) => use(await open(page)),
  // whether this browser has its own X25519
  native: async ({ page }, use) => use(await page.evaluate(async () => (await app.loadX25519()).kind === 'native')),
});
export { expect } from '@playwright/test';
