// Radio Browser (radio-browser.info): community directory of stations. Its data is public domain and free for any app.
// Every address in it was typed in by a stranger, so streams and playlists are only opened with openUrl() (public addresses only).
import { api, readAll } from './lib/net.js';
import { coverage, hasArabic, norm, tokens } from './lib/text.js';
import { BLOCKED_STATIONS } from './stations.js';
import { alike } from './closest.js';

export const bare = (q) => norm(q).replace(/^(?:راديو|اذاعه|محطه|radio|station)\s+/, '').replace(/\s+(?:radio|fm|اف ام)$/, '');
export const AUDIO_TYPE = /^(audio\/|application\/(ogg|octet-stream|x-flac)|binary\/octet-stream|video\/(mp4|ogg|webm))/i;
const PLAYLIST = /mpegurl|scpls|x-pls/i;

// ---------- servers: ask for the list, take one at random, go to the next when it fails ----------
const ALL = 'all.api.radio-browser.info';
let known = { at: 0, hosts: [] };
async function servers(o) {
  if (Date.now() - known.at < 3600_000) return known.hosts;
  const list = await api(`https://${ALL}/json/servers`, { ...o, timeoutMs: 1200 }).catch(() => null);
  const hosts = [...new Set((Array.isArray(list) ? list : []).map((x) => String(x?.name)).filter((x) => /^[a-z0-9-]+\.api\.radio-browser\.info$/.test(x)))].sort(() => Math.random() - 0.5);
  if (!hosts.length) return [ALL];
  known = { at: Date.now(), hosts };
  return hosts;
}
export async function directory(path, o) {
  let last;
  for (const h of (await servers(o)).slice(0, 2)) {
    try { return await api(`https://${h}/json/${path}`, { ...o, timeoutMs: 2000 }); } catch (e) { last = e; known.at = 0; }
  }
  throw last;
}

// ---------- "radio egypt", "jazz radio", "arabic radio" ----------
const PLACES = new Map();
for (const lang of ['en', 'ar']) {
  const names = new Intl.DisplayNames([lang], { type: 'region', fallback: 'none' });
  const abc = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  for (const a of abc) for (const b of abc) { const n = norm(names.of(a + b)); if (n.length > 2 && !PLACES.has(n) && !['EU', 'EZ', 'UN', 'XA', 'XB', 'ZZ'].includes(a + b)) PLACES.set(n, a + b); }
}
for (const [code, list] of Object.entries({
  EG: 'egyptian|masr|masry|مصريه|مصري', SA: 'saudi|ksa|السعوديه|سعوديه|سعودي', AE: 'uae|emirates|emirati|الامارات|اماراتيه', KW: 'kuwaiti|كويتيه', LB: 'lebanese|لبنانيه', JO: 'jordanian|اردنيه', PS: 'palestine|palestinian|فلسطين|فلسطينيه',
  MA: 'moroccan|مغربيه', SY: 'syrian|سوريه|سوريا', IQ: 'iraqi|عراقيه', SD: 'sudanese|سودانيه', TR: 'turkey|turkish|تركيه|تركيا', US: 'usa|america|american|امريكا|امريكيه', GB: 'uk|england|britain|british|بريطانيا|انجلترا', FR: 'french|فرنسيه', DE: 'german|المانيه',
})) for (const n of list.split('|')) PLACES.set(norm(n), code);
const GENRES = new Map();
for (const [tag, list] of Object.entries({
  jazz: 'jazz|جاز', rock: 'rock|روك', pop: 'pop|بوب', classical: 'classical|classical music|كلاسيك|كلاسيكيه|موسيقي كلاسيكيه', news: 'news|اخبار|الاخبار', 'hip hop': 'hip hop|hiphop', rap: 'rap|راب',
  electronic: 'electronic|edm', house: 'house', techno: 'techno', metal: 'metal|ميتال', blues: 'blues', reggae: 'reggae|ريجي', oldies: 'oldies', dance: 'dance', sports: 'sports|sport|رياضه|الرياضه', chillout: 'chill|chillout', ambient: 'ambient', anime: 'anime|انمي', kpop: 'kpop|k pop', country: 'country music', soul: 'soul', funk: 'funk',
})) for (const n of list.split('|')) GENRES.set(norm(n), tag);

