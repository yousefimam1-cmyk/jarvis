// Sentences Jarvis can say without any speech engine: small Ogg Opus files made beforehand (lines/voice/, see workers/speech/render_lines.py).
//   const lines = createPrerendered();  const r = await lines.make(text)  ->  {pcm, via:'prerendered', partial} or null (then write the text instead)
// partial: true = a general sentence was said ("شغلتها.") and the details (song, name) should still be written in the chat.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDecoder } from '../../core/opus.js';
import { arabicNumber } from './say.js';

export const LINES_DIR = fileURLToPath(new URL('./lines/voice/', import.meta.url));
const AR_NAMES = { slade: 'سليد', jarvis: 'جارفيس', mesho: 'ميشو', misho: 'ميشو', fadi: 'فادي', bob: 'بوب', wakeel: 'وكيل', mezor: 'ميزور', akho: 'أخو', a5o: 'أخو', ahmed: 'أحمد', gg: 'جي جي', riot: 'رايوت', groq: 'جروك', xp: 'إكس بي', mvp: 'إم في بي' };
const EN_NAMES = Object.fromEntries([['سليد', 'slade'], ['ميشو', 'mesho'], ['فادي', 'fadi'], ['بوب', 'bob'], ['وكيل', 'wakeel'], ['ميزور', 'mezor'], ['اخو', 'akho'], ['احمد', 'ahmed']]);
const fold = (s) => s.replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');

/** Text without emoji and Discord marks. */
export const cleanText = (s) => String(s ?? '').replace(/[\p{Extended_Pictographic}\u200d\u200e\u200b\ufe0f]/gu, ' ').replace(/[*_~|>#«»"\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
/** How the voice should read it: numbers and names as words. */
export function speakableText(s, lang) {
  if (lang === 'en') return s.replace(/%/g, ' percent').replace(/\bGG\b/g, 'G G');
  return s.replace(/(\d{1,3})\s*%/g, (_, n) => `${arabicNumber(Number(n))} في المية`).replace(/\d{1,3}/g, (n) => arabicNumber(Number(n))).replace(/[A-Za-z][A-Za-z0-9]*/g, (w) => AR_NAMES[w.toLowerCase()] ?? w);
}
/** The same sentence always gives the same key, whatever the punctuation, spelling of alef, or script of a crew name. */
export function keyOf(text, lang) {
  let s = cleanText(text).toLowerCase();
  if (lang === 'ar') s = fold(s.replace(/[a-z][a-z0-9]*/g, (w) => AR_NAMES[w] ?? w)); else s = s.replace(/[\u0600-\u06FF]+/g, (w) => EN_NAMES[fold(w)] ?? w);
  return s.replace(/[.,،؟?!:;'’()…-]/g, ' ').replace(/\s+/g, ' ').trim();
}
export const langOfLine = (s) => { const c = cleanText(s); const ar = (c.match(/[\u0600-\u06FF]/g) ?? []).length; return ar > (c.match(/[A-Za-z]/g) ?? []).length * 0.7 ? 'ar' : 'en'; };

// Answers with a song, a name or a time inside: a short general sentence instead.
const GENERAL = [
  [/^(?:شغلت |playing )/i, 'شغلتها.', 'Playing it.'], [/(?:في القايمة، رقم \d|is number \d+ in the queue)/i, 'حطيتها في القايمة.', 'It is in the queue.'],
  [/^(?:عديت |skipped\. now)/i, 'عديتها.', 'Skipped.'], [/^(?:رجعنا لـ|back to )/i, 'رجعنا للي قبلها.', 'Back to the last one.'],
  [/^(?:هفكرك |reminder #?\d)/i, 'هفكرك.', 'I will remind you.'], [/^(?:فيه أكتر من واحد قريب|سمعت .*تقصد|more than one person sounds|i heard .*do you mean)/i, 'تقصد مين؟', 'Whom do you mean?'],
  [/^(?:مش عارف مين|i do not know who|who is )/i, 'مش عارف مين ده.', 'I do not know who that is.'], [/^(?:مش لاقي الروم|أنهي روم|i cannot find the room|which room)/i, 'مش لاقي الروم دي.', 'I cannot find that room.'],
  [/^(?:التصويت .*نزل|poll .*posted)/i, 'التصويت نزل.', 'The poll is up.'],
];

/** Opus packets of a simple Ogg file (one stream). */
export function oggPackets(b) {
  const out = []; let part = []; let at = 0;
  while (at + 27 <= b.length && b.toString('latin1', at, at + 4) === 'OggS') {
    const n = b[at + 26]; let p = at + 27 + n;
    for (let i = 0; i < n; i++) { const l = b[at + 27 + i]; part.push(b.subarray(p, p + l)); p += l; if (l < 255) { out.push(Buffer.concat(part)); part = []; } }
    at = p;
  }
  if (out.length < 3 || out[0].toString('latin1', 0, 8) !== 'OpusHead') throw new Error('not an Ogg Opus file');
  return { preSkip: out[0].readUInt16LE(10), packets: out.slice(2) };
}
/** -> 48 kHz stereo s16le */
export function decodeOgg(b) {
  const { preSkip, packets } = oggPackets(b); const d = createDecoder();
  try { return Buffer.concat(packets.map((p) => d.decode(p))).subarray(preSkip * 4); } finally { d.close(); }
}

export function createPrerendered({ dir = LINES_DIR, keep = 12 } = {}) {
  let list = {}; try { list = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).lines ?? {}; } catch { /* no lines: always null */ }
  const recent = new Map();                                             // a few decoded lines, so "تمام" needs no work
  const fileOf = (text, lang) => { const k = `${lang}:${keyOf(text, lang)}`; return Object.hasOwn(list, k) ? list[k] : null; };
  function find(text) {
    const lang = langOfLine(text); const exact = fileOf(text, lang);
    if (exact) return { file: exact, partial: false };
    const g = GENERAL.find(([re]) => re.test(cleanText(text)));
    const f = g && fileOf(lang === 'ar' ? g[1] : g[2], lang);
    return f ? { file: f, partial: true } : null;
  }
  return {
    size: Object.keys(list).length, find,
    async make(text) {
      const f = find(text); if (!f || !/^(?:ar|en)\/[\w-]+\.ogg$/.test(f.file)) return null;
      let pcm = recent.get(f.file);
      if (pcm) recent.delete(f.file); else { try { pcm = decodeOgg(await fs.promises.readFile(path.join(dir, f.file))); } catch { return null; } }
      recent.set(f.file, pcm); if (recent.size > keep) recent.delete(recent.keys().next().value);
      return { pcm, via: 'prerendered', partial: f.partial };
    },
  };
}
