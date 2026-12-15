// Lists the licences of every installed npm package under the given workspace folders and flags
// the ones that need a closer look for commercial use. Usage: node docs/tools/licence-audit.mjs <dir>...
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const FLAG = /GPL|SSPL|BUSL|Commons|NC|NonCommercial|Elastic|UNKNOWN|UNLICENSED|SEE LICENSE/i;
const seen = new Map();

function walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const path = join(dir, name);
    if (name.startsWith('@')) for (const sub of readdirSync(path)) visit(join(path, sub));
    else visit(path);
  }
}

function visit(path) {
  const manifest = join(path, 'package.json');
  if (!existsSync(manifest)) return;
  try {
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    let licence = pkg.license ?? pkg.licenses ?? 'UNKNOWN';
    if (Array.isArray(licence)) licence = licence.map(l => l.type ?? l).join(' OR ');
    else if (typeof licence === 'object') licence = licence.type ?? JSON.stringify(licence);
    seen.set(`${pkg.name}@${pkg.version}`, String(licence));
  } catch { /* unreadable manifest: skip */ }
  walk(join(path, 'node_modules'));
}

const roots = process.argv.slice(2);
if (!roots.length) { console.error('Usage: node docs/tools/licence-audit.mjs <workspace dir>...'); process.exit(2); }
for (const root of roots) walk(join(root, 'node_modules'));

const byLicence = {};
for (const [pkg, licence] of seen) (byLicence[licence] ??= []).push(pkg);
let flagged = 0;
for (const [licence, pkgs] of Object.entries(byLicence).sort((a, b) => b[1].length - a[1].length)) {
  const mark = FLAG.test(licence) ? '  <-- check: ' + pkgs.join(', ') : '';
  if (mark) flagged += pkgs.length;
  console.log(String(pkgs.length).padStart(4), licence + mark);
}
console.log(`${seen.size} packages, ${flagged} to check`);
