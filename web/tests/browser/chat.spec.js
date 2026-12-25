import { test as base, expect } from '@playwright/test';

// Two or more people, each with their own browser profile, on the page as it is built.
const site = 'http://localhost:5176';
const test = base.extend({
  // Gives new people: { page, context, problems }
  person: async ({ browser }, use) => {
    const contexts = [];
    await use(async () => {
      const context = await browser.newContext({ baseURL: site });
      contexts.push(context);
      return { context, page: await openTab(context) };
    });
    // In every test here: nothing went wrong unseen, and the page kept to its own policy.
    for (const page of contexts.flatMap((context) => context.pages())) expect(problems.get(page)).toEqual([]);
    await Promise.all(contexts.map((context) => context.close()));
  },
});

const problems = new WeakMap();
async function openTab(context, address = '/') {
  const page = await context.newPage();
  problems.set(page, []);
  page.on('pageerror', (error) => problems.get(page).push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') problems.get(page).push(message.text()); });
  await page.goto(address);
  return page;
}

const status = (page) => page.getByRole('status');
const log = (page) => page.getByRole('log');
const button = (page, name) => page.getByRole('button', { name });
const OPEN = 'Connected, not verified';

async function startChat(page) {
  await button(page, 'Start a chat').click();
  await expect(status(page)).toContainText('Waiting for the other person');
  return page.getByLabel('Invite link').textContent();
}

async function joinChat(page, link) {
  await page.goto(link);
  await button(page, 'Join the chat').click();
}

async function say(page, text) {
  await page.getByLabel('Message').fill(text);
  await page.getByLabel('Message').press('Enter');
}

async function together(person) {
  const [alice, bob] = [await person(), await person()];
  const link = await startChat(alice.page);
  await joinChat(bob.page, link);
  await expect(status(alice.page)).toContainText(OPEN);
  await expect(status(bob.page)).toContainText(OPEN);
  return { alice, bob, link };
}

async function number(page) {
  await button(page, 'Compare safety numbers').click();
  const text = await page.getByRole('dialog').getByLabel('Safety number').textContent();
  expect(text.replace(/\s+/g, ' ').trim()).toMatch(/^\d{5}( \d{5}){11}$/);
  return text;
}

test('two people start, chat, compare numbers and end', async ({ person }) => {
  const { alice, bob } = await together(person);
  await say(alice.page, 'Hello Bob');
  await expect(log(bob.page)).toContainText('Hello Bob');
  await expect(log(alice.page)).toContainText('Delivered');
  await say(bob.page, 'Hi <b>Alice</b> https://example.com');
  await expect(log(alice.page)).toContainText('Hi <b>Alice</b> https://example.com');
  expect(await log(alice.page).locator('b, a').count()).toBe(0); // text stays text

  expect(await number(alice.page)).toBe(await number(bob.page));
  await button(alice.page, 'They match').click();
  await expect(status(alice.page)).toHaveText('Connected, verified');
  await expect(status(bob.page)).toContainText(OPEN); // Bob has to compare for himself
  await button(bob.page, 'They match').click();
  await expect(status(bob.page)).toHaveText('Connected, verified');

  alice.page.on('dialog', (dialog) => dialog.accept());
  await button(alice.page, 'End this chat').click();
  await expect(button(alice.page, 'Start a chat')).toBeVisible();
  await expect(alice.page.getByRole('listitem')).toHaveCount(0);
  await expect(status(bob.page)).toContainText('Waiting for the other person');
});

test('the secret leaves the address bar at once and never goes to the server', async ({ person }) => {
  const [alice, bob] = [await person(), await person()];
  const link = await startChat(alice.page);
  const secret = new URL(link).hash.slice(1);
  const sent = [];
  for (const { page } of [alice, bob]) {
    page.on('request', (request) => sent.push(request.url(), JSON.stringify(request.headers()), request.postData() ?? ''));
    page.on('websocket', (socket) => {
      sent.push(socket.url());
      socket.on('framesent', ({ payload }) => sent.push(Buffer.from(payload).toString('latin1')));
      socket.on('framereceived', ({ payload }) => sent.push(Buffer.from(payload).toString('latin1')));
    });
  }
  await bob.page.goto(link);
  await expect(button(bob.page, 'Join the chat')).toBeVisible();
  expect(bob.page.url()).toBe(`${site}/`);
  await bob.page.reload(); // before joining: still invited
  await button(bob.page, 'Join the chat').click();
  await expect(status(bob.page)).toContainText(OPEN);
  await say(bob.page, 'the eagle lands at noon');
  await expect(log(alice.page)).toContainText('the eagle lands');
  expect(bob.page.url()).toBe(`${site}/`);
  const everything = sent.join('\n');
  expect(everything).toContain('join');
  // Playwright reports the full address it was told to open; what the browser sends has no #.
  expect(everything.replaceAll(link, '')).not.toContain(secret);
  expect(everything).not.toContain('eagle');
});

test('opening an invite does not join by itself', async ({ person }) => {
  const [alice, bob] = [await person(), await person()];
  const link = await startChat(alice.page);
  await bob.page.goto(link);
  await expect(button(bob.page, 'Join the chat')).toBeVisible();
  await expect(bob.page.getByText('use Signal')).toBeVisible(); // what it can't promise comes first
  await alice.page.waitForTimeout(300);
  await expect(status(alice.page)).toContainText('Waiting');
});

test('a broken link says so', async ({ person }) => {
  const { page } = await person();
  await page.goto('/#abc');
  await expect(page.getByRole('alert')).toContainText('link is incomplete');
});

test('both reload and find each other again, still verified', async ({ person }) => {
  const { alice, bob } = await together(person);
  await number(alice.page);
  await button(alice.page, 'They match').click();
  await bob.page.reload();
  await expect(status(alice.page)).toHaveText('Connected, verified');
  await expect(status(bob.page)).toContainText(OPEN);
  await alice.page.reload();
  await expect(status(alice.page)).toHaveText('Connected, verified');
  await say(alice.page, 'back');
  await expect(log(bob.page)).toContainText('back');
});

test('a closed tab can be picked up from the list', async ({ person }) => {
  const { alice, bob } = await together(person);
  await alice.page.close();
  await expect(status(bob.page)).toContainText('Waiting');
  const page = await openTab(alice.context);
  await expect(page.getByRole('listitem')).toContainText('not verified');
  await page.getByRole('listitem').getByRole('button').click();
  await expect(status(bob.page)).toContainText(OPEN);
});

test('a third person hears that the line is busy, and the chat goes on', async ({ person }) => {
  const { alice, bob, link } = await together(person);
  const carol = await person();
  await joinChat(carol.page, link);
  await expect(status(carol.page)).toContainText('Line busy');
  await say(alice.page, 'still us');
  await expect(log(bob.page)).toContainText('still us');
});

// Bob's browser data is gone, or it is not Bob.
async function bobChanges(person, { bob, link }) {
  await bob.context.close();
  const other = await person();
  await joinChat(other.page, link);
  return other;
}

test('a changed key blocks the chat until the numbers are compared', async ({ person }) => {
  const people = await together(person);
  const { alice } = people;
  const bob = await bobChanges(person, people);
  await expect(alice.page.getByRole('alert')).toContainText('key has changed');
  await expect(status(alice.page)).toContainText('Blocked');
  await expect(button(alice.page, 'Send')).toBeDisabled();
  await say(bob.page, 'it is me');
  await expect(alice.page.getByRole('alert')).toContainText('1 message');
  await expect(log(alice.page)).not.toContainText('it is me');
  // the enter key is no way around the button
  await say(alice.page, 'my secret');
  await expect(log(alice.page)).not.toContainText('my secret');

  await alice.page.reload(); // nor is a reload
  await expect(alice.page.getByRole('alert')).toContainText('key has changed');
  expect(await number(alice.page)).toBe(await number(bob.page));
  await button(alice.page, 'They match').click();
  await expect(status(alice.page)).toHaveText('Connected, verified');
  await expect(alice.page.getByRole('alert')).toBeHidden();
  await say(alice.page, 'good to see you');
  await expect(log(bob.page)).toContainText('good to see you');
});

test('a stranger can not make the alarm go away by leaving', async ({ person }) => {
  const people = await together(person);
  const { alice, bob, link } = people;
  await number(alice.page);
  await button(alice.page, 'They match').click();
  await button(bob.page, 'All chats').click();
  await expect(status(alice.page)).toContainText('Waiting');
  const mallory = await person();
  await joinChat(mallory.page, link);
  await expect(alice.page.getByRole('alert')).toContainText('key has changed');
  await expect(button(alice.page, 'I have read this')).toBeHidden();
  await mallory.context.close();
  await expect(status(alice.page)).toContainText('Waiting');
  await expect(alice.page.getByRole('alert')).toContainText('Someone else was in this chat');
  await alice.page.reload();
  await expect(alice.page.getByRole('alert')).toContainText('Someone else was in this chat');
  await bob.page.getByRole('listitem').getByRole('button').click();
  await expect(status(alice.page)).toHaveText('Connected, verified');
  await expect(alice.page.getByRole('alert')).toContainText('Someone else was in this chat');
  await button(alice.page, 'I have read this').click();
  await expect(alice.page.getByRole('alert')).toBeHidden();
  await alice.page.reload();
  await expect(status(alice.page)).toHaveText('Connected, verified');
  await expect(alice.page.getByRole('alert')).toBeHidden();
});

test('nothing but comparing accepts a changed key: the first focus in the dialog is the way out', async ({ person }) => {
  const people = await together(person);
  await bobChanges(person, people);
  const { page } = people.alice;
  await expect(page.getByRole('alert')).toContainText('key has changed');
  await button(page, 'Compare safety numbers').click();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(status(page)).toContainText('Blocked');
});

test('a key that changes while the numbers are on screen closes them and saves nothing', async ({ person }) => {
  const people = await together(person);
  const { page } = people.alice;
  await number(page);
  await bobChanges(person, people);
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('alert')).toContainText('changed while you were comparing');
  await expect(status(page)).toContainText('Blocked');
});

