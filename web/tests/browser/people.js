import { test as base, expect } from '@playwright/test';
import { PORTS } from './ports.js';

// For the tests of the page: two or more people, each with their own browser profile, on the page as it is built.
export const site = `http://localhost:${PORTS.site}`;
export const test = base.extend({
  // Gives new people: { page, context, problems }
  person: async ({ browser }, use) => {
    const contexts = [];
    await use(async () => {
      const context = await browser.newContext({ baseURL: site });
      contexts.push(context);
      return { context, page: await openTab(context) };
    });
    // In every test here: nothing went wrong unseen, and the page kept to its own policy.
    for (const context of contexts) expect(problems.get(context) ?? []).toEqual([]);
    await Promise.all(contexts.map((context) => context.close()));
  },
});

// Safari's remark about a setting that makes room for the keyboard on Android.
export const ANDROID_ONLY = /^Viewport argument key "interactive-widget" not recognized/;

const problems = new WeakMap();
export async function openTab(context, address = '/') {
  const page = await context.newPage();
  if (!problems.has(context)) problems.set(context, []); // also those of tabs that are closed by now
  const seen = problems.get(context);
  page.on('pageerror', (error) => seen.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !ANDROID_ONLY.test(message.text())) seen.push(message.text()); });
  await page.goto(address);
  return page;
}

export const status = (page) => page.getByRole('status');
export const log = (page) => page.getByRole('log');
export const button = (page, name) => page.getByRole('button', { name });
export const OPEN = 'Connected, not verified';

export async function startChat(page) {
  await button(page, 'Start a chat').click();
  await expect(status(page)).toContainText('Waiting for the other person');
  return page.getByLabel('Invite link').textContent();
}

export async function joinChat(page, link) {
  await page.goto(link);
  await button(page, 'Join the chat').click();
}

export async function say(page, text) {
  await page.getByLabel('Message').fill(text);
  await page.getByLabel('Message').press('Enter');
}

export async function together(person) {
  const [alice, bob] = [await person(), await person()];
  const link = await startChat(alice.page);
  await joinChat(bob.page, link);
  await expect(status(alice.page)).toContainText(OPEN);
  await expect(status(bob.page)).toContainText(OPEN);
  return { alice, bob, link };
}

export async function number(page) {
  await button(page, 'Compare safety numbers').click();
  const text = await page.getByRole('dialog').getByLabel('Safety number').textContent();
  expect(text.replace(/\s+/g, ' ').trim()).toMatch(/^\d{5}( \d{5}){11}$/);
  return text;
}

export async function match(page) {
  await button(page, 'They match').click();
  await expect(page.getByRole('dialog')).toContainText('The numbers match');
  await button(page, 'Back to the chat').click();
}

// Bob's browser data is gone, or it is not Bob.
export async function bobChanges(person, { bob, link }) {
  await bob.context.close();
  const other = await person();
  await joinChat(other.page, link);
  return other;
}
