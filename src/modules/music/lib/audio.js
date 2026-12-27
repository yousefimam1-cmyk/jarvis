// Everything that calls ffmpeg / ffprobe.
import { spawn } from 'node:child_process';
import { Transform } from 'node:stream';
import { UA } from './net.js';

const FF = process.env.FFMPEG_PATH || 'ffmpeg', FP = process.env.FFPROBE_PATH || 'ffprobe';
// Real audio containers only: a "song" that is really a playlist could make ffmpeg read other files.
const FORMATS = 'mp3,ogg,wav,w64,aiff,flac,aac,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,asf,amr,caf,ape,wv,ac3';
const SAFE = ['-protocol_whitelist', 'file,pipe,fd', '-format_whitelist', FORMATS];

export const FILTERS = {
  none: { af: null, rate: 1, ar: 'عادي', en: 'normal' },
  bass: { af: 'bass=g=9:f=100', rate: 1, ar: 'بيز تقيل', en: 'bass' },
  treble: { af: 'treble=g=6', rate: 1, ar: 'صوت حاد', en: 'treble' },
  nightcore: { af: 'aresample=48000,asetrate=60000,aresample=48000', rate: 1.25, ar: 'سريع (نايت كور)', en: 'nightcore' },
  slowed: { af: 'aresample=48000,asetrate=40800,aresample=48000,aecho=0.8:0.7:60:0.25', rate: 0.85, ar: 'بطيء مع صدى', en: 'slowed' },
  '8d': { af: 'apulsator=hz=0.09', rate: 1, ar: 'صوت بيلف (8D)', en: '8D' },
  karaoke: { af: 'pan=stereo|c0=c0-0.9*c1|c1=c1-0.9*c0', rate: 1, ar: 'كاريوكي', en: 'karaoke' },
  soft: { af: 'lowpass=f=3500', rate: 1, ar: 'هادي', en: 'soft' },
};

export function run(cmd, args, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => { if (out.length < 2e6) out += d; });
    p.stderr.on('data', (d) => { err = (err + d).slice(-20_000); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve({ out, err }); else reject(new Error(`${cmd} failed: ${err.slice(-300)}`)); });
  });
}
export async function probe(file) {
  const { out } = await run(FP, ['-v', 'error', ...SAFE, '-show_entries', 'format=duration,format_name:format_tags:stream=codec_type,codec_name:stream_tags', '-of', 'json', `file:${file}`], { timeoutMs: 20_000 });
  const j = JSON.parse(out);
  const audio = (j.streams ?? []).find((s) => s.codec_type === 'audio');
  if (!audio) throw new Error('no audio inside');
  const tags = {};
  for (const [k, v] of Object.entries({ ...audio.tags, ...j.format?.tags })) tags[k.toLowerCase()] = v;
  return { duration: Number(j.format?.duration) || 0, codec: audio.codec_name, format: j.format?.format_name, tags };
}
export const TARGET_LUFS = -16;
/** Gain in dB that brings the file to TARGET_LUFS; boosting is limited because a limiter catches the peaks. */
export async function measureGain(file) {
  const { err } = await run(FF, ['-hide_banner', '-nostdin', '-nostats', ...SAFE, '-i', `file:${file}`, '-map', '0:a:0', '-af', 'ebur128', '-f', 'null', '-'], { timeoutMs: 300_000 });
  const i = Number(/Integrated loudness:\s+I:\s+(-?[\d.]+) LUFS/.exec(err)?.[1]);
  if (!Number.isFinite(i) || i <= -69) return 0;
  return Math.round(Math.max(-20, Math.min(12, TARGET_LUFS - i)) * 10) / 10;
}
export function filterChain({ filter = 'none', gain = 0 } = {}) {
  const c = [], af = FILTERS[filter]?.af;
  if (gain) c.push(`volume=${gain}dB`);
  if (af) c.push(af);
  if (gain > 0 || af) c.push('alimiter=limit=0.95:level=0');
  return c.join(',');
}
/** Decodes to s16le 48 kHz stereo. input: {file} | {readable} | {hls} (hls only for stations from our own list). */
export function openPcm(input, { seek = 0, filter = 'none', gain = 0 } = {}) {
  const args = ['-v', 'error'];
  if (input.hls) args.push('-nostdin', '-protocol_whitelist', 'https,http,tls,tcp,crypto', '-user_agent', UA, '-rw_timeout', '15000000', '-i', input.hls);
  else {
    if (!input.readable) args.push('-nostdin');
    if (seek > 0) args.push('-ss', String(seek));
    args.push(...SAFE, '-i', input.file ? `file:${input.file}` : 'pipe:0');
  }
  const af = filterChain({ filter, gain });
  args.push('-map', '0:a:0', '-vn', '-sn', '-dn', ...(af ? ['-af', af] : []), '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');
  const p = spawn(FF, args, { stdio: [input.readable ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  const h = { stream: p.stdout, error: null, killed: false, kill };
  let err = '';
  p.stderr.on('data', (d) => { err = (err + d).slice(-500); });
  p.on('error', (e) => { h.error = e.message; p.stdout.destroy(); });
  p.on('close', (code) => { if (code && !h.killed) h.error = err.trim() || `ffmpeg ${code}`; input.readable?.destroy?.(); });
  p.stdout.once('close', () => kill());
  if (input.readable) { p.stdin.on('error', () => {}); input.readable.on('error', () => p.stdin.end()); input.readable.pipe(p.stdin); }
  function kill() { if (h.killed) return; h.killed = true; if (p.exitCode === null) p.kill('SIGKILL'); input.readable?.destroy?.(); }
  return h;
}
/** Removes the song titles that Shoutcast/Icecast servers mix into the sound. */
export class IcyStripper extends Transform {
  constructor(interval, onTitle) { super(); this.interval = interval; this.left = interval; this.meta = null; this.onTitle = onTitle; }
  _transform(chunk, _e, cb) {
    let i = 0;
    while (i < chunk.length) {
      if (this.meta) {
        const n = Math.min(this.meta.need, chunk.length - i);
        this.meta.parts.push(chunk.subarray(i, i + n)); this.meta.need -= n; i += n;
        if (!this.meta.need) {
          const m = /StreamTitle='(.*?)';/s.exec(Buffer.concat(this.meta.parts).toString('utf8').replace(/\0+$/, ''));
          if (m) this.onTitle?.(m[1].trim().slice(0, 150));
          this.meta = null; this.left = this.interval;
        }
      } else if (this.left === 0) {
        const need = chunk[i++] * 16;
        if (need) this.meta = { need, parts: [] }; else this.left = this.interval;
      } else {
        const n = Math.min(this.left, chunk.length - i);
        this.push(chunk.subarray(i, i + n)); this.left -= n; i += n;
      }
    }
    cb();
  }
}
/** Cuts, levels and converts a sound effect to Ogg Opus. */
export async function makeSfx(src, dst, { start = 0, end = null, maxSec = 15 } = {}) {
  const len = Math.min(maxSec, end ? Math.max(0.1, end - start) : maxSec);
  await run(FF, ['-v', 'error', '-nostdin', '-y', ...(start ? ['-ss', String(start)] : []), ...SAFE, '-i', `file:${src}`, '-t', String(len), '-map', '0:a:0', '-map_metadata', '-1', '-vn',
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000', '-c:a', 'libopus', '-b:a', '96k', '-ac', '2', '-f', 'ogg', `file:${dst}`]);
}