test('numbers that do not match end the chat for good, link included', async ({ person }) => {
  const { alice, bob, link } = await together(person);
  await number(alice.page);
  await button(alice.page, 'They do not match').click();
  await expect(alice.page.getByRole('alert')).toContainText('did not match');
  await expect(status(bob.page)).toContainText('Waiting');
  await joinChat(alice.page, link);
  await expect(alice.page.getByRole('alert')).toContainText('You ended this chat');
});

test('a chat that can not be saved is not started, and says so', async ({ person }) => {
  const { page } = await person();
  await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new Error('disk full'); }; });
  await button(page, 'Start a chat').click();
  await expect(page.getByRole('alert')).toContainText('did not work: disk full');
});

test('the back to all chats button leaves the chat but keeps it', async ({ person }) => {
  const { alice, bob } = await together(person);
  await button(alice.page, 'All chats').click();
  await expect(alice.page.getByRole('listitem')).toHaveCount(1);
  await expect(status(bob.page)).toContainText('Waiting');
});

test('numbers that do not match are not forgotten when removing the chat fails', async ({ person }) => {
  const { alice } = await together(person);
  await number(alice.page);
  await alice.page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new Error('disk full'); }; });
  await button(alice.page, 'They do not match').click();
  await expect(alice.page.getByRole('alert')).toContainText('did not match');
  await expect(alice.page.getByRole('alert')).toContainText('could not be removed');
  await alice.page.addInitScript(() => {
    if (sessionStorage.broken !== 'no') IDBObjectStore.prototype.put = () => { throw new Error('disk full'); };
  });
  await alice.page.reload(); // it does not connect again, and does not offer to
  await expect(alice.page.getByRole('alert')).toContainText('did not match');
  await expect(button(alice.page, 'Start a chat')).toBeVisible();
  await expect(alice.page.getByRole('listitem')).toHaveCount(0);
  await alice.page.evaluate(() => { sessionStorage.broken = 'no'; });
  await alice.page.reload(); // now it can be removed
  await expect(alice.page.getByRole('alert')).toContainText('did not match');
  await alice.page.reload();
  await expect(alice.page.getByRole('alert')).toBeHidden();
  await expect(alice.page.getByRole('listitem')).toHaveCount(0);
});

