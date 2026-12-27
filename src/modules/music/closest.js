// The closest song of the own library when no title matches for sure: typos, words that speech to text heard wrongly,
// other alphabets, a wrong artist, a part of the title, or only the artist.
import { hasArabic, norm, skeleton, tokens } from './lib/text.js';
import { expand } from './lib/aliases.js';

/** From here on it is the song itself, only written differently: nothing to announce. */
export const CLEAR = 0.85;
export const NEAR = 0.62;

/** "FE!N" -> "fein", "$NOT" -> "snot", no "(feat. ...)". */
export function plain(s) {
  const x = String(s ?? '').replace(/(?<=\p{L})!(?=\p{L})/gu, 'i').replace(/\$(?=\p{L})/gu, 's');
  return norm(x.replace(/[([](?:feat|ft|with)\b.*$/i, '')) || norm(x);
}
/** Titles that nobody can write from hearing them: the whole request -> title and singer. */
const HEARD = new Map(['fien', 'fein', 'feen', 'fe n', 'fien fien', 'fein fein', 'فيين'].map((x) => [x, 'FE!N Travis Scott']));
export const heard = (q) => HEARD.get(norm(q)) ?? q;
/** Edit distance where two swapped letters count once. */
export function edits(a, b) {
  let two = []; let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], two[j - 2] + 1);
    }
    two = prev; prev = row;
  }
  return prev[b.length];
}
const sounds = new Map();
function soundOf(w) {
  let s = sounds.get(w);
  if (s === undefined) {
    s = skeleton(hasArabic(w) ? w : w.replace(/c(?=[eiy])/g, 's').replace(/ck/g, 'k').replace(/x/g, 'ks')).replace(/z/g, 's');
    if (sounds.size > 5000) sounds.clear();
    sounds.set(w, s);
  }
  return s;
}
const share = (a, b) => 1 - edits(a, b) / Math.max(a.length, b.length, 1);
/** 0..1: how much two groups of words look and sound the same. Spaces do not count. */
export function alike(a, b) {
  const x = a.join(''), y = b.join('');
  if (!x || !y) return 0;
  if (x === y) return 1;
  const p = a.map(soundOf).join(''), q = b.map(soundOf).join(''), short = Math.min(p.length, q.length);
  if (hasArabic(x) !== hasArabic(y)) return short ? share(p, q) * (short >= 3 ? 0.95 : 0.7) : 0;
  const w = short >= 3 ? 0.5 : short ? 0.4 : 0;
  return share(x, y) * (1 - w) + share(p, q) * w;
}
const size = (w) => w.join('').length;
function* windows(q, n) {
  for (let k = Math.max(1, n - 1); k <= Math.min(q.length, n + 1); k++) for (let i = 0; i + k <= q.length; i++) yield q.slice(i, i + k);
}
const split = (s) => plain(s).split(' ').filter(Boolean);
const parts = new WeakMap();
function read(r) {
  let x = parts.get(r);
  if (!x) {
    const names = String(r.artist ?? '').split(/\s*(?:,|&|\bft\b\.?|\bfeat\b\.?)\s*/i).map(split).filter((n) => n.length);
    const cuts = (t) => [t, ...t.split(/\s[-/]\s/), t.replace(/\s*[([].*$/, '')];      // "Sunflower - Spider-Man: ..." is "Sunflower"
    x = { titles: [...new Set([...cuts(String(r.title)), ...String(r.aliases ?? '').split(/[,;|]/)].map(plain))].map((t) => t.split(' ').filter(Boolean)).filter((n) => n.length), names };
    parts.set(r, x);
  }
  return x;
}
/** How well one song fits: { score, artist }. artist: its singer was named. */
function fit(q, r) {
  const { titles, names } = read(r); let score = 0;
  const artist = names.some((n) => size(n) >= 3 && [...windows(q, n.length)].some((w) => alike(w, n) >= 0.82));
  for (const t of titles) {
    score = Math.max(score, alike(q, t));
    for (const n of names) score = Math.max(score, alike(q, [...t, ...n]), alike(q, [...n, ...t]));
    if (size(t) >= 4) for (const w of windows(q, t.length)) { const s = alike(w, t); if (s >= 0.75) score = Math.max(score, s * (0.6 + 0.4 * size(w) / size(q))); }
    // word by word: a part of the title, in any order, with or without the singer
    const glued = [...t, ...t.slice(1).map((w, i) => t[i] + w)]; let got = 0; let title = 0;
    for (const w of q) {
      const a = Math.max(...glued.map((g) => alike([w], [g]))), b = Math.max(0, ...names.flat().map((g) => alike([w], [g])));
      if (Math.max(a, b) >= 0.7) got += w.length * Math.max(a, b);
      if (a >= 0.7 && a >= b) title += w.length;
    }
    if (title >= 3) score = Math.max(score, (got / size(q)) * 0.8 + Math.min(1, title / size(t)) * 0.04);
  }
  return { score, artist };
}
/**
 * rows: Library.rows(). -> { row, score, how }: how 'title' (close enough), 'artist' (another song of that singer) or null (row is only the least far one).
 */
export function closest(rows, query, random = Math.random) {
  const forms = [query, expand(query)].flatMap((f) => [split(f), split(tokens(f).join(' '))]).filter((f) => f.length);
  let best = null; const same = [];
  for (const { r } of rows) {
    let score = 0; let artist = false;
    for (const q of forms) { const f = fit(q, r); score = Math.max(score, f.score); artist ||= f.artist; }
    if (!best || score > best.score || (score === best.score && r.plays > best.row.plays)) best = { row: r, score };
    if (artist) same.push(r);
  }
  if (!best) return { row: null, score: 0, how: null };
  if (best.score >= NEAR) return { ...best, how: 'title' };
  if (same.length) return { row: same[Math.floor(random() * same.length)], score: best.score, how: 'artist' };
  return { ...best, how: null };
}
