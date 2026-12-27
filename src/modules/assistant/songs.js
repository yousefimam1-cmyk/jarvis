// Song requests: takes the title out of the sentence and writes known artists in Latin letters.
import { fold, sound, distance } from './text.js';
import { data, list, keyOf } from './lexicon-data.js';

const byPhrase = new Map(); let longest = 1; const sounds = [];
for (const src of [data.artists, data.mine.artists]) for (const [name, forms] of Object.entries(src ?? {})) {
  if (name.startsWith('_')) continue;
  for (const f of [name, ...list(forms)]) {
    const k = keyOf(f); if (!k) continue;
    byPhrase.set(k, name); longest = Math.max(longest, k.split(' ').length);
    const s = sound(k.replace(/ /g, '')); if (s.length >= 5) sounds.push([s, name]);
  }
}
/** Artist for exactly these words ("لترافيس سكوت" too), or null. */
export function artist(words, { near = false } = {}) {
  const k = keyOf(words);
  const hit = byPhrase.get(k) ?? (/^ل\S{2}/.test(k) ? byPhrase.get(k.slice(1)) ?? (/^لل/.test(k) ? byPhrase.get(`ا${k.slice(1)}`) : null) : null);
  if (hit || !near) return hit ?? null;
  const s = sound(k.replace(/ /g, '')); if (s.length < 5) return null;
  let best = null; let top = 0.84;
  for (const [x, name] of sounds) { const m = Math.max(x.length, s.length); if (Math.abs(x.length - s.length) > m * 0.2) continue; const v = 1 - distance(x, s) / m; if (v > top) { top = v; best = name; } }
  return best;
}
const LEAD = /^(?:(?:ب|من بتوع|من|لل?)(?=(?:ال)?(?:اغنيه|اغاني|تراك))|(?:ال)?(?:اغنيه|اغاني|تراك|موسيقي|مزيكا|حاجه|حاجات|اي حاجه|البوم|سونج|song|songs|track|music|something|anything|some|a song|the song|album|aghneya|oghneya|2oghneya|aghany|7aga|ay 7aga|that one|this one|one|الاغنيا)(?:\s+(?:دي|حلوه|كويسه|جديده))?\s+(?:(?:من بتوع|من|ل|بتاعه|بتاع|بتوع|by|from|of|le|li|beta3|beta3et|called|named|اسمها)\s+)?|(?:me|us|لي|لنا|ليا|لينا|some|the song|by|بتاعه|بتاع|le)\s+)/;
const TAIL = /\s+(?:please|pls|plz|لو سمحت|من فضلك|بقي|كده|يا معلم|يا باشا|for me|for us|on youtube|from youtube|على يوتيوب|علي يوتيوب|من يوتيوب|من علي يوتيوب|(?:in|to|on) the queue|في القايمه|في الكيو|للقايمه|right now|now|دلوقتي|after this(?: one)?|next|بعد دي|بعدها|بعد كده|ba3d di|again|تاني|ba2a|bro|man|بسرعه)$/;
export const NEXT = /\s(?:after this(?: one)?|next|بعد دي|بعدها|ba3d di)$/;
/** "اغنيه تملي معاك لعمرو دياب" -> "تملي معاك Amr Diab" */
export function cleanQuery(text, { spoken = false } = {}) {
  let s = ` ${text}`.trim();
  if (artist(s)) return artist(s);
  for (let i = 0; i < 4; i++) { const b = s; s = s.replace(LEAD, '').trim() || s; s = s.replace(TAIL, '').trim() || s; if (s === b) break; }
  const w = s.split(' '); const out = [];
  for (let i = 0; i < w.length;) {
    let done = false;
    for (let n = Math.min(longest, w.length - i); n >= 1 && !done; n--) {
      const part = w.slice(i, i + n).join(' '); const whole = n === w.length;
      // one short word inside a longer title ("future love", "نانسي") is left alone unless it is the whole request or stands at the end after "ل"
      const a = artist(part, { near: spoken && (whole || (n >= 2 && i + n === w.length)) });
      if (a && (whole || n >= 2 || /^ل/.test(part))) { out.push(a); i += n; done = true; } else if (a && n === 1 && i + n === w.length && /^(?:by|بتاع|بتاعه)$/.test(w[i - 1] ?? '')) { out.push(a); i += n; done = true; }
    }
    if (!done) out.push(w[i++]);
  }
  return out.join(' ');
}
/** true if the words name a known artist or say "song". */
export const isSong = (text) => { const c = cleanQuery(text); return c !== text && (/[A-Z]/.test(c) || /(?:^|\s)(?:ال)?(?:اغنيه|تراك|اغاني|song|songs|track|aghneya|oghneya)(?:\s|$)/.test(text)); };
// "play with me", "شغل كتير" (a lot of work): not a request for music
const NOT = /^(?:was|were|is|are|كان|كانت|هو|هي|كله|(?:the |your |ur )?(?:cards?|role|part|cool|dirty|car|ac|lights?|tv|heater|fan|engine|pc|ball)(?:\s|$)|your|ur|ال(?:تكييف|عربيه|نور|غساله|تلفزيون|تليفزيون|مروحه|سخان|مكنه|كمبيوتر|جهاز|لابتوب|بوتجاز|موبايل|سماعه|كاميرا|دماغ|مخ)(?:\s|$)|(?:el |il |al )?(?:takyeef|takyif|3arabeya|3arabia|nour|noor|telefezyon|marwa7a|ghasala|mobile|laptop)|with|against|along|outside|football|later|tomorrow|tonight|safe|nice|smart|fair|dead|dumb|games?|a game|the game|together|and|or|for|at|around|it safe|معايا|معاه|معاك|معانا|معاهم|ضد|بكره|كتير|كتيره|جامد|متعب|البيت|الحكومه|عليا|عليه|علي نفسك|دماغك|مخك|في|عندنا|عندي|كويس|جديد|الشغل|النهارده|ما|maya|mokhak|dma8ak|m3aya|ma3aya|keteer|kteer|bokra|فيها|فيه)(?:\s|$)/;
export const isRequest = (q, game) => q.length > 1 && !NOT.test(fold(q)) && !game(q);