test('no part of a link is left in the page after ending or forgetting', async ({ person }) => {
  const { page } = await person();
  page.on('dialog', (dialog) => dialog.accept());
  for (const leave of ['End this chat', 'All chats']) {
    const secret = new URL(await startChat(page)).hash.slice(1);
    await button(page, leave).click();
    await expect(button(page, 'Start a chat')).toBeVisible();
    const left = () => page.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll('input, textarea')].map(({ value }) => value));
    expect(await left()).not.toContain(secret);
  }
});

test('a text that is too long says so and stays', async ({ person }) => {
  const { alice } = await together(person);
  await alice.page.getByLabel('Message').evaluate((box) => { box.value = 'x'.repeat(4001); });
  await alice.page.getByLabel('Message').press('Enter');
  await expect(alice.page.getByText('too long')).toBeVisible();
  await expect(alice.page.getByLabel('Message')).toHaveValue(/^x{4001}$/);
  await say(alice.page, 'short');
  await expect(alice.page.getByText('too long')).toBeHidden();
});

test('a link pasted into an open chat asks first, and going back returns to the chat', async ({ person }) => {
  const { alice, bob } = await together(person);
  const carol = await person();
  const other = await startChat(carol.page);
  await alice.page.evaluate((link) => { location.href = link; }, other);
  await expect(button(alice.page, 'Join the chat')).toBeVisible();
  expect(alice.page.url()).toBe(`${site}/`);
  await expect(status(bob.page)).toContainText('Waiting');
  await alice.page.goBack();
  await expect(status(alice.page)).toContainText(OPEN);
  await expect(status(carol.page)).toContainText('Waiting');
});

