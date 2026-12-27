// Is this what somebody said the right answer? Works on speech to text: bent spelling, Arabic letters, number words.
import { fold, num, similar } from '../assistant/text.js';

export const plain = (s) => fold(s).replace(/['’]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
/** Last number in the words, also "one hundred and twenty", "fifty six", "سته وخمسين". Last, because "seven... no, eight" means eight. */
export function lastNumber(text) {
  let found = null; let sum = null; let prev = Infinity;
  const close = () => { if (sum !== null) found = sum; sum = null; prev = Infinity; };
  for (const w of plain(text).replace(/\bfor\b/g, 'four').split(' ')) {
    if (/^\d{1,7}$/.test(w)) { close(); found = Number(w); continue; }
    if (w === 'and' || w === 'و') continue;
    const joined = w.startsWith('و') && w.length > 2 && sum !== null; const n = num(w) ?? (joined ? num(w.slice(1)) : null);
    if (n === null) { close(); continue; }
    if (n === 100 || n === 1000) { sum = (sum ?? 1) * n; prev = n; continue; }
    if (sum !== null && ((joined && sum < 100 && n >= 20) || (sum % 100 === 0 && sum > 0) || (prev >= 20 && prev < 100 && n < 10))) { sum += n; prev = n; continue; }
    close(); sum = n; prev = n;
  }
  close(); return found;
}
const has = (words, form) => { const f = form.split(' '); for (let i = 0; i + f.length <= words.length; i++) if (f.every((x, k) => x === words[i + k])) return true; return false; };
/** answers: ['Jupiter', 'المشتري', ...] */
export function right(said, answers) {
  const forms = answers.map(plain); const s = plain(said); if (!s) return false;
  const words = s.split(' '); if (words.length > 14) return false;                       // reading out a list is not an answer
  const number = forms.map((f) => (/^\d+$/.test(f) ? Number(f) : num(f))).find((n) => Number.isInteger(n));
  if (number !== undefined) return lastNumber(s) === number || (words.length <= 5 && forms.some((f) => f.includes(' ') && s === f));
  if (forms.some((f) => has(words, f))) return true;
  // one long word, a little bent or cut in two: "jupitar", "ju piter"
  const glued = [...words, ...words.slice(1).map((w, i) => words[i] + w)];
  return forms.some((f) => { const g = f.replace(/ /g, ''); return g.length >= 5 && glued.some((w) => w.length >= 4 && w[0] === g[0] && Math.abs(w.length - g.length) <= 2 && similar(w, g) >= 0.8); });
}
/** "the first one", "A", "b", "phone" -> 0 | 1 | null */
export function choice(said, a, b) {
  const w = plain(said).split(' ');
  const hit = (list) => w.some((x) => list.includes(x));
  const x = hit(['first', '1', 'الاول', 'الاولي', 'اول']) || (w.length <= 2 && hit(['a', 'one', 'واحد'])); const y = hit(['second', '2', 'التاني', 'التانيه', 'تاني']) || (w.length <= 2 && hit(['b', 'two', 'اتنين']));
  if (x !== y) return x ? 0 : 1;
  const p = hit(a.split('|')); const q = hit(b.split('|'));
  return p === q ? null : p ? 0 : 1;
}
/** A word for the chain: starts with the letter, is new, has 3 letters or more. */
export function chainWord(said, letter, used) {
  const w = plain(said).split(' '); if (w.length > 5) return null;
  return w.filter((x) => /^[a-z]{3,}$/.test(x) && x[0] === letter && !used.has(x)).at(-1) ?? null;
}
