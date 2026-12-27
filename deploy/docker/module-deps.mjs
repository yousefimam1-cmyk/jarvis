// Installs packages listed in src/modules/*/deps.json that package.json does not already have.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const [src, app] = process.argv.slice(2);
const have = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8')).dependencies ?? {};
const want = {};
const modules = join(src, 'src', 'modules');
for (const name of existsSync(modules) ? readdirSync(modules) : []) {
  const file = join(modules, name, 'deps.json');
  if (!existsSync(file)) continue;
  const json = JSON.parse(readFileSync(file, 'utf8'));
  for (const [pkg, version] of Object.entries(json.dependencies ?? json)) {
    if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(pkg) || !/^\d+\.\d+\.\d+[\w.+-]*$/.test(String(version))) {
      throw new Error(`${file}: "${pkg}" needs an exact version`);
    }
    if (!(pkg in have)) want[pkg] = version;
  }
}
const list = Object.entries(want).map(([p, v]) => `${p}@${v}`);
if (list.length) {
  console.log('extra module packages:', list.join(' '));
  execFileSync('npm', ['install', '--omit=dev', '--no-save', ...list], { cwd: app, stdio: 'inherit' });
}
