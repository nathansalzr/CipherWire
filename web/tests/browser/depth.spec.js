// The 3D board on the first pages: it comes when it should, and its absence is never a problem.
import { expect } from '@playwright/test';
import { joinChat, log, openTab, say, startChat, status, test, together } from './people.js';

// These browsers draw 3D without a graphics card, which the page rightly turns down.
const pretendFast = (page, picture = 16) => page.addInitScript((ms) => {
  const { getContext } = HTMLCanvasElement.prototype;
  HTMLCanvasElement.prototype.getContext = function get(type, options) {
    return getContext.call(this, type, { ...options, failIfMajorPerformanceCaveat: false });
  };
  const { getParameter } = WebGL2RenderingContext.prototype;
  WebGL2RenderingContext.prototype.getParameter = function get(name) {
    return [this.RENDERER, 0x9246].includes(name) ? 'a graphics card' : getParameter.call(this, name);
  };
  const frame = window.requestAnimationFrame.bind(window);
  let time = 0;
  window.requestAnimationFrame = (work) => frame(() => work(time += ms));
}, picture);

// Both boards may have to be built first, and each gets 15 seconds before depth.js gives up on it.
const tooSlow = (page) => expect.poll(() => page.evaluate(() => sessionStorage.getItem('flat')), { timeout: 45_000 }).toBe('slow');

const files = (page) => {
  const seen = [];
  page.on('request', (request) => seen.push(new URL(request.url()).pathname));
  return () => seen.filter((path) => path.includes('scene'));
};

test.describe('3D', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'only this one can draw 3D without a graphics card everywhere');
  test.slow();

  async function deepPage(person) {
    const { page } = await person();
    await pretendFast(page);
    await page.setViewportSize({ width: 700, height: 500 });
    await page.reload();
    await expect(page.locator('.hero.deep').first()).toBeAttached({ timeout: 20_000 });
    return page;
  }

  test('takes the place of the drawing, and rests when nothing moves', async ({ person }) => {
    const page = await deepPage(person);
    await expect(page.locator('#start .field')).toBeHidden();
    await expect(page.locator('#start canvas').first()).toHaveAttribute('aria-hidden', 'true');
    await page.waitForTimeout(6000);
    const drawn = await page.evaluate(async () => {
      let count = 0;
      const before = window.requestAnimationFrame;
      window.requestAnimationFrame = (work) => { count += 1; return before(work); };
      await new Promise((resolve) => { setTimeout(resolve, 1000); });
      return count;
    });
    expect(drawn).toBe(0);
  });

  test('the story gets its board too, also on a phone that shows chats instead of the first one', async ({ person }) => {
    const { context, page: chatting } = await person();
    await startChat(chatting);
    const page = await openTab(context);
    await pretendFast(page);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.reload();
    await expect(page.locator('#rooms > li')).toHaveCount(1);
    await expect(page.locator('#start .field')).toBeHidden();
    await page.locator('.steps > li').first().evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await expect(page.locator('.stage.deep canvas')).toBeVisible({ timeout: 10_000 }); // before depth.js gives up on one
    await expect(page.locator('.hero canvas')).toHaveCount(0);
  });

  test('asking for less motion while it is on its way stops it', async ({ person }) => {
    const { page } = await person();
    await pretendFast(page);
    let go;
    const held = new Promise((resolve) => { go = resolve; });
    const asked = new Promise((resolve) => {
      page.route('**/scene-*.js', async (route) => {
        resolve();
        await held;
        await route.continue();
      });
    });
    await page.reload();
    await asked;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    go();
    await page.waitForTimeout(2500);
    await expect(page.locator('canvas')).toHaveCount(0);
    await expect(page.locator('#start .field')).toBeVisible();
  });

  test('a device that is too slow for it gets the drawing, also next time', async ({ person }) => {
    const { page } = await person();
    const seen = files(page);
    await pretendFast(page, 200);
    await page.setViewportSize({ width: 700, height: 500 });
    await page.reload();
    await expect(page.locator('.steps > li').nth(1)).toBeVisible();
    await page.locator('.steps > li').nth(1).evaluate((element) => element.scrollIntoView({ block: 'center' })); // something that moves
    await tooSlow(page);
    await expect(page.locator('#start .field')).toBeVisible();
    await expect(page.locator('canvas')).toHaveCount(0); // neither board
    const before = seen().length;
    await page.reload();
    await page.waitForTimeout(2500);
    expect(seen()).toHaveLength(before);
  });

  // Browsers give a covered window about one picture a second, however fast the computer is.
  const oneASecond = async (person, inFront) => {
    const { page } = await person();
    await pretendFast(page, 1000);
    await page.addInitScript((front) => { document.hasFocus = () => front; }, inFront);
    await page.setViewportSize({ width: 700, height: 500 });
    await page.reload();
    await page.locator('.steps > li').nth(1).evaluate((element) => element.scrollIntoView({ block: 'center' })); // something that moves
    return page;
  };

  test('a window in the background is not taken for a slow device', async ({ person }) => {
    const page = await oneASecond(person, false);
    await expect(page.locator('.stage.deep canvas')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(2500); // long enough for the same pictures to count as slow in front
    expect(await page.evaluate(() => sessionStorage.getItem('flat'))).toBeNull();
    await expect(page.locator('.stage.deep canvas')).toBeVisible();
  });

  test('one picture a second in front is a slow device', async ({ person }) => {
    const page = await oneASecond(person, true);
    await tooSlow(page);
    await expect(page.locator('canvas')).toHaveCount(0);
  });

  test('a lost graphics context brings the drawing back', async ({ person }) => {
    const page = await deepPage(person);
    await page.evaluate(() => document.querySelector('.hero canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
    await expect(page.locator('#start .field')).toBeVisible();
    await expect(page.locator('.hero canvas')).toHaveCount(0);
  });

  test('asking for less motion brings the drawing back', async ({ person }) => {
    const page = await deepPage(person);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.locator('#start .field')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#start canvas')).toHaveCount(0);
  });
});

test('nothing 3D is loaded for less motion, a missing or weak graphics card, or saving data', async ({ person }, { project }) => {
  const { context, page } = await person();
  const seen = files(page);
  if (project.name === 'chromium') {
    await page.reload();
    await page.waitForTimeout(2500); // this browser, as it is, draws without a card
    expect(seen()).toEqual([]);
  }
  await pretendFast(page); // so that only the reason under test is left
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  const before = seen().length;
  await page.waitForTimeout(2500);
  expect(seen()).toHaveLength(before);
  for (const spoil of [
    () => { HTMLCanvasElement.prototype.getContext = () => null; },
    () => { Object.defineProperty(navigator, 'connection', { value: { saveData: true } }); },
  ]) {
    const other = await context.newPage();
    const loaded = files(other);
    await pretendFast(other);
    await other.addInitScript(spoil);
    await other.goto('/');
    await other.waitForTimeout(2500);
    expect(loaded()).toEqual([]);
    await expect(other.locator('#start .field')).toBeVisible();
  }
});

test('nothing 3D is loaded where a chat is open', async ({ person }) => {
  test.slow(); // it waits to see that nothing comes
  const { context } = await person();
  const page = await openTab(context);
  await pretendFast(page);
  const link = await startChat(page);
  const seen = files(page);
  await page.reload();
  await expect(status(page)).toContainText('Waiting');
  await page.waitForTimeout(2500);
  const other = await person();
  await joinChat(other.page, link);
  await expect(status(page)).toContainText('Connected');
  await say(page, 'hello');
  await expect(log(page)).toContainText('Delivered');
  await page.waitForTimeout(2500);
  expect(seen()).toEqual([]);
  await expect(page.locator('canvas')).toHaveCount(0);
});

test('the story shows a line this browser really encrypted, and follows the reading', async ({ person }) => {
  const { page } = await person();
  await expect(page.locator('#sealed')).toHaveText(/^([\da-f]{2} ){27}[\da-f]{2}$/);
  await expect(page.locator('#altered mark')).toHaveText(/^[\da-f]{2}$/);
  for (const n of [1, 2, 3, 0]) {
    await page.locator('.steps > li').nth(n).evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await expect(page.locator('.stage')).toHaveAttribute('data-step', String(n));
  }
});

test('on a small screen the picture changes when the words in sight do', async ({ person }) => {
  const { page } = await person();
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.locator('.steps h3').first()).toBeVisible();
  for (const n of [1, 2, 3]) {
    // The next words have come into the lower part, and the ones before are behind the picture.
    await page.locator('.steps > li').nth(n).evaluate((element) => window.scrollBy(0, element.getBoundingClientRect().top - innerHeight * 0.62));
    await expect(page.locator('.steps h3').nth(n)).toBeInViewport();
    await expect(page.locator('.stage')).toHaveAttribute('data-step', String(n));
  }
});

