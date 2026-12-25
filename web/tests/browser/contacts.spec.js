import { expect, open, test } from './helpers.js';

// Runs calls on one Contacts object in the page: [method, room, key number] ...
// Keys are 32 equal bytes; the rooms are made by saveRoom from the room's number.
async function run(page, ...calls) {
  return page.evaluate(async (list) => {
    const contacts = new app.Contacts(store);
    const { publicKey: ownKey } = await app.loadIdentity(store, await app.loadX25519());
    const results = [];
    for (const [method, room, key] of list) {
      const { id } = await contacts.saveRoom(new Uint8Array(32).fill(room));
      results.push(await contacts[method](id, { peerKey: app.key(key), ownKey }).then((r) => r ?? 'done', (e) => `error: ${e.message}`));
    }
    return results;
  }, calls);
}

test('a first meeting is remembered as not verified, also after a reload', async ({ page }) => {
  expect(await run(page, ['meet', 1, 5], ['meet', 1, 5])).toEqual(['unverified', 'unverified']);
  await open(page);
  expect(await run(page, ['meet', 1, 5])).toEqual(['unverified']);
});

test('comparing numbers makes it verified, also after a reload', async ({ page }) => {
  expect(await run(page, ['meet', 1, 5], ['confirmCompared', 1, 5], ['meet', 1, 5])).toEqual(['unverified', 'done', 'verified']);
  await open(page);
  expect(await run(page, ['meet', 1, 5])).toEqual(['verified']);
});

test('someone verified in one room is not verified in another', async ({ page }) => {
  // Mallory (5) was compared in room 1, then uses Bob's link to be first in room 2.
  expect(await run(page, ['meet', 1, 5], ['confirmCompared', 1, 5], ['meet', 2, 5])).toEqual(['unverified', 'done', 'unverified']);
});

test('comparing only counts for the identity it was done with', async ({ page }) => {
  const outcome = await page.evaluate(async () => {
    const contacts = new app.Contacts(store);
    const x25519 = await app.loadX25519();
    const old = await app.loadIdentity(store, x25519); // still in use by a tab left open
    await app.forgetDevice(store);
    const now = await app.loadIdentity(store, x25519);
    const { id } = await contacts.saveRoom(app.key(1));
    const [peerKey, results] = [app.key(5), []];
    results.push(await contacts.meet(id, { peerKey, ownKey: old.publicKey }));
    results.push(await contacts.confirmCompared(id, { peerKey, ownKey: old.publicKey }).catch((e) => e.message));
    results.push(await contacts.meet(id, { peerKey, ownKey: now.publicKey }));
    await contacts.confirmCompared(id, { peerKey, ownKey: now.publicKey });
    results.push(await contacts.meet(id, { peerKey, ownKey: old.publicKey }));
    results.push(await contacts.meet(id, { peerKey, ownKey: now.publicKey }));
    return results;
  });
  expect(outcome).toEqual(['unverified', 'your own identity changed since the number was shown', 'unverified', 'unverified', 'verified']);
});

test('another key in the same room is a change, and stays one after a reload', async ({ page }) => {
  expect(await run(page, ['meet', 1, 5], ['confirmCompared', 1, 5], ['meet', 1, 6])).toEqual(['unverified', 'done', 'changed']);
  await open(page);
  expect(await run(page, ['meet', 1, 6])).toEqual(['changed']);
});

test('a changed key is a change even if that key is verified elsewhere', async ({ page }) => {
  expect(await run(page, ['meet', 2, 6], ['confirmCompared', 2, 6], ['meet', 1, 5], ['meet', 1, 6])).toEqual(['unverified', 'done', 'unverified', 'changed']);
});

test('the original key coming back is not a change', async ({ page }) => {
  expect(await run(page, ['meet', 1, 5], ['meet', 1, 6], ['meet', 1, 5])).toEqual(['unverified', 'changed', 'unverified']);
});

test('confirming the new key accepts it, and the old one is no longer verified', async ({ page }) => {
  expect(await run(page, ['meet', 1, 5], ['confirmCompared', 1, 5], ['meet', 1, 6], ['confirmCompared', 1, 6], ['meet', 1, 6], ['meet', 1, 5], ['meet', 2, 5]))
    .toEqual(['unverified', 'done', 'changed', 'done', 'verified', 'changed', 'unverified']);
});

test('confirming a key that changed since it was shown is refused and saves nothing', async ({ page }) => {
  // key 5 was on screen; key 6 arrived before the button was pressed
  expect(await run(page, ['meet', 1, 5], ['meet', 1, 6], ['confirmCompared', 1, 5], ['meet', 1, 6], ['meet', 1, 5]))
    .toEqual(['unverified', 'changed', 'error: the key changed since it was shown', 'changed', 'unverified']);
  // the same when the screen showed a changed key and a third one arrived
  expect(await run(page, ['meet', 1, 6], ['meet', 1, 7], ['confirmCompared', 1, 6], ['meet', 1, 7]))
    .toEqual(['changed', 'changed', 'error: the key changed since it was shown', 'changed']);
});

test('nothing can be confirmed before anyone was met', async ({ page }) => {
  expect(await run(page, ['confirmCompared', 1, 5], ['meet', 1, 5])).toEqual(['error: the key changed since it was shown', 'unverified']);
});

test('two tabs meeting different keys at the same moment do not both accept', async ({ page, context }) => {
  const other = await open(await context.newPage());
  await run(page, ['confirmCompared', 1, 1]); // only saves the room
  const [[a], [b]] = await Promise.all([run(page, ['meet', 1, 5]), run(other, ['meet', 1, 6])]);
  expect([a, b].sort()).toEqual(['changed', 'unverified']);
});

