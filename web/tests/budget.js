// Runs at the end of `npm run build`: what a visitor has to download stays small, and the 3D
// library never comes with the page itself, so also never with a chat.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const LIMITS = { page: 40_000, later: 180_000 }; // bytes, compressed as relay/site.js sends them
const THREE = '__THREE__'; // a name the library sets, which survives minifying

export function checkBudget(site) {
  const folder = path.join(site, 'assets');
  const code = new Map(readdirSync(folder).filter((name) => name.endsWith('.js')).map((name) => [name, readFileSync(path.join(folder, name), 'utf8')]));
  const first = new Set([...readFileSync(path.join(site, 'index.html'), 'utf8').matchAll(/assets\/([\w.-]+\.js)/g)].map(([, name]) => name));
  // What those need at once: import … from "./x.js", but not import("./x.js").
  for (const name of first) for (const [, next] of code.get(name).matchAll(/(?:from|import)\s*["']\.\/([\w.-]+\.js)["']/g)) first.add(next);
  const size = (names) => names.reduce((sum, name) => sum + gzipSync(code.get(name)).length, 0);
  const later = [...code.keys()].filter((name) => !first.has(name));
  const deep = [...code.keys()].filter((name) => code.get(name).includes(THREE));

  const sizes = { page: size([...first]), later: size(later) };
  const problems = [];
  if (deep.length === 0) problems.push('No 3D file was found, so this check looks for the wrong thing.');
  if (deep.some((name) => first.has(name))) problems.push('The 3D library loads with the page.');
  if (sizes.page > LIMITS.page) problems.push(`The page's code is over ${LIMITS.page / 1000} kB.`);
  if (sizes.later > LIMITS.later) problems.push(`What loads later is over ${LIMITS.later / 1000} kB.`);
  return { sizes, problems };
}

if (import.meta.main) {
  const { sizes, problems } = checkBudget('dist');
  console.log(`Compressed: the page's code ${Math.round(sizes.page / 1000)} kB, what may load later (mostly 3D) ${Math.round(sizes.later / 1000)} kB`);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
}
