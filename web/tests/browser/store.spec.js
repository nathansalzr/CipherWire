import { expect, open, test } from './helpers.js';

test('a step that fails halfway saves none of it', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const error = await store.change(['rooms', 'identity'], async (tx) => {
      await tx.put('rooms', 'a', 1);
      throw new Error('stop');
    }).catch((e) => e.message);
    return [error, await store.count('rooms')];
  });
  expect(result).toEqual(['stop', 0]);
});

test('a step the browser gives up on at the end is reported, not taken as saved', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const original = IDBDatabase.prototype.transaction;
    let transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      transaction = original.apply(this, args);
      return transaction;
    };
    const outcome = await store.change(['rooms'], async (tx) => {
      await tx.put('rooms', 'a', 1);
      transaction.abort(); // as when the disk is full
    }).then(() => 'saved', () => 'reported');
    IDBDatabase.prototype.transaction = original;
    return [outcome, await store.count('rooms')];
  });
  expect(result).toEqual(['reported', 0]);
});

test('an open tab does not hold up a newer version of the app', async ({ page, context }) => {
  const other = await open(await context.newPage());
  const outcome = await other.evaluate(() => {
    store.change(['rooms'], (tx) => tx.put('rooms', 'a', 1));
    return new Promise((resolve) => {
      const opening = indexedDB.open('cipherwire', 2);
      opening.onsuccess = () => resolve('opened');
      opening.onblocked = () => resolve('blocked');
    });
  });
  expect(outcome).toBe('opened');
  // the old tab is cut off, and hears it the usual way
  const calls = () => [store.count('rooms'), store.get('rooms', 'a'), store.change(['rooms'], () => {})];
  expect(await page.evaluate(`Promise.allSettled((${calls})()).then((all) => all.map(({ status }) => status))`)).toEqual(Array(3).fill('rejected'));
});

test('other tabs hear of a change at once, this one does not, and reading is no change', async ({ page, context }) => {
  const other = await open(await context.newPage());
  for (const tab of [page, other]) {
    await tab.evaluate(() => {
      window.heard = 0;
      store.onOtherTab(() => { window.heard += 1; });
    });
  }
  await page.evaluate(() => store.change(['rooms'], (tx) => tx.get('rooms', 'a')));
  await page.evaluate(() => store.change(['rooms'], async (tx) => {
    await tx.put('rooms', 'a', 1);
    throw new Error('stop');
  }).catch(() => {}));
  await page.evaluate(() => store.change(['rooms'], (tx) => tx.put('rooms', 'a', 1)));
  await expect.poll(() => other.evaluate(() => window.heard)).toBe(1);
  expect(await page.evaluate(() => window.heard)).toBe(0);
});
