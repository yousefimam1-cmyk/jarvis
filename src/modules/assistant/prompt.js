// Short glossaries: one for the LLM (only the words of this request), one for Whisper's `prompt` field (at most 224 tokens).
import { stripWake } from './text.js';
import { keyOf, data, list } from './lexicon-data.js';
import { terms, conceptsOf } from './lexicon.js';
import { artist } from './songs.js';

/**
 * For Groq/OpenAI Whisper: `f.set('prompt', WHISPER_PROMPT)`. Whisper copies the spelling and the mixed style of this text.
 * Whisper reads only the last 224 tokens; a test keeps this under it by a pessimistic count.
 */
export const WHISPER_PROMPT = 'جارفيس، شغل Playboi Carti. وقف المزيكا، سكيب، وطي الصوت. هات ميشو عندي، انقل ميزور روم 2. فادي، بوب، وكيل، سليد، أخو. سجل المكالمة، اعمل فريقين، فكرني بعد ربع ساعة. Jarvis, play Travis Scott. League, TFT, Valorant, Minecraft.';
/** Safe upper bound for the number of Whisper tokens (one per Arabic letter, half per other sign). Counted with Whisper's own tokenizer: 118. */
export const tokenBound = (s) => [...s].reduce((n, c) => n + (/[\u0600-\u06FF]/.test(c) ? 1 : /\s/.test(c) ? 0 : 0.5), 0);

/** The fixed part of the LLM prompt about how people talk here. */
export const LLM_GLOSSARY = [
  'The user may write Egyptian Arabic, Franco (Arabic in Latin letters: 3=ع 7=ح 2=ء 5=خ 8=غ), English or a mix, and speech recognition makes mistakes. Read it by sound.',
  'شغل=play, وقف=pause/stop, عدي/سكيب=skip, وطي/علي الصوت=volume down/up, هات X عندي=bring X here, ودي/انقل/ارمي X روم=move X, سجل المكالمة=record, فكرني=remind me, قسمنا=split teams, اكتم/ميوت=mute.',
  'Friends: Slade (سليد), Mesho (ميشو), Mezor (ميزور), Fadi (فادي) who is also Bob (بوب, sometimes heard as "بابا"), Wakeel (وكيل), A5O (أخو), Ahmed. Pass names and song titles as said; write artists and game terms in English.',
].join('\n');

/** "words here: اوجمنتس = augments; دريك = Drake" for the terms that really occur, or ''. */
export function glossaryFor(text, max = 8) {
  const w = keyOf(stripWake(text).text).split(' '); const out = new Map();
  for (let i = 0; i < w.length && out.size < max; i++) for (let n = Math.min(4, w.length - i); n; n--) {
    const s = w.slice(i, i + n).join(' '); if (!/[\u0600-\u06FF]/.test(s) || s.length < 3) continue;
    const bare = s.replace(/^(?:وال|بال|ال|لل)(?=\S{3})/, ''); const t = terms.get(s) ?? terms.get(bare) ?? (n > 1 || s.length > 3 ? artist(s) : null);
    if (t) { out.set(s, t); i += n - 1; break; }
  }
  return out.size ? `Words in this message: ${[...out].map(([a, b]) => `${a} = ${b}`).join('; ')}.` : '';
}

/* ---------- which language to answer in ---------- */
const FRANCO = new Set('ana enta enty ento e7na howa heya el il fe fel fi le lel ya w wel men mn 3ala eh leh fen fein feen meen emta ezay ezzay kam mesh msh mish mafish fi feh keda kda di da dah deh bas ba2a yalla tab tayeb momken hat hatly hatli geeb gebly wady wadi waddi eb3at ermy en2el shaghal shaghalna shaghaly shaghel waty watty hady kamel kammel wa2af skeet sakket oktom saggel sagel sheel fok emsa7 efta7 e2fel e3mel 3ayez 3awez khali khalli raga3 fakarny fakkarni fakarni nel3ab hanel3ab mazika oghneya aghneya aghany sot soot elly ely elli ba3daha shwaya shwayya delwa2ty bokra bokra naharda leila sawa kolo kollo kol nas shabab ragel gama3a wallahi wallah 7aga so2al kelma kalemny etrod habibi inshallah'.split(' '));
const NEUTRAL = /^(?:\d+|[\d:.]+|jarvis|ok|gg|afk|tft|lol|mp3|\d*(?:h|m|s|am|pm|st|nd|rd|th|d|v\d)|[a-z]+\d+)$/;
/** 'ar' | 'en' | null (cannot tell). The words of the order decide, not names, artists or game terms. */
export function speakerLang(text) {
  const w = stripWake(text, { heard: true }).text.split(' ').filter(Boolean); let ar = 0; let en = 0; let first = null;
  for (const x of w) {
    if (NEUTRAL.test(x)) continue;
    const k = keyOf(x);
    if (/[\u0600-\u06FF]/.test(x)) { if (terms.has(k) || artist(k) || crew.has(k.replace(/^ل/, ''))) continue; ar++; first ??= 'ar'; } else if (/[a-z]/.test(x)) {
      if (FRANCO.has(k) || (/[a-z][23578][a-z]|^[23578][a-z]|[a-z][235678]$/.test(x) && !/^\d+[a-z]{1,3}$/.test(x))) { ar++; first ??= 'ar'; } else if (crew.has(k)) continue; else { en++; first ??= 'en'; }
    }
  }
  if (!ar && !en) return /[\u0600-\u06FF]/.test(text) ? 'ar' : null;
  if (first === 'ar') return 'ar';                                  // "شغل never gonna give you up"
  return ar >= en ? 'ar' : 'en';                                    // "skip الأغنية دي" is an Egyptian speaking
}
const crew = new Set(Object.entries(data.crew).filter(([k]) => k[0] !== '_').flatMap(([k, v]) => [k, ...list(v.names)]).map(keyOf));
export { conceptsOf };
