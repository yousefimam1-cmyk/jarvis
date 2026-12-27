// Backup voice that runs on this server: Piper "alan" (British English) with sherpa-onnx, sounds from espeak-ng.
// Free, no limit, a little slower than the cloud voice. Used when that one is empty, blocked or offline.
import fs from 'node:fs';
import path from 'node:path';
import { spawn as run } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { ffmpegPcm } from './say.js';
import { latinOnly, pieces } from './cloudvoice.js';

const DIR = process.env.JARVIS_VOICE_DIR || path.join(fileURLToPath(new URL('../../../', import.meta.url)), 'models-voice');
const REST = 15 * 60_000;                    // unload the voice after this long without use

/** Text -> clauses with their closing mark: the voice needs the marks for its melody. */
export const clauses = (text) => (String(text).match(/[^,.?!;:]+[,.?!;:]*/g) ?? []).map((x) => x.trim()).filter((x) => /[\p{L}\p{N}]/u.test(x))
  .map((x) => ({ text: x.replace(/[,.?!;:]+$/, ''), mark: /[,.?!;:]$/.exec(x)?.[0] ?? '' }));

/** One line of sounds per clause. */
export function espeak(list, spawn = run) {
  return new Promise((resolve, reject) => {
    const c = spawn('espeak-ng', ['-q', '--ipa', '-v', 'en-gb', '--stdin'], { stdio: ['pipe', 'pipe', 'ignore'] }), o = [];
    const t = setTimeout(() => c.kill('SIGKILL'), 5000);
    c.on('error', (e) => { clearTimeout(t); reject(e); }); c.stdin.on('error', () => {}); c.stdout.on('data', (d) => o.push(d));
    c.on('close', () => { clearTimeout(t); resolve(Buffer.concat(o).toString('utf8').split('\n').map((x) => x.trim()).filter(Boolean)); });
    c.stdin.end(list.map((x) => x.text).join('\n\n'));
  });
}
export const codepoints = (lines, list) => [...lines.map((x, i) => x + (list[i]?.mark ?? (i === lines.length - 1 ? '.' : ','))).join(' ').normalize('NFD')].map((c) => c.codePointAt(0));

/** Samples -1..1 -> a WAV file, mono 16 bit. */
export function wavOf(samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 30000))), 44 + i * 2);
  return b;
}
const start = (dir) => new Worker(new URL('./localthread.js', import.meta.url), { workerData: { dir }, resourceLimits: { maxOldGenerationSizeMb: 48 } });

export function createLocalVoice({ log, dir = DIR, spawn = start, sounds = espeak, toPcm = ffmpegPcm } = {}) {
  if (!fs.existsSync(path.join(dir, 'tokens.txt'))) return null;
  let thread = null, rest = null, id = 0; const wait = new Map();
  const end = (e) => { thread = null; for (const w of wait.values()) w.reject(e); wait.clear(); };
  function ask(points) {
    if (!thread) {
      const t = thread = spawn(dir);
      t.on('message', (m) => { const w = wait.get(m.id); wait.delete(m.id); if (m.error) w?.reject(new Error(m.error)); else w?.resolve(m); });
      t.on('error', (e) => { if (thread === t) end(e); }); t.on('exit', () => { if (thread === t) end(new Error('the local voice stopped')); });
      t.unref?.(); // after the listeners: they would hold the program open again
    }
    clearTimeout(rest); rest = setTimeout(() => { const t = thread; end(new Error('resting')); void t?.terminate(); }, REST); rest.unref?.();
    return new Promise((resolve, reject) => {
      const n = ++id, t = setTimeout(() => { wait.delete(n); reject(new Error('the local voice is too slow')); }, 20_000);
      const done = (f) => (x) => { clearTimeout(t); f(x); }; wait.set(n, { resolve: done(resolve), reject: done(reject) }); thread.postMessage({ id: n, points });
    });
  }
  return async function make(text) {
    try {
      const s = latinOnly(text); if (!s) return null;
      const list = clauses(pieces(s, 400).slice(0, 4).join(' ')); if (!list.length) return null;
      const { samples, rate } = await ask(codepoints(await sounds(list), list));
      return { pcm: await toPcm(wavOf(samples, rate), [], 'anull'), via: 'local' };
    } catch (e) { log?.warn(`local voice: ${e.message}`); return null; }
  };
}