test('unknown rooms and things that are not keys are refused', async ({ page }) => {
  const errors = await page.evaluate(async () => {
    const contacts = new app.Contacts(store);
    const { id } = await contacts.saveRoom(app.key(1));
    const { publicKey: ownKey } = await app.loadIdentity(store, await app.loadX25519());
    const peerKey = app.key(5);
    const nowhere = '0'.repeat(32);
    const attempts = [
      () => contacts.meet(nowhere, { peerKey, ownKey }),
      () => contacts.confirmCompared(nowhere, { peerKey, ownKey }),
      () => contacts.meet(id, { peerKey: new Uint8Array(31), ownKey }),
      () => contacts.confirmCompared(id, { peerKey: 'key', ownKey }),
      () => contacts.meet(id, { peerKey }),
    ];
    return Promise.all(attempts.map((attempt) => attempt().then(() => null, (e) => e.message)));
  });
  expect(errors).toEqual(['unknown room', 'unknown room', 'public key must be 32 bytes', 'public key must be 32 bytes', 'own key must be 32 bytes']);
});

test('a saved room gives back its key after a reload, without the relay seeing the secret', async ({ page }) => {
  const save = () => page.evaluate(async () => {
    const room = await new app.Contacts(store).saveRoom(app.key(3));
    return { id: room.id, key: app.hex(room.key) };
  });
  const saved = await save();
  await open(page);
  expect(await page.evaluate(async (id) => {
    const room = await new app.Contacts(store).openRoom(id);
    return { id: room.id, key: app.hex(room.key) };
  }, saved.id)).toEqual(saved);
  expect(await page.evaluate(() => new app.Contacts(store).openRoom('0'.repeat(32)).then(() => null, (e) => e.message))).toBe('unknown room');
});

test('a room is saved right even if the page wipes the secret at once', async ({ page }) => {
  const same = await page.evaluate(async () => {
    const contacts = new app.Contacts(store);
    const secret = app.key(3);
    const saving = contacts.saveRoom(secret);
    secret.fill(0);
    const { id, key } = await saving;
    return id === (await app.deriveRoom(app.key(3))).id && app.hex((await contacts.openRoom(id)).key) === app.hex(key);
  });
  expect(same).toBe(true);
});

test('a saved room that no longer matches its id is refused', async ({ page }) => {
  const error = await page.evaluate(async () => {
    const contacts = new app.Contacts(store);
    const { id } = await contacts.saveRoom(app.key(3));
    await store.change(['rooms'], async (tx) => tx.put('rooms', id, { ...(await tx.get('rooms', id)), secret: app.key(4) }));
    return contacts.openRoom(id).then(() => null, (e) => e.message);
  });
  expect(error).toBe('the saved room is damaged');
});

test('forgetting the device removes the identity and rooms, with another tab open', async ({ page, context }) => {
  await open(await context.newPage());
  const identity = () => page.evaluate(async () => app.hex((await app.loadIdentity(store, await app.loadX25519())).publicKey));
  const before = await identity();
  await run(page, ['meet', 1, 5], ['confirmCompared', 1, 5]);
  await page.evaluate(() => app.forgetDevice(store));
  expect(await page.evaluate(() => Promise.all(app.STORES.map((name) => store.count(name))))).toEqual([0, 0]);
  expect(await run(page, ['meet', 1, 5])).toEqual(['unverified']);
  expect(await identity()).not.toBe(before);
});

test('the list shows every chat with what is known about the other person, but no ended ones', async ({ page }) => {
  await run(page, ['meet', 1, 5], ['meet', 2, 5], ['confirmCompared', 2, 5], ['meet', 3, 5], ['meet', 3, 6], ['meet', 4, 5]);
  const list = await page.evaluate(async () => {
    const contacts = new app.Contacts(store);
    await contacts.endRoom((await contacts.saveRoom(app.key(4))).id);
    await contacts.saveRoom(app.key(7));
    const names = Object.fromEntries(await Promise.all([1, 2, 3, 4, 7].map(async (n) => [(await app.deriveRoom(app.key(n))).id, n])));
    return (await contacts.list()).map(({ id, trust }) => [names[id], trust]);
  });
  expect(list.sort()).toEqual([[1, 'unverified'], [2, 'verified'], [3, 'changed'], [7, 'nobody']]);
});

test('the secret for an invite link is only given out until someone has come', async ({ page }) => {
  const secrets = await page.evaluate(async () => {
    const contacts = new app.Contacts(store);
    const { publicKey: ownKey } = await app.loadIdentity(store, await app.loadX25519());
    const { id } = await contacts.saveRoom(app.key(3));
    const before = app.hex((await contacts.about(id)).unusedSecret);
    await contacts.meet(id, { peerKey: app.key(5), ownKey });
    return [before, (await contacts.about(id)).unusedSecret];
  });
  expect(secrets).toEqual(['03'.repeat(32), null]);
});

test('meeting the same key again saves nothing, so tabs do not keep waking each other', async ({ page }) => {
  await run(page, ['meet', 1, 5]);
  const puts = await page.evaluate(async () => {
    const contacts = new app.Contacts(store);
    const { publicKey: ownKey } = await app.loadIdentity(store, await app.loadX25519());
    const { id } = await contacts.saveRoom(app.key(1));
    const original = IDBObjectStore.prototype.put;
    let count = 0;
    IDBObjectStore.prototype.put = function (...args) { count += 1; return original.apply(this, args); };
    await contacts.meet(id, { peerKey: app.key(5), ownKey });
    const same = count;
    await contacts.meet(id, { peerKey: app.key(6), ownKey });
    return [same, count];
  });
  expect(puts).toEqual([0, 1]);
});
