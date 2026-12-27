// The update scripts with a fake docker: what is running after each kind of failure, and is a commit tried again?
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../', import.meta.url));
function server(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jd-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'opt'), bin = path.join(dir, 'bin'), src = path.join(dir, 'repo');
  for (const d of [bin, src, path.join(root, 'releases/old/deploy')]) fs.mkdirSync(d, { recursive: true });
  fs.symlinkSync(path.join(root, 'releases/old'), path.join(root, 'current'));
  fs.writeFileSync(path.join(root, 'compose.env'), 'JARVIS_TAG=old\n'); fs.writeFileSync(path.join(root, '.env'), 'DISCORD_TOKEN=test\n');
  // docker: FAIL_* files switch a step off. "bad" releases are unhealthy or do not start.
  fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env bash
F="${dir}"; tag=$(sed -n 's/^JARVIS_TAG=//p' "${root}/compose.env")
echo "$tag $*" >> "$F/log"
case "$*" in
  *" build") [ ! -e "$F/FAIL_BUILD" ] ;;
  *" up -d"*) if [ -e "$F/FAIL_UP" ] && [ "$tag" != old ]; then exit 1; fi; echo "$tag" > "$F/running" ;;
  "exec jarvis cat"*) echo header; if [ -e "$F/IN_CALL" ]; then echo "1: 0100000A:1234"; fi ;;
  inspect*Health*) if [ -e "$F/FAIL_HEALTH" ] && [ "$tag" != old ]; then echo "unhealthy 1"; else echo "healthy 0"; fi ;;
  inspect*Running*) echo "true 0" ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\n', { mode: 0o755 });
  fs.cpSync(path.join(REPO, 'deploy'), path.join(src, 'deploy'), { recursive: true });
  fs.mkdirSync(path.join(src, 'src')); fs.writeFileSync(path.join(src, 'src/index.js'), '// 1\n');
  const git = (...a) => execFileSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', '1');
  fs.writeFileSync(path.join(dir, 'auto'), '# an old copy\n');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, JARVIS_TEST: '1', JARVIS_ROOT: root, JARVIS_REPO: src, JARVIS_LOCK: path.join(dir, 'lock'), JARVIS_AUTOUPDATE_BIN: path.join(dir, 'auto') };
  const read = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return null; } };
  return {
    dir, root,
    set: (f, on = true) => (on ? fs.writeFileSync(path.join(dir, f), '') : fs.rmSync(path.join(dir, f), { force: true })),
    run: () => spawnSync('bash', [path.join(REPO, 'deploy/autoupdate.sh')], { env, encoding: 'utf8' }),
    later: () => { const f = path.join(root, 'autoupdate.tries'), x = read(f)?.split(' '); if (x) fs.writeFileSync(f, `${x[0]} ${x[1]} 1000\n`); },
    tag: () => /^JARVIS_TAG=(.*)$/m.exec(read(path.join(root, 'compose.env')))[1], running: () => read(path.join(dir, 'running')),
    builds: () => (read(path.join(dir, 'log')) ?? '').split('\n').filter((l) => l.endsWith(' build')).length, auto: () => read(path.join(dir, 'auto')),
  };
}

test('update: a new commit is installed once, and the script on the server is refreshed', (t) => {
  const s = server(t); const r = s.run(); assert.equal(r.status, 0, r.stderr); assert.match(s.running(), /^\d{14}$/); assert.equal(s.tag(), s.running());
  assert.equal(s.auto(), fs.readFileSync(path.join(REPO, 'deploy/autoupdate.sh'), 'utf8').trim());
  assert.equal(s.run().status, 0); assert.equal(s.builds(), 1);
});
for (const bad of ['FAIL_UP', 'FAIL_HEALTH']) {
  test(`update: ${bad}: the old version runs again and that commit is not tried again`, (t) => {
    const s = server(t); s.set(bad); assert.equal(s.run().status, 1); assert.equal(s.running(), 'old'); assert.equal(s.tag(), 'old');
    assert.equal(fs.readlinkSync(path.join(s.root, 'current')), path.join(s.root, 'releases/old'));
    s.later(); s.run(); assert.equal(s.builds(), 1);
  });
}
test('update: a failed build is tried 3 times, not every minute, and changes nothing', (t) => {
  const s = server(t); s.set('FAIL_BUILD'); s.run(); assert.equal(s.builds(), 1); assert.equal(s.tag(), 'old'); assert.equal(s.running(), null);
  s.run(); assert.equal(s.builds(), 1, 'waits'); for (let i = 0; i < 4; i++) { s.later(); s.run(); } assert.equal(s.builds(), 3);
});
test('update: a build that failed for a moment is installed later', (t) => {
  const s = server(t); s.set('FAIL_BUILD'); s.run(); s.set('FAIL_BUILD', false); s.later(); s.run(); assert.match(s.running(), /^\d{14}$/);
});
test('update: a call that lasts for hours does not lose the update', { timeout: 100_000 }, (t) => {
  const s = server(t); s.set('IN_CALL'); assert.equal(s.run().status, 0); assert.equal(s.tag(), 'old'); assert.equal(s.running(), null);
  assert.deepEqual(fs.readdirSync(path.join(s.root, 'releases')), ['old']);
  s.set('IN_CALL', false); s.run(); assert.match(s.running(), /^\d{14}$/);
});
