// Every screen, on a phone, a tablet and a desktop: nothing cut off, and readable for everyone.
// With SHOTS=<folder> it also saves a picture of each. (In WebKit that ends in a failure, because
// taking the picture goes against the page's own style policy.)
import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { bobChanges, button, joinChat, log, match, number, openTab, say, startChat, status, test, together } from './people.js';

const SIZES = [[320, 640], [768, 1024], [1280, 800]];

// Between the groups of digits: people read them aloud.
async function gaps(page) {
  return page.evaluate(() => {
    const boxes = [...document.querySelectorAll('#number span')].map((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect();
    });
    return boxes.slice(1).map((box, i) => (Math.abs(box.top - boxes[i].top) < 4 ? box.left - boxes[i].right : 99));
  });
}

async function check(page, name) {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100); // the drawing follows the new size
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(wide, `${name} at ${width}: wider than the screen`).toBeLessThanOrEqual(0);
    if (name === 'numbers') expect(Math.min(...await gaps(page)), `groups at ${width}`).toBeGreaterThan(8);
    if (name === 'numbers') await expect(button(page, 'They match')).toBeInViewport({ ratio: 1 }); // without scrolling
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${width}.png`, fullPage: true });
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map(({ id, nodes }) => [id, nodes.map(({ target }) => target.join(' '))]), `${name} at ${width}`).toEqual([]);
  }
}

test.describe('looks right at every size', () => {
  test.slow();
  // Without motion, so that nothing is measured halfway.
  const still = (people) => Promise.all(people.map(({ page }) => page.emulateMedia({ reducedMotion: 'reduce' })));

  test('start, invite, waiting', async ({ person }) => {
    const [alice, bob] = [await person(), await person()];
    await still([alice, bob]);
    await check(alice.page, 'start');
    const link = await startChat(alice.page);
    await check(alice.page, 'waiting');
    await bob.page.goto(link);
    await expect(button(bob.page, 'Join the chat')).toBeVisible();
    await check(bob.page, 'invited');
  });

  test('chat, numbers, list', async ({ person }) => {
    const { alice, bob } = await together(person);
    await still([alice, bob]);
    await nameThem(alice.page, 'Sam');
    await say(alice.page, 'Hello Sam');
    await say(bob.page, `A long one: ${'word '.repeat(60)}${'x'.repeat(200)}`);
    await expect(log(alice.page)).toContainText('A long one');
    await expect(log(alice.page)).toContainText('Delivered');
    await check(alice.page, 'chat');
    await number(alice.page);
    await check(alice.page, 'numbers');
    await button(alice.page, 'They match').click();
    await expect(alice.page.getByRole('dialog')).toContainText('The numbers match');
    await check(alice.page, 'matched');
    await button(alice.page, 'Back to the chat').click();
    await check(alice.page, 'verified');
    await button(alice.page, 'All chats').click();
    await expect(button(alice.page, 'Sam, verified')).toBeVisible();
    await check(alice.page, 'list');
  });

  test('the alarm', async ({ person }) => {
    const { alice, bob, link } = await together(person);
    await bob.context.close();
    await expect(status(alice.page)).toContainText('Waiting');
    const eve = await person();
    await still([alice]);
    await joinChat(eve.page, link);
    await expect(alice.page.getByRole('alert')).toContainText('key has changed');
    await check(alice.page, 'alarm');
  });
});

async function nameThem(page, name) {
  if (await button(page, 'More').isVisible()) await button(page, 'More').click();
  await page.getByLabel('Your name for the other person').fill(name);
  await page.getByLabel('Your name for the other person').press('Tab');
}

test('a name is only for the person who gave it', async ({ person }) => {
  const [alice, bob] = [await person(), await person()];
  const sent = [];
  alice.page.on('request', (request) => sent.push(request.url() + (request.postData() ?? '')));
  alice.page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => sent.push(Buffer.from(payload).toString('latin1'))));
  await joinChat(bob.page, await startChat(alice.page));
  await expect(status(alice.page)).toContainText('Connected');
  await nameThem(alice.page, 'Samantha <i>');
  await say(bob.page, 'hello');
  await expect(log(alice.page)).toContainText('Samantha <i>');
  await say(alice.page, 'hi');
  await expect(log(bob.page)).toContainText('hi');
  await expect(bob.page.locator('body')).not.toContainText('Samantha');
  await alice.page.reload();
  await expect(alice.page.getByLabel('Your name for the other person')).toHaveValue('Samantha <i>');
  await expect(status(alice.page)).toContainText('Connected');
  expect(sent.join('\n')).toContain('join');
  expect(sent.join('\n')).not.toContain('Samantha');
});

test('a name given before anyone came is not proof of who came', async ({ person }) => {
  const [alice, stranger] = [await person(), await person()];
  const link = await startChat(alice.page);
  await nameThem(alice.page, 'Sam');
  await joinChat(stranger.page, link);
  await expect(status(stranger.page)).toContainText('Connected');
  await say(stranger.page, 'it is me');
  await expect(log(alice.page).locator('.them .who')).toHaveText('Sam (not verified)');
  await expect(alice.page.locator('.tag.other')).toHaveText('Not verified');
  await expect(alice.page.locator('#chat-title')).toHaveText('Private chat with Sam (not verified)');
  await button(alice.page, 'Compare safety numbers').click();
  await button(alice.page, 'They match').click();
  await button(alice.page, 'Back to the chat').click();
  await expect(log(alice.page).locator('.them .who')).toHaveText('Sam');
  await alice.page.reload();
  await expect(alice.page.locator('#chat-title')).toHaveText('Private chat with Sam');
});

test('a whole chat with only the keyboard', async ({ person, browserName }) => {
  // Safari's own Tab skips buttons unless it is told otherwise; Alt+Tab is its key for all of them.
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  const press = async (page, name, key = 'Enter', step = tab) => {
    const goal = name instanceof RegExp || typeof name === 'string' ? button(page, name) : name;
    await expect(goal).toBeVisible();
    for (let i = 0; i < 25; i += 1) {
      if (await goal.evaluate((element) => element === document.activeElement)) {
        if (key) await page.keyboard.press(key);
        return;
      }
      await page.keyboard.press(step);
    }
    throw new Error('the keyboard does not get there');
  };
  const [alice, bob] = [await person(), await person()];
  await press(alice.page, 'Start a chat');
  await expect(status(alice.page)).toContainText('Waiting');
  const link = await alice.page.getByLabel('Invite link').textContent();
  await bob.page.goto(link);
  await press(bob.page, 'Join the chat');
  await expect(status(alice.page)).toContainText('Connected');
  await expect(alice.page.getByLabel('Message')).toBeFocused();
  await alice.page.keyboard.type('by hand');
  await alice.page.keyboard.press('Enter');
  await expect(log(bob.page)).toContainText('by hand');
  await press(alice.page, 'Compare safety numbers', 'Enter', `Shift+${tab}`); // it is above the messages
  await expect(button(alice.page, 'Not now')).toBeFocused(); // a stray Enter accepts nothing
  await press(alice.page, 'They match', 'Space');
  await expect(button(alice.page, 'Back to the chat')).toBeFocused();
  await alice.page.keyboard.press('Enter');
  await expect(status(alice.page)).toContainText('Connected, verified');
  await press(alice.page, alice.page.getByLabel('Your name for the other person'), null);
  await alice.page.keyboard.type('Sam');
  await press(alice.page, 'All chats');
  await expect(button(alice.page, 'Sam, verified')).toBeVisible();
});

test('the picture never says more than the words', async ({ person }) => {
  const { alice, bob, link } = await together(person);
  const board = alice.page.locator('.board');
  await expect(board).toHaveAttribute('data-end', 'in');
  await bob.context.close();
  await expect(status(alice.page)).toContainText('Waiting');
  await expect(board).toHaveAttribute('data-end', 'loose');
  const eve = await person();
  await joinChat(eve.page, link);
  await expect(status(alice.page)).toContainText('Blocked');
  await expect(board).toHaveAttribute('data-end', 'out');
  await expect(board).toContainText('New key');
});

test('a name that can not be saved says so, and leaving waits', async ({ person }) => {
  const { alice } = await together(person);
  await alice.page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new Error('disk full'); }; });
  await alice.page.getByLabel('Your name for the other person').fill('Sam');
  await button(alice.page, 'All chats').click(); // stays, or nobody would see it
  await expect(alice.page.getByText('could not be saved')).toBeVisible();
  await expect(alice.page.getByLabel('Your name for the other person')).toHaveValue('');
  await alice.page.waitForTimeout(1100);
  await button(alice.page, 'All chats').click(); // once they have seen it, one click is enough
  await expect(button(alice.page, 'Start a chat')).toBeVisible();
});

test('a chat that ends while someone is typing does not take their next key for a click', async ({ person }) => {
  const { alice } = await together(person);
  const other = await openTab(alice.context);
  other.on('dialog', (dialog) => dialog.accept());
  await alice.page.getByLabel('Message').click();
  await alice.page.keyboard.type('I was');
  await button(other, 'Forget this device').click();
  await expect(alice.page.getByRole('alert')).toContainText('no longer saved');
  await alice.page.keyboard.type(' saying');
  await alice.page.keyboard.press('Enter');
  await alice.page.waitForTimeout(200);
  await expect(alice.page.getByRole('alert')).toContainText('no longer saved');
});

test('what an earlier key wrote is never under the name of the next one', async ({ person }) => {
  const people = await together(person);
  const { alice, bob: mallory } = people;
  await nameThem(alice.page, 'Bob');
  await say(mallory.page, 'send me the money');
  await expect(log(alice.page)).toContainText('Bob');
  const bob = await bobChanges(person, people);
  await expect(alice.page.getByRole('heading', { name: 'Private chat with Bob' })).toHaveCount(0);
  await number(alice.page);
  await match(alice.page);
  await say(bob.page, 'the real one');
  await expect(log(alice.page)).toContainText('the real one');
  const senders = await log(alice.page).locator('.who').allTextContents();
  expect(senders).toEqual(['Earlier key', 'Bob']);
  await nameThem(alice.page, 'Robert');
  await expect(log(alice.page).locator('.who')).toHaveText(['Earlier key', 'Robert']);
});

test('forgetting this device takes the name and the link off an open chat', async ({ person }) => {
  const { alice } = await together(person);
  await nameThem(alice.page, 'Secretname');
  const other = await openTab(alice.context);
  other.on('dialog', (dialog) => dialog.accept());
  await button(other, 'Forget this device').click();
  await expect(alice.page.getByRole('alert')).toContainText('no longer saved');
  const left = await alice.page.evaluate(() => document.documentElement.outerHTML + document.getElementById('name').value);
  expect(left).not.toContain('Secretname');
  expect(left).not.toMatch(/#[\w-]{43}/);
});

test.describe('on a phone', () => {
  const title = (page) => page.getByRole('alert').locator('.title');
  const seen = (page) => expect(title(page)).toBeInViewport({ ratio: 1 });

  test('an alarm is in sight when More is open', async ({ person }) => {
    const people = await together(person);
    const { page } = people.alice;
    await page.setViewportSize({ width: 375, height: 667 });
    await button(page, 'More').click();
    await bobChanges(person, people);
    await expect(title(page)).toContainText('key has changed');
    await seen(page);
    await expect(button(page, 'More')).toHaveAttribute('aria-expanded', 'false');
    await nameThem(page, 'Sam'); // a new name is no new alarm
    await expect(title(page)).toContainText('Sam\'s key has changed');
    await expect(button(page, 'More')).toHaveAttribute('aria-expanded', 'true');
  });

  test('a name that can not be saved is seen even when More was closed', async ({ person }) => {
    const { alice: { page } } = await together(person);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new Error('disk full'); }; });
    await button(page, 'More').click();
    await page.getByLabel('Your name for the other person').fill('Sam');
    await button(page, 'More').click({ delay: 300 }); // saving fails while the finger is still down
    await expect(page.getByText('could not be saved')).toBeVisible();
    await button(page, 'More').click();
    await expect(page.getByText('could not be saved')).toBeHidden(); // it can still be closed
  });

  test('a warning is in sight after a reload, and an alarm while typing', async ({ person }) => {
    const people = await together(person);
    const { page } = people.alice;
    await page.setViewportSize({ width: 320, height: 640 });
    const eve = await bobChanges(person, people);
    await expect(title(page)).toContainText('key has changed');
    await eve.context.close();
    await expect(title(page)).toContainText('Someone else');
    await page.reload();
    await expect(title(page)).toContainText('Someone else');
    await seen(page);
    await expect(page.getByLabel('Message')).not.toBeFocused();
    await page.setViewportSize({ width: 390, height: 420 }); // about what the keyboard leaves
    await page.getByLabel('Message').click();
    await expect(button(page, 'I have read this')).toBeInViewport({ ratio: 1 });
    const rest = await page.evaluate(() => document.getElementById('write').getBoundingClientRect().top - document.getElementById('warning').getBoundingClientRect().bottom);
    expect(rest).toBeGreaterThan(90); // for the messages
    await page.locator('#warning').evaluate((warning) => { warning.scrollTop = 500; });
    const again = await person();
    await joinChat(again.page, people.link);
    await expect(title(page)).toContainText('key has changed');
    await seen(page);
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await seen(page);
  });

  test('the newest message stays in sight when the keyboard comes up', async ({ person }) => {
    const { alice, bob } = await together(person);
    const { page } = alice;
    await page.setViewportSize({ width: 375, height: 667 });
    for (let i = 0; i < 12; i += 1) await say(bob.page, `message ${i}`);
    await expect(log(page)).toContainText('message 11');
    await page.setViewportSize({ width: 375, height: 380 });
    await expect(log(page).getByText('message 11')).toBeInViewport({ ratio: 1 });
    await log(page).evaluate((list) => { list.scrollTop = 0; }); // reading further up
    await say(bob.page, 'the newest');
    await expect(button(page, 'New messages')).toBeVisible();
    await expect(log(page).getByText('the newest')).not.toBeInViewport();
    await button(page, 'New messages').click();
    await expect(log(page).getByText('the newest')).toBeInViewport({ ratio: 1 });
    await expect(button(page, 'New messages')).toBeHidden();
    await log(page).evaluate((list) => { list.scrollTop = 0; });
    await say(page, 'my own');
    await expect(log(page).getByText('my own')).toBeInViewport({ ratio: 1 });
  });

  test('waiting starts at the top, with the link in sight', async ({ person }) => {
    const { page } = await person();
    await page.setViewportSize({ width: 320, height: 568 });
    await startChat(page);
    await expect(status(page)).toBeInViewport({ ratio: 1 });
    await expect(page.getByLabel('Invite link')).toBeInViewport({ ratio: 1 });
  });

  test('on its side, comparing starts with what to do and shows every answer', async ({ person }) => {
    const { alice: { page } } = await together(person);
    await page.setViewportSize({ width: 667, height: 375 });
    await number(page);
    await expect(page.getByRole('dialog').getByRole('heading')).toBeInViewport({ ratio: 1 });
    await expect(button(page, 'They do not match')).toBeInViewport({ ratio: 1 });
    const covered = () => page.evaluate(() => document.querySelector('#number').getBoundingClientRect().bottom - document.querySelector('#ask').getBoundingClientRect().top);
    expect(await covered()).toBeLessThanOrEqual(0); // all of the digits at once
    // Also on a device that has none of the narrow fonts.
    await page.evaluate(() => document.documentElement.style.setProperty('--type', 'Verdana, "DejaVu Sans", sans-serif'));
    expect(await covered()).toBeLessThanOrEqual(0);
    await expect(button(page, 'They do not match')).toBeInViewport({ ratio: 1 });
  });

  test('with very large text, scrolling shows every digit, each on the plate', async ({ person, browserName }) => {
    test.skip(browserName !== 'chromium', 'only Chromium lets a test choose the text size');
    const { alice: { page, context } } = await together(person);
    await page.setViewportSize({ width: 375, height: 667 });
    const settings = await context.newCDPSession(page);
    await settings.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
    await number(page);
    const groups = page.locator('#number span');
    for (const i of [0, 5, 11]) {
      await groups.nth(i).scrollIntoViewIfNeeded();
      const onTop = await groups.nth(i).evaluate((group) => {
        const { left, top, width, height } = group.getBoundingClientRect();
        return document.elementFromPoint(left + width / 2, top + height / 2) === group;
      });
      expect(onTop).toBe(true);
    }
    const spill = await page.locator('#number').evaluate((plate) => plate.scrollWidth - plate.clientWidth);
    expect(spill).toBeLessThanOrEqual(0);
  });
});
