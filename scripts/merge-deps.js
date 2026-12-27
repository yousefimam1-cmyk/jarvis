#!/usr/bin/env node
// Puts the packages every src/modules/*/deps.json asks for into package.json. Then run: npm install && npm audit && npm test
// deps.json: {"name": "1.2.3"} or {"dependencies": {...}}; exact versions only, two different versions of one package are an error.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
const from = Object.fromEntries(Object.keys(pkg.dependencies).map((k) => [k, 'package.json']));
let bad = 0;
for (const m of fs.readdirSync(path.join(root, 'src/modules')).sort()) {
  const f = path.join(root, 'src/modules', m, 'deps.json');
  if (!fs.existsSync(f)) continue;
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const [name, v] of Object.entries(j.dependencies ?? j)) {
    if (typeof v !== 'string' || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(v)) { console.error(`${m}: ${name} needs an exact version, not ${JSON.stringify(v)}`); bad++; continue; }
    if (pkg.dependencies[name] && pkg.dependencies[name] !== v) { console.error(`${name}: ${from[name]} wants ${pkg.dependencies[name]}, ${m} wants ${v}`); bad++; continue; }
    if (!pkg.dependencies[name]) console.log(`+ ${name}@${v} (${m})`);
    pkg.dependencies[name] = v; from[name] = m;
  }
}
if (bad) process.exit(1);
pkg.dependencies = Object.fromEntries(Object.entries(pkg.dependencies).sort());
fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
