// Text to speech: prepared line -> cache -> ElevenLabs (off by default) -> the free local voice. Everything ends as 48 kHz stereo PCM through ffmpeg.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const FX = {
  none: 'anull',
  // light, clean "house assistant" sound; the same for Arabic and English
  butler: 'highpass=f=75,equalizer=f=180:t=q:w=1:g=1.5,equalizer=f=3200:t=q:w=1.2:g=2,acompressor=threshold=-20dB:ratio=2.5:attack=8:release=120:makeup=2,aecho=0.9:0.5:11|23:0.16|0.09,loudnorm=I=-17:TP=-1.5:LRA=7',
};
const ONES = ['صفر', 'واحد', 'اتنين', 'تلاتة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'تمانية', 'تسعة', 'عشرة', 'حداشر', 'اتناشر', 'تلتاشر', 'أربعتاشر', 'خمستاشر', 'ستاشر', 'سبعتاشر', 'تمنتاشر', 'تسعتاشر'];
const TENS = ['', '', 'عشرين', 'تلاتين', 'أربعين', 'خمسين', 'ستين', 'سبعين', 'تمانين', 'تسعين'];
const HUND = ['', 'مية', 'ميتين', 'تلتمية', 'ربعمية', 'خمسمية', 'ستمية', 'سبعمية', 'تمنمية', 'تسعمية'];
export function arabicNumber(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return n % 10 ? `${ONES[n % 10]} و${TENS[Math.floor(n / 10)]}` : TENS[n / 10];
  if (n < 1000) return n % 100 ? `${HUND[Math.floor(n / 100)]} و${arabicNumber(n % 100)}` : HUND[n / 100];
  return String(n);
}
const SPOKEN = { slade: 'سليد', jarvis: 'جارفيس', mesho: 'ميشو', fadi: 'فادي', bob: 'بوب', wakeel: 'وكيل', mezor: 'ميزور' };
/** Text as it should be read: no links, emoji, markdown or mentions; numbers in Egyptian; crew names in Arabic letters inside Arabic lines. */
export function speakable(text, lang, { names = {}, resolve = () => '' } = {}) {
  let s = String(text ?? '').replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, lang === 'ar' ? ' لينك ' : ' a link ').replace(/<a?:(\w+):\d+>/g, ' ').replace(/<[@#][!&]?(\d+)>/g, (_, id) => ` ${resolve(id)} `).replace(/<t:\d+(?::\w)?>/g, ' ')
    .replace(/[*_~`|>#]/g, ' ').replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, ' ').replace(/(.)\1{4,}/gu, '$1$1$1');
  if (lang === 'ar') {
    s = s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/(?<![\d.:])\d{1,3}(?![\d.:])/g, (d) => arabicNumber(Number(d))).replace(/%/g, ' في المية ');
    const dict = { ...SPOKEN, ...Object.fromEntries(Object.entries(names).map(([k, v]) => [k.toLowerCase(), v])) };
    s = s.replace(/[A-Za-z]+/g, (w) => dict[w.toLowerCase()] ?? w);
  }
  return s.replace(/\s+/g, ' ').trim().slice(0, 400);
}

export function ffmpegPcm(input, args, fx, spawnFn = spawn) {
  return new Promise((resolve, reject) => {
    const c = spawnFn(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args, '-i', 'pipe:0', '-af', fx, '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const o = []; const t = setTimeout(() => c.kill('SIGKILL'), 30_000);
    c.stdout.on('data', (d) => o.push(d)); c.stdin.on('error', () => {}); c.on('error', (e) => { clearTimeout(t); reject(e); });
    c.on('close', (code) => { clearTimeout(t); const b = Buffer.concat(o); if (code || !b.length) reject(new Error('ffmpeg could not prepare the voice')); else resolve(b); });
    c.stdin.end(input);
  });
}

export function createVoiceMaker({ config, env, worker, log, kv, dataDir, lines, fetchFn = fetch, toPcm = ffmpegPcm }) {
  const dir = path.join(dataDir, 'speech'); const packDir = path.join(dir, 'slade_lines'); const cacheDir = path.join(dir, 'cache');
  const byText = new Map((lines ?? []).map((l) => [norm(l.text), l]));
  const month = () => new Date().toISOString().slice(0, 7);
  const id = (...x) => createHash('sha256').update(x.join('\n')).digest('hex').slice(0, 32);
  const readFile = (f) => { try { return fs.readFileSync(f); } catch { return null; } };
  const elevenOff = () => (!config.elevenlabs.enabled ? 'off in config' : !(config.elevenlabs.monthly_chars > 0) ? 'monthly_chars is 0' : !env.ELEVENLABS_API_KEY ? 'ELEVENLABS_API_KEY is missing' : !/^\w{10,40}$/.test(env.ELEVENLABS_VOICE_ID ?? '') ? 'ELEVENLABS_VOICE_ID is missing' : null);
  function save(file, data) { // cache with a size limit: oldest out first
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 }); fs.writeFileSync(file, data, { mode: 0o600 });
    const all = fs.readdirSync(cacheDir).map((f) => { const p = path.join(cacheDir, f); const s = fs.statSync(p); return { p, s: s.size, t: s.mtimeMs }; }).sort((a, b) => a.t - b.t);
    let sum = all.reduce((a, x) => a + x.s, 0);
    for (const x of all) { if (sum <= config.cache_mb * 1e6) break; fs.unlinkSync(x.p); sum -= x.s; }
  }
  async function eleven(text) {
    if (elevenOff()) return null;
    const file = path.join(cacheDir, `el-${id(env.ELEVENLABS_VOICE_ID, config.elevenlabs.model, text)}.mp3`);
    const have = readFile(file); if (have) return have;
    const u = kv.get('eleven'); const used = u?.month === month() ? u.chars : 0;
    if (used + text.length > config.elevenlabs.monthly_chars) return null;
    kv.set('eleven', { month: month(), chars: used + text.length });          // counted before the call: never over the cap
    const r = await fetchFn(`https://api.elevenlabs.io/v1/text-to-speech/${env.ELEVENLABS_VOICE_ID}?output_format=mp3_44100_128`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000), headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ text, model_id: config.elevenlabs.model }) });
    if (!r.ok) throw new Error(`ElevenLabs answered ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer()); save(file, b); return b;
  }
  /**
   * make(text, {lang, profile:'jarvis'|'slade', cache}) -> {pcm (48k stereo s16le), via}
   * profile 'slade' only when the caller has checked who asks. cache:false for things people wrote: they are not stored.
   */
  async function make(text, { lang = 'ar', profile = 'jarvis', voice = config.voice, cache = true, names, resolve } = {}) {
    if (profile === 'slade') {
      const l = byText.get(norm(text)); const f = l && readFile(path.join(packDir, `${l.id}.mp3`));
      if (f) return { pcm: await toPcm(f, [], FX.none), via: 'prepared' };
      try { const b = await eleven(String(text).slice(0, 400)); if (b) return { pcm: await toPcm(b, [], FX.none), via: 'elevenlabs' }; } catch (e) { log.warn(e.message); }
    }
    const s = speakable(text, lang, { names: { ...config.pronounce, ...names }, resolve });
    if (!s) return null;
    const file = path.join(cacheDir, `st-${id(voice, lang, config.speed, config.steps, config.effect, s)}.ogg`);
    const have = cache ? readFile(file) : null;
    if (have) return { pcm: await toPcm(have, [], FX.none), via: 'cache' };
    const a = await worker.tts({ text: s, lang, voice, speed: config.speed, steps: config.steps });
    const pcm = await toPcm(a.data, ['-f', 's16le', '-ar', String(a.rate), '-ac', '1'], FX[config.effect] ?? FX.none);
    if (cache) toOgg(pcm).then((o) => save(file, o)).catch((e) => log.debug(e.message));
    return { pcm, via: 'local', ms: a.ms };
  }
  return { make, elevenOff, used: () => { const u = kv.get('eleven'); return u?.month === month() ? u.chars : 0; } };
}
export const norm = (s) => String(s).replace(/[\u064B-\u0652\u0640.,،؟?!:;"']/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
function toOgg(pcm) {
  return new Promise((resolve, reject) => { const c = spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 's16le', '-ar', '48000', '-ac', '2', '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', '64k', '-ac', '1', '-f', 'ogg', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] }); const o = []; c.stdout.on('data', (d) => o.push(d)); c.stdin.on('error', () => {}); c.on('error', reject); c.on('close', (k) => (k ? reject(new Error('ffmpeg ogg')) : resolve(Buffer.concat(o)))); c.stdin.end(pcm); });
}
