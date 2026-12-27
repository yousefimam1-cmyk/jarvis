// Text helpers for the command matcher: folding, numbers, durations, and names compared by sound (Arabic, Franco, English).
export const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
  .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/چ/g, 'ج').replace(/ڤ/g, 'ف').replace(/ک/g, 'ك').replace(/ی/g, 'ي').replace(/[’‘`]/g, "'");

const WAKE = /^(?:(?:يا|هاي|هي|ya|yo|hey|hi|ok|okay|اوكي)\s+)*(?:ال)?(?:جارفيس|جارفس|جرفيس|جارفيز|جارڤيس|جارفي|شارفيس|غارفيس|jarvis|jarvi|jervis|jarves|jarfis|garvis|charvis)(?=\s|$|[^\p{L}\d])/u;
// Speech to text writes "Jarvis" in many ways. These extra forms count only for speech that is already addressed to him, and only as the first word.
const HEARD = /^(?:(?:يا|هاي|هي|ya|yo|hey|hi|ok|okay|اوكي)\s+)*(?:ال)?(?:جار ?في[سز]|جرفيز|جارفز|جار فس|jar ?vis|jar ?vice|جافيس|جارفييس|جرفس|جارفيش|جارفيت|جارفيسي|جارديس|جاربيس|جارفين|جيرفيس|جرافيس|زارفيس|دجارفيس|كارفيس|javis|jarvys|jarviss|jarbis|jarvas|jarvus|jarvice|javes|jarvey|travis(?=\s+(?:play|stop|skip|move|pause))|service|nervous|harvest|jealous|service's|charles)(?=\s|$)/u;
const clean = (s) => fold(s).replace(/<@!?\d+>/g, (m) => m).replace(/[^\p{L}\p{N}<>@#!:'%\s]/gu, ' ').replace(/\s+/g, ' ').trim();
/** {woke, text}: text without "يا جارفيس" / "hey Jarvis" at the start (or end). */
export function stripWake(raw, { heard = false } = {}) {
  const s = clean(raw);
  const m = WAKE.exec(s) ?? (heard ? HEARD.exec(s) : null);
  if (m) return { woke: true, text: s.slice(m[0].length).trim() };
  const end = /\s(?:يا\s+)?(?:جارفيس|جارفس|jarvis)$/.exec(s);
  return end ? { woke: true, text: s.slice(0, end.index).trim() } : { woke: false, text: s };
}

const NUM = { واحد: 1, واحده: 1, اول: 1, الاولي: 1, اولي: 1, الاولانيه: 1, one: 1, wa7ed: 1, اتنين: 2, اثنين: 2, تنين: 2, التانيه: 2, تانيه: 2, التاني: 2, two: 2, etnen: 2, etneen: 2, تلاته: 3, تلات: 3, ثلاثه: 3, التالته: 3, تالته: 3, three: 3, talata: 3, اربعه: 4, اربع: 4, الرابعه: 4, four: 4, arba3a: 4, خمسه: 5, خمس: 5, الخامسه: 5, five: 5, khamsa: 5, سته: 6, ست: 6, six: 6, سبعه: 7, سبع: 7, seven: 7, تمانيه: 8, تمن: 8, تماني: 8, eight: 8, تسعه: 9, تسع: 9, nine: 9, عشره: 10, عشر: 10, ten: 10, '3ashra': 10, حداشر: 11, eleven: 11, اتناشر: 12, twelve: 12, تلتاشر: 13, تلاتاشر: 13, اربعتاشر: 14, خمستاشر: 15, ستاشر: 16, سبعتاشر: 17, تمنتاشر: 18, تمانتاشر: 18, تسعتاشر: 19, thirteen: 13, fourteen: 14, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, ميت: 100, مايه: 100, ميتين: 200, تلتميه: 300, ربعميه: 400, خمسميه: 500, الف: 1000, thousand: 1000, صفر: 0, zero: 0, واحدة: 1, اتنيين: 2, تلت: 3, تلاتة: 3, اربعة: 4, تمنيه: 8, first: 1, second: 2, third: 3, الاول: 1, التالت: 3, تالت: 3, الرابع: 4, wa7da: 1, oula: 1, awlany: 1, tanya: 2, tany: 2, talta: 3, rab3a: 4, etnin: 2, tnen: 2, talat: 3, tlata: 3, arba3: 4, khams: 5, '5amsa': 5, '5ams': 5, setta: 6, sab3a: 7, saba3: 7, tamanya: 8, taman: 8, tes3a: 9, tesa3: 9, '3ashar': 10, '3asher': 10, '3eshreen': 20, '3shreen': 20, talateen: 30, arbe3een: 40, khamseen: 50, '5amseen': 50, setteen: 60, sab3een: 70, tamaneen: 80, tes3een: 90, meya: 100, miyya: 100, ون: 1, وان: 1, تو: 2, ثري: 3, فور: 4, فايف: 5, سكس: 6, سفن: 7, ايت: 8, ناين: 9, fifteen: 15, عشرين: 20, twenty: 20, تلاتين: 30, thirty: 30, اربعين: 40, forty: 40, خمسين: 50, fifty: 50, ستين: 60, sixty: 60, سبعين: 70, seventy: 70, تمانين: 80, eighty: 80, تسعين: 90, ninety: 90, ميه: 100, hundred: 100 };
export const num = (w) => (w == null ? null : /^\d{1,4}$/.test(w) ? Number(w) : Object.hasOwn(NUM, w) ? NUM[w] : null);
/** A number word that speech to text bent a little ("اتنينثين"). */
export function nearNumber(w) {
  if (!w || w.length < 4) return null;
  let best = null; let s = 0.62;
  for (const [k, v] of Object.entries(NUM)) if (k.length > 3 && v <= 20) { const x = k.length >= 4 && w.startsWith(k) ? 0.9 : similar(k, w); if (x > s) { s = x; best = v; } }
  return best;
}
/** First number in the words; "خمسه وعشرين" = 25. */
export function firstNumber(text) {
  const w = text.split(' ');
  for (let i = 0; i < w.length; i++) {
    const a = num(w[i].replace(/%$/, ''));
    if (a == null) continue;
    const b = w[i + 1]?.startsWith('و') ? num(w[i + 1].slice(1)) : a >= 20 && a < 100 && a % 10 === 0 ? num(w[i + 1]) : null;
    if (b != null && ((a < 10 && b >= 20) || (a >= 20 && b < 10))) return a + b;
    return a;
  }
  return null;
}

const UNIT = [[/^(?:ثانيه|ثواني|ثانيتين|seconds?|secs?)$/, 1 / 60], [/^(?:دقيقه|دقايق|دقيقتين|دقائق|minutes?|mins?|de2ay2|da2ay2|de2i2a|d2ay2|da2aye2|de2aye2|d2aye2|de2ee2a|daqayeq|دقيقا|دقايء|دقايج|مينت|مينيتس)$/, 1], [/^(?:ساعه|ساعات|ساعتين|hours?|hrs?|sa3a|sa3at|sa3ten|sa3et|اور|اورز)$/, 60], [/^(?:يوم|يومين|ايام|days?|youm)$/, 1440]];
const unitOf = (w) => UNIT.find(([re]) => re.test(w ?? ''))?.[1];
/** Finds a length of time. -> {minutes, start, end} (word positions) or null. */
export function duration(words) {
  for (let i = 0; i < words.length; i++) {
    const w = words[i]; const next = words[i + 1];
    let m = null; let end = i + 1;
    if (/^(?:نص|نصف|half|nos|noss|nuss)$/.test(w)) { let j = i + 1; if (/^(?:an?|)$/.test(words[j] ?? '-')) j++; if (unitOf(words[j]) === 60) { m = 30; end = j + 1; } } else if (/^(?:ربع|quarter|rob3|rub3)$/.test(w) && unitOf(next) === 60) { m = 15; end = i + 2; } else if (w === 'quarter' && next === 'of' && unitOf(words[i + 3]) === 60) { m = 15; end = i + 4; } else if (/^(?:تلت|telt)$/.test(w) && unitOf(next) === 60) { m = 20; end = i + 2; } else if (num(w) != null && (unitOf(next) || (next?.startsWith('و') && unitOf(words[i + 2])) || (num(next) != null && unitOf(words[i + 2])))) {
      const v = unitOf(next) ? num(w) : firstNumber(`${w} ${next}`);
      const u = unitOf(next) ? 1 : 2;
      m = v * unitOf(words[i + u]); end = i + u + 1;
    } else if (/^\d+(?:m|h|d|د|س)$/.test(w)) { m = parseInt(w, 10) * ({ h: 60, س: 60, d: 1440 }[w.at(-1)] ?? 1); } else if (/(?:دقيقتين|ساعتين|ثانيتين|يومين|sa3ten)$/.test(w)) { m = 2 * unitOf(w); } else if (/^(?:ساعه|دقيقه|يوم|sa3a)$/.test(w) && !/^(?:ال)/.test(w) && num(next) == null) { m = unitOf(w); } else if (/^an?$/.test(w) && unitOf(next)) { m = unitOf(next); end = i + 2; }
    if (m == null) continue;
    const tail = words.slice(end, end + 3).join(' ');
    if (/^(?:ونص|و نص|and a half|w nos)(?:\s|$)/.test(tail)) { m += (/ساع|hour|hr|sa3/.test(words.slice(i, end).join(' ')) ? 30 : 0.5); end += /^ونص/.test(tail) ? 1 : /^and/.test(tail) ? 3 : 2; } else if (/^(?:وربع|و ربع)(?:\s|$)/.test(tail) && m >= 60) { m += 15; end += /^وربع/.test(tail) ? 1 : 2; }
    return { minutes: m, start: i, end };
  }
  return null;
}
export const whenText = (minutes) => { const t = Math.max(1, Math.round(minutes)); const h = Math.floor(t / 60); const m = t % 60; return `${h ? `${h}h` : ''}${m || !h ? `${m}m` : ''}`; };

/* ---------- names by sound ---------- */
const AR = { ا: 'a', ب: 'b', ت: 't', ث: 's', ج: 'g', ح: 'h', خ: 'x', د: 'd', ذ: 'z', ر: 'r', ز: 'z', س: 's', ش: 'c', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'g', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'u', ي: 'i', ء: '', پ: 'b', گ: 'g' };
/** Rough sound of a name: mesho, misho and ميشو are the same; short vowels do not count. */
const heardSounds = new Map();
export function sound(name) {
  let v = heardSounds.get(name);
  if (v === undefined) { v = soundOf(name); if (heardSounds.size > 6000) heardSounds.clear(); heardSounds.set(name, v); }
  return v;
}
function soundOf(name) {
  let s = fold(name).replace(/^@/, '').replace(/[^\p{L}\d]/gu, '');
  if (/[\u0600-\u06FF]/.test(s)) s = [...s].map((c) => AR[c] ?? c).join('');
  else s = s.replace(/sh|ch/g, 'c').replace(/kh|5|7'/g, 'x').replace(/gh|3'/g, 'g').replace(/7/g, 'h').replace(/3/g, 'a').replace(/2/g, '').replace(/8/g, 'k').replace(/ph/g, 'f').replace(/th/g, 's').replace(/ee|ea|y|e/g, 'i').replace(/oo|ou|o|w/g, 'u').replace(/q|c(?=[aeiou]?[kr])/g, 'k').replace(/v/g, 'f').replace(/p/g, 'b').replace(/j/g, 'g');
  s = s.replace(/(.)\1+/g, '$1');
  const noA = s.replace(/a/g, '');
  return noA.length >= 3 ? noA : s;
}
export function distance(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { let p = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const q = d[j]; const soft = 'iu'.includes(a[i - 1]) && 'iu'.includes(b[j - 1]); d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : soft ? 0.5 : 1)); p = q; } }
  return d[b.length];
}
export const similar = (a, b) => { const x = sound(a); const y = sound(b); if (!x || !y) return 0; if (x === y) return 1; const m = Math.max(x.length, y.length); return Math.abs(x.length - y.length) > m / 2 ? 0 : 1 - distance(x, y) / m; };

const memo = (fn) => { const m = new Map(); return (x) => { let v = m.get(x); if (v === undefined) { v = fn(x); if (m.size > 3000) m.clear(); m.set(x, v); } return v; }; };
export { memo };
const foldName = memo(fold);
const ready = new WeakMap();
function prepared(targets) {
  let r = ready.get(targets); if (r && r.length === targets.length) return r;
  r = targets.map((t) => ({ id: t.id, f: t.names.map(foldName), s: t.names.map(sound) })); ready.set(targets, r); return r;
}
/**
 * Best target for a spoken name. targets: [{id, names:[...]}].
 * -> {id} | {ambiguous:[ids]} | null. Two people who sound alike are never guessed: Jarvis asks.
 */
export function bestName(spoken, targets, { min = 0.75, margin = 0.12 } = {}) {
  const want = fold(spoken).replace(/^@/, '').trim();
  if (!want) return null;
  const tag = /^(?:<[@#]!?)?(\d{15,21})>?$/.exec(want);
  if (tag) return targets.some((t) => t.id === tag[1]) ? { id: tag[1], score: 1 } : null;
  const ws = sound(want); const ranked = [];
  for (const t of prepared(targets)) {
    let score = 0;
    for (let i = 0; i < t.f.length && score < 1.2; i++) {
      if (t.f[i] === want) { score = 1.2; break; }
      const s = t.s[i]; const m = Math.max(s.length, ws.length); if (!s || !ws || 1 - Math.abs(s.length - ws.length) / m < min - margin) continue;       // cannot be close enough
      const v = s === ws ? 1 : 1 - distance(s, ws) / m; if (v > score) score = v;
    }
    if (score > 0) ranked.push({ id: t.id, score });
  }
  ranked.sort((a, b) => b.score - a.score);
  const [a, b] = ranked;
  if (!a || a.score < min) return null;
  if (b && b.id !== a.id && a.score - b.score < margin) return { ambiguous: ranked.filter((r) => a.score - r.score < margin).map((r) => r.id) };
  return a;
}
