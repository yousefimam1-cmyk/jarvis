// Arabic / Franco aware text matching, shared by music, soundboard and alerts.
const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
export const hasArabic = (s) => /[\u0600-\u06FF]/.test(s);

/** Lower case, no accents or tashkeel, one form for ا/أ/إ/آ, ي/ى, ه/ة. */
export function norm(s) {
  return String(s ?? '').replace(/[\u0622\u0623\u0625\u0671]/g, 'ا').replace(/[ىئ]/g, 'ي').replace(/ؤ/g, 'و').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(DIACRITICS, '')
    .replace(/ة/g, 'ه').replace(/ء/g, '').replace(/گ/g, 'ك').replace(/چ/g, 'ج').replace(/ڤ/g, 'ف').replace(/پ/g, 'ب')
    .replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d)).toLowerCase().replace(/(?<=[a-z])0|0(?=[a-z])/g, 'o').replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
const STOP = new Set(['the', 'a', 'an', 'el', 'al', 'il', 'by', 'ft', 'feat', 'featuring', 'song', 'اغنيه', 'بتاعه', 'بتاع', 'بتاعت', 'غنوه', 'ل', 'من', 'في']);
export const tokens = (s) => { const all = norm(s).split(' ').filter(Boolean); const t = all.filter((x) => !STOP.has(x)); return t.length ? t : all; };

const AR = { ب: 'b', ت: 't', ط: 't', ث: 's', س: 's', ص: 's', ج: 'g', غ: 'g', ح: 'h', ه: 'h', خ: 'x', د: 'd', ض: 'd', ذ: 'z', ز: 'z', ظ: 'z', ر: 'r', ش: '$', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n' };
/** Consonant skeleton that is the same for "عمرو دياب", "Amr Diab" and "3amr Diab". */
export function skeleton(word) {
  let w = norm(word);
  if (/^\d+$/.test(w)) return w;
  if (hasArabic(w)) {
    w = w.replace(/^(?:و?ال)(?=..)/, '').replace(/ه$/, '');
    w = [...w].map((c) => AR[c] ?? (/[0-9]/.test(c) ? c : '')).join('');
  } else {
    w = w.replace(/^(?:el|al|il)(?=...)/, '')
      .replace(/3/g, '').replace(/2/g, 'k').replace(/5/g, 'x').replace(/6/g, 't').replace(/7/g, 'h').replace(/8/g, 'g').replace(/9/g, 's').replace(/4/g, '$$')
      .replace(/kh/g, 'x').replace(/sh|ch/g, '$$').replace(/c/g, 'k').replace(/gh/g, 'g').replace(/th/g, 's').replace(/dh/g, 'z').replace(/ph/g, 'f')
      .replace(/([aeiou])h$/, '$1').replace(/j/g, 'g').replace(/q/g, 'k').replace(/v/g, 'f').replace(/p/g, 'b').replace(/[aeiouwy]/g, '');
  }
  return w.replace(/(.)\1+/g, '$1');
}

export function distance(a, b, max = 3) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}
/** 0..1: how much two words are the same word, across Arabic, Latin and Franco spelling. */
export function wordSim(a, b) {
  if (a === b) return 1;
  const strip = (x) => (hasArabic(x) ? x.replace(/^(?:و?ال)(?=..)/, '') : x);
  const x = strip(a), y = strip(b);
  if (x === y) return 0.98;
  const n = Math.max(x.length, y.length);
  const same = hasArabic(x) === hasArabic(y);
  let best = 0;
  if (same) {
    const d = distance(x, y, 2);
    if (n >= 4 && d === 1) best = 0.88; else if (n >= 7 && d === 2) best = 0.8;
    if (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x))) best = Math.max(best, 0.7);
  }
  if (!same || !hasArabic(x)) {
    const p = skeleton(x), q = skeleton(y);
    if (p && p === q) best = Math.max(best, p.length >= 3 ? 0.92 : p.length === 2 ? 0.85 : same ? 0 : 0.6);
    else if (!same && !p && !q) best = Math.max(best, 0.62);          // only vowels: يا / ya
    else if (!same && Math.min(p.length, q.length) >= 3 && distance(p, q, 1) === 1) best = Math.max(best, 0.72);
  }
  return best;
}
/** Share of the words of `query` that appear in `text` (0..1). */
export function coverage(query, text) {
  const q = Array.isArray(query) ? query : tokens(query), t = Array.isArray(text) ? text : tokens(text);
  if (!q.length || !t.length) return 0;
  const glued = [...t, ...t.slice(1).map((w, i) => t[i] + w)];   // "nourelain" = "nour" + "elain"
  let sum = 0;
  for (const w of q) { const one = Math.max(...glued.map((g) => wordSim(w, g))); sum += one >= 0.6 ? one : 0; }
  return sum / q.length;
}

const JUNK = /\s*[([{][^)\]}]*(?:official|video|audio|lyrics?|clip|visuali[sz]er|\bhd\b|\bhq\b|4k|kbps|كليب|كلمات|حصري|رسمي|جودة|www\.|\.com)[^)\]}]*[)\]}]/gi;
export const cleanTitle = (s) => String(s ?? '').replace(/_/g, ' ').replace(JUNK, '').replace(/\b(?:https?:\/\/|www\.)\S+/gi, '').replace(/\s*[-–|]\s*(?:official (?:music )?video|official audio|lyrics?)\s*$/i, '').replace(/\s+/g, ' ').trim();
/** Old Arabic MP3 tags are Windows-1256 read as Latin-1 ("ÚãÑæ ÏíÇÈ"). */
export function fixMojibake(s) {
  const t = String(s ?? '');
  if (!/[\u00C0-\u00FF]{2}/.test(t) || /[^\u0000-\u00FF]/.test(t)) return t;
  const out = new TextDecoder('windows-1256').decode(Buffer.from(t, 'latin1'));
  const letters = [...out].filter((c) => /\p{L}/u.test(c));
  return letters.filter((c) => hasArabic(c)).length / (letters.length || 1) > 0.7 ? out : t;
}
/** Title and artist from a file name such as "03 - Amr Diab - Tamally Maak.mp3". */
export function fromFilename(name) {
  const base = cleanTitle(name.replace(/\.[a-z0-9]{2,5}$/i, '')).replace(/^\d{1,3}\s*[-._)]\s*/, '');
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: null, title: base || name };
}
export const fmtTime = (s) => { const x = Math.max(0, Math.floor(s || 0)), h = Math.floor(x / 3600), m = Math.floor(x / 60) % 60, c = String(x % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${c}` : `${m}:${c}`; };
/** "1:30", "90", "1:02:03", Arabic digits too. null when it is not a time. */
export function parseTime(v) {
  if (typeof v === 'number') return v >= 0 ? v : null;
  const s = String(v ?? '').trim().replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d));
  if (!/^\d+(?::[0-5]?\d){0,2}(?:\.\d+)?$/.test(s)) return null;
  return s.split(':').reduce((a, b) => a * 60 + Number(b), 0);
}
