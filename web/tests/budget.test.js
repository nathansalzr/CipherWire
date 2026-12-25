import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { checkBudget } from './budget.js';

const made = [];
afterEach(() => { for (const folder of made.splice(0)) rmSync(folder, { recursive: true }); });

function site(files) {
  const folder = mkdtempSync(path.join(tmpdir(), 'budget-'));
  made.push(folder);
  mkdirSync(path.join(folder, 'assets'));
  writeFileSync(path.join(folder, 'index.html'), '<script type="module" src="/assets/index-1.js"></script>');
  for (const [name, code] of Object.entries(files)) writeFileSync(path.join(folder, 'assets', name), code);
  return folder;
}
const noise = (bytes) => Array.from({ length: bytes }, () => String.fromCharCode(33 + Math.floor(Math.random() * 90))).join('');

test('a small page that loads 3D later is fine', () => {
  expect(checkBudget(site({ 'index-1.js': 'import("./scene-1.js")', 'scene-1.js': '__THREE__' })).problems).toEqual([]);
});

test.each([
  ['3D that loads with the page', { 'index-1.js': 'import{a}from"./scene-1.js"', 'scene-1.js': '__THREE__' }, 'loads with the page'],
  ['a page that is too large', { 'index-1.js': noise(60_000), 'scene-1.js': '__THREE__' }, 'over 40 kB'],
  ['3D that is too large', { 'index-1.js': '', 'scene-1.js': `__THREE__${noise(260_000)}` }, 'over 180 kB'],
  ['a check that finds nothing to check', { 'index-1.js': '' }, 'No 3D file'],
])('%s is a problem', (_name, files, problem) => {
  expect(checkBudget(site(files)).problems.join()).toContain(problem);
});