const LANGS = new Map();
for (const [lang, list] of Object.entries({
  arabic: 'arabic|arab|عربي|عربيه|العربي', english: 'english|انجليزي|انجليزيه', spanish: 'spanish|اسباني', hindi: 'hindi|هندي', urdu: 'urdu|اردو', persian: 'persian|farsi|فارسي',
  italian: 'italian|ايطالي', russian: 'russian|روسي', japanese: 'japanese|ياباني', korean: 'korean|كوري', chinese: 'chinese|صيني', portuguese: 'portuguese|برتغالي',
})) for (const n of list.split('|')) LANGS.set(norm(n), lang);
/** What the radio words mean: { code, tag, rest }. rest is the name when it is not only a place or a kind of music. */
export function wish(q) {
  const w = bare(q).split(' ').filter(Boolean);
  let code = null, rest = w;
  for (let n = Math.min(5, w.length); n > 0 && !code; n--) {
    for (const [part, left] of [[w.slice(0, n), w.slice(n)], [w.slice(-n), w.slice(0, -n)]]) {
      const hit = PLACES.get(part.join(' '));
      if (hit) { code = hit; rest = left; break; }
    }
  }
  rest = rest.filter((x, i, a) => !((i === 0 || i === a.length - 1) && /^(from|in|of|the|من|في|بتاعه)$/.test(x))).join(' ');
  return { code, tag: GENRES.get(rest) ?? null, rest };
}
/** Words such as "egyptian radio" ask for a kind of station. "On the radio" is a song. */
export const kindOfRadio = (q) => { if (!/^(radio|station)\s|\s(radio|station|راديو)$|^(راديو|اذاعه|محطه)\s/.test(norm(q))) return false; const x = wish(q); return Boolean(x.tag || LANGS.has(x.rest) || (x.code && !x.rest)); };

