import { expect, test, vi } from 'vitest';
import { sealExample } from './story.js';

test('the example on the page is really encrypted, and the altered copy really refused', async () => {
  const { sealed, altered, at, works } = await sealExample('Meet at noon');
  expect(sealed).toHaveLength(12 + 16); // the text, and the seal
  expect(new TextDecoder().decode(new Uint8Array(sealed))).not.toContain('Meet');
  expect(altered.filter((byte, i) => byte !== sealed[i])).toHaveLength(1);
  expect(altered[at]).not.toBe(sealed[at]);
  expect(works).toBe(true);
});

test('a browser that opens the altered copy is noticed', async () => {
  vi.spyOn(crypto.subtle, 'decrypt').mockResolvedValue(new TextEncoder().encode('Meet at noon'));
  expect((await sealExample('Meet at noon')).works).toBe(false);
  vi.restoreAllMocks();
});

test('it is a different one every time', async () => {
  const [one, two] = [await sealExample('Meet at noon'), await sealExample('Meet at noon')];
  expect(one.sealed).not.toEqual(two.sealed);
});