test('Enter that finishes a word in Chinese or Japanese does not send', async ({ person }) => {
  const { alice } = await together(person);
  const box = alice.page.getByLabel('Message');
  await box.fill('日本');
  for (const extra of [{ isComposing: true }, { keyCode: 229 }]) {
    await box.evaluate((element, init) => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })), extra);
  }
  await expect(box).toHaveValue('日本');
  await expect(box).toBeFocused();
});

test('the same chat in a second tab is refused, and the first goes on', async ({ person }) => {
  const { alice, bob, link } = await together(person);
  const second = await openTab(alice.context, link);
  await expect(second.getByText('already open in another tab')).toBeVisible();
  await button(second, 'All chats').click();
  await expect(button(second, 'Start a chat')).toBeVisible();
  await say(alice.page, 'one of me');
  await expect(log(bob.page)).toContainText('one of me');
});

test('forgetting this device in one tab ends the chat in another at once', async ({ person }) => {
  const { alice, bob } = await together(person);
  await say(alice.page, 'before');
  const second = await openTab(alice.context);
  second.on('dialog', (dialog) => dialog.accept());
  await button(second, 'Forget this device').click();
  await expect(second.getByText('Everything was removed')).toBeVisible();
  await expect(alice.page.getByRole('alert')).toContainText('no longer saved');
  await expect(button(alice.page, 'Send')).toBeDisabled();
  await expect(log(alice.page)).not.toContainText('before');
  await expect(status(bob.page)).toContainText('Waiting');
  await alice.page.reload(); // which makes no new key
  await expect(button(alice.page, 'Start a chat')).toBeVisible();
  const keys = () => new Promise((resolve) => {
    const opening = indexedDB.open('cipherwire');
    opening.onsuccess = () => {
      const count = opening.result.transaction('identity').objectStore('identity').count();
      count.onsuccess = () => resolve(count.result);
    };
  });
  expect(await alice.page.evaluate(keys)).toBe(0);
});

test('comparing in one tab shows in the list of another at once', async ({ person }) => {
  const { alice } = await together(person);
  const second = await openTab(alice.context);
  await expect(second.getByRole('listitem')).toContainText('not verified');
  await number(alice.page);
  await button(alice.page, 'They match').click();
  await expect(second.getByRole('listitem')).toHaveText(/, verified/);
});

