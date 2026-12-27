// Talks to workers/speech/worker.py. Starts it, restarts it with growing pauses, and gives promises for its answers.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const pythonOf = (config) => [config.python, '/opt/venv/bin/python', path.join(ROOT, 'workers/speech/.venv/bin/python')].filter(Boolean).find((p) => existsSync(p)) ?? null;

export function createWorker({ config, modelsDir, log, onWake, spawnFn = spawn }) {
  let child = null; let buf = Buffer.alloc(0); let n = 0; let tries = 0; let stopped = false; let timer = null; let features = {}; let up = null;
  const wait = new Map();
  const failAll = (why) => { for (const w of wait.values()) { clearTimeout(w.timer); w.reject(new Error(why)); } wait.clear(); };

  function start() {
    if (up) return up;
    const py = pythonOf(config);
    if (!py) return Promise.reject(new Error('the speech worker is not installed (workers/speech/setup.sh)'));
    up = new Promise((resolve, reject) => {
      const args = ['-u', path.join(ROOT, 'workers/speech/worker.py'), '--models', modelsDir, '--threads', String(config.threads), '--stt', config.stt === 'groq' ? 'off' : config.stt, '--tts', config.tts, '--wake', config.wake ? 'on' : 'off', '--idle', String(config.idle_seconds), '--keywords', config.keywords.join(',')];
      const c = spawnFn(py, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8' } }); // no secrets in its environment
      child = c; buf = Buffer.alloc(0);
      const boot = setTimeout(() => { reject(new Error('the speech worker did not start in time')); c.kill('SIGKILL'); }, 90_000);
      c.stdin.on('error', () => {});
      c.stderr.on('data', (d) => log.debug(`worker: ${String(d).trim().slice(0, 300)}`));
      c.stdout.on('data', (d) => { buf = buf.length ? Buffer.concat([buf, d]) : d; try { read((h, data) => { if (h.ev === 'ready') { clearTimeout(boot); tries = 0; features = h.features; log.info(`speech worker: ${JSON.stringify(features)}`); resolve(features); } else on(h, data); }); } catch (e) { log.error('speech worker sent something unreadable:', e); c.kill('SIGKILL'); } });
      c.on('error', (e) => { clearTimeout(boot); reject(e); });
      c.on('exit', (code) => {
        clearTimeout(boot); failAll('the speech worker stopped'); reject(new Error(`the speech worker ended (${code})`));
        if (child !== c) return;
        child = null; up = null; features = {};
        if (stopped) return;
        const pause = Math.min(300_000, 2000 * 2 ** tries++); log.warn(`speech worker ended (${code}), again in ${pause / 1000} s`);
        timer = setTimeout(() => { start().catch((e) => log.warn(e.message)); }, pause); timer.unref?.();
      });
    });
    up.catch(() => {});
    return up;
  }
  function read(cb) {
    while (buf.length >= 8) {
      const hl = buf.readUInt32LE(0); const dl = buf.readUInt32LE(4);
      if (hl > 65536 || dl > 40_000_000) throw new Error('bad frame');
      if (buf.length < 8 + hl + dl) return;
      const h = JSON.parse(buf.subarray(8, 8 + hl)); const data = Buffer.from(buf.subarray(8 + hl, 8 + hl + dl));
      buf = buf.subarray(8 + hl + dl); cb(h, data);
    }
  }
  function on(h, data) {
    if (h.ev === 'wake') { onWake?.(h.user, h.at); return; }
    const w = wait.get(h.id); if (!w) return;
    wait.delete(h.id); clearTimeout(w.timer);
    if (h.ev === 'error') w.reject(new Error(h.message)); else w.resolve({ ...h, data });
  }
  function send(head, data = Buffer.alloc(0)) {
    if (!child?.stdin.writable) return false;
    if (head.op === 'feed' && child.stdin.writableLength > 2_000_000) return false;   // too slow: skip rather than pile up
    const h = Buffer.from(JSON.stringify(head)); const l = Buffer.alloc(8); l.writeUInt32LE(h.length, 0); l.writeUInt32LE(data.length, 4);
    child.stdin.write(Buffer.concat([l, h, data])); return true;
  }
  async function call(head, data, ms) {
    await start();
    return new Promise((resolve, reject) => {
      const id = ++n; const t = setTimeout(() => { wait.delete(id); reject(new Error('the speech worker is too slow')); }, ms);
      wait.set(id, { resolve, reject, timer: t });
      if (!send({ ...head, id }, data)) { clearTimeout(t); wait.delete(id); reject(new Error('the speech worker is not running')); }
    });
  }
  return {
    start, get features() { return features; }, get running() { return Boolean(child); },
    feed: (user, pcm) => send({ op: 'feed', user }, pcm), reset: (user) => send({ op: 'reset', user }),
    stt: (pcm) => call({ op: 'stt' }, pcm, 30_000), tts: (o) => call({ op: 'tts', ...o }, undefined, 60_000),
    stop() { stopped = true; clearTimeout(timer); failAll('stopping'); if (child) { send({ op: 'exit' }); const c = child; setTimeout(() => c.kill('SIGKILL'), 2000).unref(); } },
  };
}
