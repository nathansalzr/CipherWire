import { expect, open, test } from './helpers.js';

const publicKey = (page) =>
  page.evaluate(async () => app.hex((await app.loadIdentity(store, await app.loadX25519())).publicKey));
const readRecord = (page) => page.evaluate(async () => (await store.get('identity', 'me'))?.kind);

test('the identity stays the same after a reload', async ({ page }) => {
  const before = await publicKey(page);
  expect(before).toMatch(/^[0-9a-f]{64}$/);
  await open(page);
  expect(await publicKey(page)).toBe(before);
});

test('two tabs opened at the same moment get one identity', async ({ page, context }) => {
  const other = await open(await context.newPage());
  const [a, b] = await Promise.all([publicKey(page), publicKey(other)]);
  expect(a).toBe(b);
  await open(page);
  expect(await publicKey(page)).toBe(a); // and it is the one that was saved
});

test('a chat opens with an identity read back from storage', async ({ page }) => {
  await publicKey(page);
  await open(page);
  const result = await page.evaluate(async () => {
    const x25519 = await app.loadX25519();
    const me = await app.loadIdentity(store, x25519);
    const friend = await x25519.generateKeyPair();
    const room = await app.deriveRoom(app.createRoomSecret());
    const a = await app.Channel.create({ x25519, initiator: true, identity: me, room });
    const b = await app.Channel.create({ x25519, initiator: false, identity: friend, room });
    const third = (await a.receive((await b.receive(await a.start())).reply)).reply;
    const { reply, event } = await b.receive(third);
    await a.receive(reply);
    const { event: message } = await b.receive(await a.sendText('hello'));
    return { knowsMe: app.hex(event.peerKey) === app.hex(me.publicKey), text: message.text };
  });
  expect(result).toEqual({ knowsMe: true, text: 'hello' });
});

test('a native private key cannot be exported, fresh or read back', async ({ page, native }) => {
  test.skip(!native, 'this browser has no X25519 of its own');
  for (let visit = 0; visit < 2; visit += 1) {
    const refused = await page.evaluate(async () => {
      const { privateKey } = await app.loadIdentity(store, app.nativeX25519());
      const tries = await Promise.allSettled(['pkcs8', 'jwk'].map((format) => crypto.subtle.exportKey(format, privateKey)));
      return !privateKey.extractable && tries.every(({ status }) => status === 'rejected');
    });
    expect(refused).toBe(true);
    await open(page);
  }
});

test('a fallback private key is never stored as it is', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { privateKey } = await app.loadIdentity(store, app.fallbackX25519());
    const record = await store.get('identity', 'me');
    const stored = Object.values(record).filter((value) => value instanceof Uint8Array).map(app.hex);
    return { found: stored.some((value) => value.includes(app.hex(privateKey))), extractable: record.wrappingKey.extractable };
  });
  expect(result).toEqual({ found: false, extractable: false });
});

test('a fallback identity survives a reload', async ({ page }) => {
  const load = () => page.evaluate(async () => {
    const { privateKey, publicKey: key } = await app.loadIdentity(store, app.fallbackX25519());
    return app.hex(privateKey) + app.hex(key);
  });
  const before = await load();
  await open(page);
  expect(await load()).toBe(before);
});

test('when the browser gains X25519, the identity stays and moves to a key that cannot be read', async ({ page, native }) => {
  test.skip(!native, 'this browser has no X25519 of its own');
  const before = await page.evaluate(async () => app.hex((await app.loadIdentity(store, app.fallbackX25519())).publicKey));
  expect(await readRecord(page)).toBe('fallback');
  await open(page);
  expect(await publicKey(page)).toBe(before);
  const after = await page.evaluate(async () => {
    const record = await store.get('identity', 'me');
    const x25519 = app.nativeX25519();
    const peer = await x25519.generateKeyPair();
    const agrees = app.hex(await x25519.sharedSecret(record.privateKey, peer.publicKey))
      === app.hex(await x25519.sharedSecret(peer.privateKey, record.publicKey));
    return { fields: Object.keys(record).sort(), extractable: record.privateKey.extractable, agrees };
  });
  expect(after).toEqual({ fields: ['kind', 'privateKey', 'publicKey'], extractable: false, agrees: true });
});

test('when the browser loses X25519, it says so and keeps the identity', async ({ page, native }) => {
  test.skip(!native, 'this browser has no X25519 of its own');
  const before = await publicKey(page);
  const error = await page.evaluate(() => app.loadIdentity(store, app.fallbackX25519()).then(() => null, (e) => e.message));
  expect(error).toContain('needs the browser');
  expect(await publicKey(page)).toBe(before);
});

test('a damaged identity is an error, never quietly replaced', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const x25519 = app.fallbackX25519();
    await app.loadIdentity(store, x25519);
    const good = await store.get('identity', 'me');
    const wrapped = good.wrapped.slice();
    wrapped[0] ^= 1;
    const attempts = [];
    for (const bad of [{ kind: 'something else' }, { ...good, wrapped }, { ...good, publicKey: app.key(9) }]) {
      await store.change(['identity'], async (tx) => tx.put('identity', 'me', bad));
      attempts.push(await app.loadIdentity(store, x25519).then(() => 'loaded', (e) => e.message));
    }
    return attempts;
  });
  expect(results).toEqual(Array(3).fill('the saved identity is damaged'));
});

test('the same goes for a damaged native identity', async ({ page, native }) => {
  test.skip(!native, 'this browser has no X25519 of its own');
  const results = await page.evaluate(async () => {
    const x25519 = app.nativeX25519();
    await app.loadIdentity(store, x25519);
    const good = await store.get('identity', 'me');
    const attempts = [];
    for (const bad of [{ ...good, publicKey: app.key(9) }, { ...good, privateKey: null }, { kind: 'native' }, null]) {
      await store.change(['identity'], async (tx) => tx.put('identity', 'me', bad));
      attempts.push(await app.loadIdentity(store, x25519).then(() => 'loaded', (e) => e.message));
    }
    return attempts;
  });
  expect(results).toEqual(Array(4).fill('the saved identity is damaged'));
});

test('upgrading the key does not bring back an identity that was just forgotten', async ({ page, native }) => {
  test.skip(!native, 'this browser has no X25519 of its own');
  const result = await page.evaluate(async () => {
    const real = app.nativeX25519();
    const outcomes = [];
    for (const replaced of [false, true]) {
      await app.forgetDevice(store);
      const old = await app.loadIdentity(store, app.fallbackX25519());
      let replacement = null;
      // another tab acts while this one is converting the key
      const slow = { ...real, importPrivateKey: async (bytes) => {
        const keys = await real.importPrivateKey(bytes);
        await app.forgetDevice(store);
        if (replaced) replacement = await app.loadIdentity(store, real);
        return keys;
      } };
      const loaded = app.hex((await app.loadIdentity(store, slow)).publicKey);
      const saved = app.hex((await store.get('identity', 'me')).publicKey);
      outcomes.push(loaded === saved && loaded !== app.hex(old.publicKey) && (!replaced || saved === app.hex(replacement.publicKey)));
    }
    return outcomes;
  });
  expect(result).toEqual([true, true]);
});
