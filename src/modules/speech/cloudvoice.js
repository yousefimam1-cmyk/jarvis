// Free English voice for the small server (Groq Orpheus). Limits: 200 letters a call, 100 calls a day.
import { Readable } from 'node:stream';
import { ffmpegPcm } from './say.js';
const URL_ = 'https://api.groq.com/openai/v1/audio/speech';
export function pieces(text, max = 190) {
  const s = String(text).replace(/https?:\S+/g, ' ').replace(/<[^>]*>/g, ' ').replace(/[*_~`|#>\[\]]/g, ' ').replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\uFE0F\u20E3]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(s)) return [];
  if (s.length <= max) return [s];                                            // one request: it plays while it is being made
  const out = []; let cur = '';
  for (const w of s.split(' ')) {
    if (!w) continue;
    if (cur && cur.length + w.length + 1 > max) { out.push(cur); cur = ''; }
    cur = (cur ? cur + ' ' : '') + w.slice(0, max);
    if (/[.!?]$/.test(w) && cur.length > 100) { out.push(cur); cur = ''; }
  }
  if (cur) out.push(cur);
  return out;
}
/** Only Latin letters can be read. Words with Arabic letters are left out if most of the text stays, else null. */
export function latinOnly(text) {
  const s = String(text ?? ''); if (!/\p{Script=Arabic}/u.test(s)) return s;
  const kept = s.split(/\s+/).filter((w) => !/\p{Script=Arabic}/u.test(w)).join(' ');
  const letters = (x) => (x.match(/\p{L}/gu) ?? []).length;
  return letters(kept) >= letters(s) * 0.6 ? kept : null;
}

/* ---------- sound while it arrives: 24 kHz mono wav -> 48 kHz stereo, without starting ffmpeg ---------- */
const TAPS = 8;
const RAW = Array.from({ length: TAPS }, (_, k) => { const t = k + 0.5; return Math.sin(Math.PI * t) / (Math.PI * t) * Math.cos(Math.PI * t / (2 * TAPS + 1)) ** 2; });
const H = RAW.map((v) => v / (2 * RAW.reduce((a, b) => a + b, 0)));
const clip = (v) => Math.max(-32768, Math.min(32767, Math.round(v)));
export function createUpsampler() {
  let x = new Array(TAPS - 1).fill(0); let odd = Buffer.alloc(0);
  const run = (more) => {
    x = x.concat(more); const n = x.length - (2 * TAPS - 1); if (n <= 0) return Buffer.alloc(0);
    const out = Buffer.allocUnsafe(n * 8);
    for (let i = 0; i < n; i++) {
      const c = i + TAPS - 1; let m = 0;
      for (let k = 0; k < TAPS; k++) m += H[k] * (x[c - k] + x[c + 1 + k]);
      const a = x[c]; const b = clip(m);
      out.writeInt16LE(a, i * 8); out.writeInt16LE(a, i * 8 + 2); out.writeInt16LE(b, i * 8 + 4); out.writeInt16LE(b, i * 8 + 6);
    }
    x = x.slice(n); return out;
  };
  return {
    push(b) {
      const all = odd.length ? Buffer.concat([odd, b]) : b; const n = all.length >> 1; odd = Buffer.from(all.subarray(n * 2));
      const s = new Array(n); for (let i = 0; i < n; i++) s[i] = all.readInt16LE(i * 2);
      return run(s);
    },
    end: () => run(new Array(TAPS).fill(0)),
  };
}
/** Where the samples of a 24 kHz mono 16-bit wav begin. null = more bytes needed, false = another format. */
export function wavStart(b) {
  if (b.length < 12) return null;
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') return false;
  let p = 12; let known = false;
  while (b.length >= p + 8) {
    const id = b.toString('latin1', p, p + 4); const size = b.readUInt32LE(p + 4);
    if (id === 'data') return known ? p + 8 : false;
    if (id === 'fmt ') {
      if (b.length < p + 24) return null;
      if (b.readUInt16LE(p + 8) !== 1 || b.readUInt16LE(p + 10) !== 1 || b.readUInt32LE(p + 12) !== 24000 || b.readUInt16LE(p + 22) !== 16) return false;
      known = true;
    }
    p += 8 + size + (size & 1);
  }
  return b.length > 65_536 ? false : null;
}
const AHEAD = 192 * 200;                                                      // 200 ms of sound in hand before playing starts

/**
 * make(text) -> {stream: 48 kHz stereo PCM, via, partial} as soon as the first sound is there, or null (then the caller falls back).
 * partial turns true when a later piece failed: the answer should be written as well.
 */
export function createCloudVoice({ config, env, log, kv, fetchFn = fetch, toPcm = ffmpegPcm, now = Date.now }) {
  const day = () => new Date(now()).toISOString().slice(0, 10);
  const used = () => { const u = kv.get('orpheus'); return u?.day === day() ? u.n : 0; };
  let pausedUntil = 0;
  async function piece(input, push, signal) {
    kv.set('orpheus', { day: day(), n: used() + 1 });
    const r = await fetchFn(URL_, { method: 'POST', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(12_000), signal]), headers: { 'content-type': 'application/json', authorization: `Bearer ${env.GROQ_API_KEY}` }, body: JSON.stringify({ model: 'canopylabs/orpheus-v1-english', voice: config.cloud_voice ?? 'troy', input, response_format: 'wav' }) });
    if (!r.ok) {
      if (r.status === 429) pausedUntil = now() + Math.min(600, Number(r.headers.get('retry-after')) || 30) * 1000;
      await r.body?.cancel?.().catch(() => {});
      throw new Error(`Groq voice answered ${r.status}`);
    }
    let head = Buffer.alloc(0); let at = null; const up = createUpsampler();
    for await (const c of r.body ?? []) {
      if (at > 0) { push(up.push(Buffer.from(c))); continue; }
      head = Buffer.concat([head, c]);
      if (at === null && (at = wavStart(head)) > 0) { push(up.push(head.subarray(at))); head = null; }
    }
    push(at > 0 ? up.end() : await toPcm(head, [], 'anull'));                  // an unexpected format goes through ffmpeg, whole
  }
  return async function make(text) {
    const readable = env.GROQ_API_KEY && now() >= pausedUntil ? latinOnly(text) : null; if (!readable) return null;
    const list = pieces(readable); if (!list.length || list.length > 3 || used() + list.length > (config.cloud_voice_per_day ?? 95)) return null;
    const stop = new AbortController();
    const stream = new Readable({ read() {}, destroy(e, cb) { stop.abort(); cb(e); } });
    const res = { stream, via: 'groq', partial: false };
    try {
      await new Promise((yes, fail) => {
        let bytes = 0;
        const late = setTimeout(() => { pausedUntil = now() + 60_000; fail(new Error('Groq voice is too slow')); }, config.cloud_voice_wait_ms ?? 6000);
        const ok = () => { clearTimeout(late); yes(); }; const no = (e) => { clearTimeout(late); fail(e); };
        const push = (pcm) => { if (!pcm.length || stream.destroyed) return; stream.push(pcm); bytes += pcm.length; if (bytes >= AHEAD) ok(); };
        // the next piece is asked for as soon as the one before is complete, long before it has been played
        (async () => { for (const input of list) if (!stream.destroyed) await piece(input, push, stop.signal); })().then(
          () => { if (!bytes) return no(new Error('Groq voice: no sound')); if (!stream.destroyed) stream.push(null); ok(); },
          (e) => { if (bytes < AHEAD) return no(e); if (stream.destroyed) return; log.warn(e.message); res.partial = true; stream.push(null); });
      });
      return res;
    } catch (e) { stream.destroy(); log.warn(e.message); return null; }
  };
}