test('a relay restart or lost network reconnects by itself', async ({ person }) => {
  const [alice, bob] = [await person(), await person()];
  const lines = [];
  await alice.page.routeWebSocket('**/ws', (socket) => {
    socket.connectToServer();
    lines.push(socket);
  });
  await alice.page.reload();
  const link = await startChat(alice.page);
  await joinChat(bob.page, link);
  await expect(status(alice.page)).toContainText(OPEN);
  await say(alice.page, 'before');
  await expect(log(bob.page)).toContainText('before');
  await lines.at(-1).close({ code: 1001 });
  await expect.poll(() => lines.length).toBeGreaterThan(1);
  await expect(status(alice.page)).toContainText(OPEN);
  await expect(status(bob.page)).toContainText(OPEN);
  await say(alice.page, 'after');
  await expect(log(bob.page)).toContainText('after');
  await expect(log(bob.page)).toContainText('before');
});

test.describe('a hostile relay', () => {
  // Bob's traffic passes through `change(frame, count)`, which returns what Alice's page
  // sends on, or nothing. Counted from the first encrypted text: two handshake frames before.
  async function attacked(person, change) {
    const [alice, bob] = [await person(), await person()];
    await bob.page.routeWebSocket('**/ws', (socket) => {
      const server = socket.connectToServer();
      let count = 0;
      server.onMessage((message) => {
        if (typeof message === 'string') return socket.send(message);
        count += 1;
        return change(message, count).forEach((frame) => socket.send(frame));
      });
      socket.onMessage((message) => server.send(message));
    });
    await bob.page.reload();
    await joinChat(bob.page, await startChat(alice.page));
    return { alice, bob };
  }

  // Bob joins second, so he starts: he gets one handshake frame, one confirmation, then texts.
  const FIRST_TEXT = 3;

  for (const [what, attack] of [
    ['altered', (frame) => { const copy = Buffer.from(frame); copy[30] ^= 1; return [copy]; }],
    ['made up', () => [Buffer.alloc(272)]],
    ['sent as text', () => ['{"join":"me"}']],
  ]) {
    test(`a message that is ${what} is never shown, and there is a warning`, async ({ person }) => {
      let done = false;
      const { alice, bob } = await attacked(person, (frame, count) => {
        if (count !== FIRST_TEXT || done) return [frame];
        done = true;
        return attack(frame);
      });
      await expect(status(bob.page)).toContainText(OPEN);
      await say(alice.page, 'transfer 100');
      await expect(log(bob.page)).toContainText('altered');
      await expect(log(bob.page)).not.toContainText('transfer');
      await expect(log(alice.page)).toContainText('May not have been delivered');
      await expect(status(bob.page)).toContainText(OPEN); // and a new start
    });
  }

  test('a repeated message is shown once, with a warning', async ({ person }) => {
    const { alice, bob } = await attacked(person, (frame, count) => (count === FIRST_TEXT ? [frame, frame] : [frame]));
    await expect(status(bob.page)).toContainText(OPEN);
    await say(alice.page, 'once');
    await expect(log(bob.page)).toContainText('altered');
    await expect(log(bob.page).getByText('once', { exact: true })).toHaveCount(1);
  });

  test('keys swapped in the handshake never open a chat', async ({ person }) => {
    const { alice, bob } = await attacked(person, (frame) => {
      const copy = Buffer.from(frame);
      copy.fill(9, 0, 32);
      return [copy];
    });
    await expect(log(bob.page)).toContainText('could not be set up');
    await expect(button(bob.page, 'Send')).toBeDisabled();
    await expect(status(alice.page)).not.toContainText('Connected');
    await expect(status(bob.page)).not.toContainText('Connected');
  });
});

test('a browser that can not do the encryption says so and starts nothing', async ({ person }) => {
  const { page } = await person();
  await page.addInitScript(() => Object.defineProperty(crypto, 'subtle', { value: undefined }));
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('browser can not');
  await expect(button(page, 'Start a chat')).toBeHidden();
});