test('a capsule on the cord never arrives before the message has', async ({ person }) => {
  const { alice, bob } = await together(person);
  await alice.page.evaluate(() => {
    window.ended = 0;
    new MutationObserver((changes) => { for (const { removedNodes } of changes) window.ended += removedNodes.length; }).observe(document.querySelector('.board .capsules'), { childList: true });
  });
  // Bob's page stops confirming: his browser is busy for a moment.
  await bob.page.evaluate(() => { setTimeout(() => { const end = Date.now() + 2500; while (Date.now() < end); }, 0); });
  await say(alice.page, 'on its way');
  await alice.page.waitForTimeout(1200);
  await expect(log(alice.page)).not.toContainText('Delivered');
  await expect(alice.page.locator('.board .capsules > *')).toHaveCount(1);
  const place = await alice.page.evaluate(() => {
    const [board, capsule] = ['.board svg', '.board .capsules > *'].map((one) => document.querySelector(one).getBoundingClientRect());
    return (capsule.left + capsule.width / 2 - board.left) / board.width;
  });
  expect(Math.abs(place - 0.5)).toBeLessThan(0.05); // at the relay, no further
  await expect(log(alice.page)).toContainText('Delivered');
  await expect(alice.page.locator('.board .capsules > *')).toHaveCount(0);
  expect(await alice.page.evaluate(() => window.ended)).toBe(1);
  await expect(log(bob.page)).toContainText('on its way');
  await say(bob.page, 'and back'); // comes in, and is gone when it is there
  await expect.poll(() => alice.page.evaluate(() => window.ended)).toBe(2);
});

