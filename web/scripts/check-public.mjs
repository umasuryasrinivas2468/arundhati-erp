// Runs after every `next build` (package.json), so also before every deploy. Fails when the files any visitor can
// download (.next/static) contain default passwords, attendance times, or anyone from the lists in lib/seed.
import fs from 'node:fs';
import path from 'node:path';

const files = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).isFile());
const people = files('lib/seed').flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/"roll":"([^"]+)"/g)].map((m) => m[1]));
if (!people.length) throw new Error('check-public: no roll numbers found in lib/seed, so there is nothing to compare with');
const secrets = ['aims@123', 'admin123', ...people], times = /["']?inTime["']?:\s*["']\d\d?:\d\d/;

const found = files('.next/static').map((f) => {
  const text = fs.readFileSync(f, 'utf8');
  return { f, n: secrets.filter((s) => text.includes(s)).length + (times.test(text) ? 1 : 0) };
}).filter((x) => x.n);
if (found.length) {
  console.error(`check-public: private data in files that anyone can download:\n${found.map((x) => `  ${x.f} (${x.n} matches)`).join('\n')}\nKeep these lists out of anything a page imports (see lib/rosters.js).`);
  process.exit(1);
}
console.log(`check-public: no default passwords, attendance records or listed students (${people.length}) in the public files`);