// ---------- opening a stream ----------
/** Opens a live stream. A playlist (m3u, pls) is read with a size limit and its first working address is opened with the same checks. */
export async function openLive(url, open, o = {}, depth = 1) {
  const r = await open(url, o), type = String(r.headers?.['content-type'] ?? '');
  const list = PLAYLIST.test(type) || (!AUDIO_TYPE.test(type) && /\.(m3u|pls)$/i.test(new URL(r.url ?? url).pathname));
  if (!list) return r;
  if (!depth) { r.res.destroy(); throw Object.assign(new Error('playlist inside a playlist'), { code: 'NOT_AUDIO' }); }
  const text = (await readAll(r.res, 65_536, 5000)).toString('utf8');
  if (/#EXT-X-/.test(text)) throw Object.assign(new Error('HLS from the directory is not played'), { code: 'HLS' });
  let last = Object.assign(new Error('empty playlist'), { code: 'NOT_AUDIO' });
  for (const [, link] of [...text.matchAll(/^\s*(?:File\d+\s*=\s*)?(https?:\/\/\S+)\s*$/gim)].slice(0, 3)) {
    try { return await openLive(link, open, o, depth - 1); } catch (e) { last = e; }
  }
  throw last;
}
async function answers(t, open) {
  const { res, headers } = await openLive(t.url, open, { timeoutMs: 2500 });
  res.on?.('error', () => {}); res.destroy();
  if (!AUDIO_TYPE.test(String(headers?.['content-type'] ?? 'audio/mpeg'))) throw new Error('not audio');
  return t;
}
/** The first of these tracks that answers now, or null. */
export async function firstAlive(list, open) {
  if (!open) return list[0] ?? null;
  const tries = await Promise.allSettled(list.map((t) => answers(t, open)));
  return tries.find((x) => x.status === 'fulfilled')?.value ?? null;
}

const FILLER = /^(fm|am|radio|radyo|station|live|online|hd|the|راديو|اذاعه|محطه|اف|ام|kbps|\d+k?)$/;
/** Quran stations were removed on request (27 Dec 2026). Surahs by name are in more.js. */
export const QURAN = /qur.?an|\b(?:al)?[ck]oran\b|\bkuran\b|قر[آا]ن|تلاو[ةه]|ترتيل/i;
const HOME = ['EG', 'SA', 'AE'];
const toTrack = (s) => ({ source: 'radio', title: s.name.trim().slice(0, 100), artist: s.country || null, duration: 0, live: true, page: /^https?:/.test(s.homepage) ? s.homepage : null, url: s.url_resolved });
function usable(s) {
  if (typeof s?.name !== 'string' || !s.name.trim() || Number(s.hls) || /^القار[ئي] /.test(s.name.trim()) || QURAN.test([s.name, s.tags, s.url_resolved, s.homepage].join(' '))) return false;      // many carry only the reciter's name: the address (qurango, mp3quran) tells
  try { const u = new URL(s.url_resolved); return /^https?:$/.test(u.protocol) && !/\.m3u8$/i.test(u.pathname) && !BLOCKED_STATIONS.test(u.hostname); } catch { return false; }
}
/** Directory rows, best first. mode: 'exact' whole name, 'name' the usual, 'loose' half of the words, 'sound' misspelt or misheard names of well known stations, 'typing' for autocomplete. */
async function find(q, mode, o) {
  const { code = null, tag = null, rest } = mode === 'exact' ? { rest: bare(q) } : wish(q);
  const lang = mode === 'exact' ? null : LANGS.get(rest) ?? null;
  const name = lang ? '' : rest || (code ? '' : norm(q));
  if (!name && !code && !lang) return [];
  const ask = (p) => directory(`stations/search?${new URLSearchParams({ ...p, order: 'clickcount', reverse: 'true', hidebroken: 'true' })}`, o);
  const want = tokens(name).filter((w) => mode !== 'loose' || !FILLER.test(w)), typing = mode === 'typing';
  const names = mode === 'loose' ? want.filter((w) => w.length >= 3).slice(0, 3) : [name];
  const calls = mode === 'sound' ? [ask({ limit: '400' }), ...['EG', 'SA'].map((c) => ask({ countrycode: c, limit: '300' }))] : code ? [ask({ countrycode: code, limit: '300' })]
    : lang ? [ask({ language: lang, limit: '60' })]
      : [...(tag ? [ask({ tag, tagExact: 'true', limit: '60' })] : []), ...(tag && !typing ? [] : names.map((n) => ask({ name: n, limit: '40' }))),
        ...(!tag && hasArabic(name) ? ['EG', 'SA'].map((c) => ask({ countrycode: c, limit: '300' })) : [])];
  const got = await Promise.allSettled(calls);
  if (got.length && got.every((x) => x.status === 'rejected')) throw got[0].reason;
  const seen = new Set();
  return got.flatMap((x) => (Array.isArray(x.value) ? x.value : [])).filter((s) => usable(s) && !seen.has(s.stationuuid) && seen.add(s.stationuuid)).map((s) => {
    const own = norm(s.name).split(' ').filter((x) => !FILLER.test(x)), clicks = Number(s.clickcount) || 0;
    if (mode === 'sound') { const a = own.length ? alike(want, own) : 0; return { s, fit: a >= 0.74 ? Math.round(a * 20) / 20 : 0, clicks }; }
    if (!name) return { s, fit: 1, clicks };
    const there = coverage(want, s.name);
    if (typing) return { s, fit: norm(s.name).includes(name) ? 1 : there >= 0.6 ? 0.8 : tag && !code ? 0.6 : 0, clicks };
    if (tag) return { s, fit: coverage([tag.split(' ')[0]], s.name) >= 0.85 ? 1 : !code || String(s.tags ?? '').toLowerCase().includes(tag) ? 0.6 : 0, clicks };
    const extra = own.length ? coverage(own, want) : 0, exact = mode === 'exact';
    if (mode === 'loose') return { s, fit: there >= 0.5 ? Math.round((there + extra * 0.5) * 10) / 10 : 0, clicks };
    const ok = there >= 0.85 && extra >= (exact ? 0.98 : 0.6) && (!exact || clicks >= 20);
    return { s, fit: ok ? Math.round(extra * 10) / 10 : 0, clicks };
  }).filter((x) => x.fit > 0).sort((a, b) => b.fit - a.fit || HOME.includes(b.s.countrycode) - HOME.includes(a.s.countrycode) || b.clicks - a.clicks).map((x) => x.s);
}
/** Stations from the directory, best first. open: only stations that answer now. exact: only the whole name. loose: a part of the name is enough. sound: spelt or heard wrongly. */
export async function radioSearch(q, { open, exact = false, loose = false, sound = false, ...o } = {}) {
  const list = await find(q, exact ? 'exact' : loose ? 'loose' : sound ? 'sound' : 'name', o);
  if (!open) return list.map(toTrack);
  const tries = await Promise.allSettled(list.slice(0, 4).map((s) => answers(toTrack(s), open)));
  const i = tries.findIndex((x) => x.status === 'fulfilled');
  if (i < 0) return [];
  // the directory asks apps to report what was played
  if (/^[0-9a-f-]{36}$/.test(list[i].stationuuid)) void directory(`url/${list[i].stationuuid}`, o).catch(() => {});
  return [tries[i].value];
}

// ---------- autocomplete ----------
const typed = new Map(); const byId = new Map(); const KEEP_MS = 600_000;
/** What /radio offers while somebody types: [{ id, name, country }]. A slow answer is kept for the next letter. */
export function suggest(q, o = {}) {
  const key = norm(q), old = typed.get(key);
  if (old && Date.now() - old.at < KEEP_MS) return old.list;
  const list = find(q, 'typing', o).then((l) => l.slice(0, 20).map((s) => {
    if (byId.size > 2000) byId.clear();
    byId.set(s.stationuuid, s);
    return { id: s.stationuuid, name: s.name.trim(), country: s.countrycode || '' };
  }));
  if (typed.size > 300) typed.delete(typed.keys().next().value);
  typed.set(key, { at: Date.now(), list });
  list.catch(() => typed.delete(key));
  return list;
}
/** The station that was picked from the list. */
export async function stationById(id, { open, ...o } = {}) {
  const s = byId.get(id) ?? (await directory(`stations/byuuid/${encodeURIComponent(id)}`, o))?.[0];
  if (!usable(s)) return null;
  void directory(`url/${encodeURIComponent(id)}`, o).catch(() => {});
  return firstAlive([toTrack(s)], open);
}

// ---------- the closest one ----------
/** A kind of music (or, when a radio was asked for, a place or language) named anywhere in the words. */
export function kindIn(q, asked) {
  const w = bare(q).split(' ');
  for (let n = Math.min(3, w.length); n > 0; n--) for (let i = 0; i + n <= w.length; i++) {
    const x = w.slice(i, i + n).join(' ');
    if (GENRES.has(x) || (asked && (PLACES.has(x) || LANGS.has(x)))) return x;
  }
  return null;
}
/** Only a kind of music: "jazz", "lofi hip hop". */
export const onlyKind = (q) => GENRES.has(norm(q));
const ANY = /^(?:(?:a|an|any|some|the|good|nice|random|live|me|us|اي|شويه|حبه) )*(?:radio|radios|fm|station|radio station|radio stations|راديو|الراديو|محطه|محطه راديو|اذاعه|الاذاعه)$/;
export const anyRadio = (q) => !norm(q) || ANY.test(norm(q));
