// Radio Browser (radio-browser.info): community directory of stations. Its data is public domain and free for any app.
// Every address in it was typed in by a stranger, so streams and playlists are only opened with openUrl() (public addresses only).
import { api, readAll } from './lib/net.js';
import { coverage, hasArabic, norm, tokens } from './lib/text.js';
import { BLOCKED_STATIONS } from './stations.js';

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

// ---------- "radio egypt", "jazz radio", "saudi quran radio" ----------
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
  quran: 'quran|koran|holy quran|القران|قران|القران الكريم|قران كريم', jazz: 'jazz|جاز', rock: 'rock|روك', pop: 'pop|بوب', classical: 'classical|classical music|كلاسيك|كلاسيكيه|موسيقي كلاسيكيه', news: 'news|اخبار|الاخبار', 'hip hop': 'hip hop|hiphop', rap: 'rap|راب',
  electronic: 'electronic|edm', house: 'house', techno: 'techno', metal: 'metal|ميتال', blues: 'blues', reggae: 'reggae|ريجي', oldies: 'oldies', dance: 'dance', sports: 'sports|sport|رياضه|الرياضه', chillout: 'chill|chillout', ambient: 'ambient', anime: 'anime|انمي', kpop: 'kpop|k pop', country: 'country music', soul: 'soul', funk: 'funk',
})) for (const n of list.split('|')) GENRES.set(norm(n), tag);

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
export const kindOfRadio = (q) => { if (!/^(radio|station)\s|\s(radio|station|راديو)$|^(راديو|اذاعه|محطه)\s/.test(norm(q))) return false; const x = wish(q); return Boolean(x.tag || (x.code && !x.rest)); };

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

const FILLER = /^(fm|am|radio|station|live|online|hd|the|راديو|اذاعه|محطه|اف|ام|kbps|\d+k?)$/;
const QURAN = /qur.?an|koran|قرآن|قران|تلاو|ترتيل/i;
const HOME = ['EG', 'SA', 'AE'];
const toTrack = (s) => ({ source: 'radio', title: s.name.trim().slice(0, 100), artist: s.country || null, duration: 0, live: true, page: /^https?:/.test(s.homepage) ? s.homepage : null, url: s.url_resolved, quran: QURAN.test(`${s.name} ${s.tags ?? ''}`) });
/** Stations from the directory, best first. open: only stations that answer now. exact: only the whole name. */
export async function radioSearch(q, { open, exact = false, ...o } = {}) {
  const { code, tag, rest } = exact ? { rest: bare(q) } : wish(q);
  const name = rest || (code ? '' : norm(q));
  if (!name && !code) return [];
  const ask = (p) => directory(`stations/search?${new URLSearchParams({ ...p, order: 'clickcount', reverse: 'true', hidebroken: 'true' })}`, o);
  const calls = code ? [ask({ countrycode: code, limit: '300' })]
    : tag === 'quran' ? [ask({ name: 'quran', limit: '30' }), ask({ name: 'القرآن', limit: '30' })]
      : tag ? [ask({ tag, tagExact: 'true', limit: '60' })]
        : [ask({ name, limit: '40' }), ...(hasArabic(name) ? ['EG', 'SA'].map((c) => ask({ countrycode: c, limit: '300' })) : [])];
  const got = await Promise.allSettled(calls);
  if (got.every((x) => x.status === 'rejected')) throw got[0].reason;
  const seen = new Set(), want = tokens(name);
  const list = got.flatMap((x) => (Array.isArray(x.value) ? x.value : [])).filter((s) => {
    if (typeof s?.name !== 'string' || Number(s.hls) || seen.has(s.stationuuid)) return false;
    seen.add(s.stationuuid);
    try { const u = new URL(s.url_resolved); return /^https?:$/.test(u.protocol) && !/\.m3u8$/i.test(u.pathname) && !BLOCKED_STATIONS.test(u.hostname); } catch { return false; }
  }).map((s) => {
    const own = norm(s.name).split(' ').filter((x) => !FILLER.test(x)), clicks = Number(s.clickcount) || 0;
    if (!name) return { s, fit: 1, clicks };
    if (tag) { const inName = tag === 'quran' ? QURAN.test(s.name) : coverage([tag.split(' ')[0]], s.name) >= 0.85; return { s, fit: inName ? 1 : !code && tag !== 'quran' ? 0.6 : QURAN.test(s.tags) && tag === 'quran' ? 0.6 : 0, clicks }; }
    const extra = own.length ? coverage(own, want) : 0;
    const ok = coverage(want, s.name) >= 0.85 && extra >= (exact ? 0.98 : 0.6) && (!exact || clicks >= 20);
    return { s, fit: ok ? Math.round(extra * 10) / 10 : 0, clicks };
  }).filter((x) => x.fit > 0).sort((a, b) => b.fit - a.fit || HOME.includes(b.s.countrycode) - HOME.includes(a.s.countrycode) || b.clicks - a.clicks).map((x) => x.s);
  if (!open) return list.map(toTrack);
  const tries = await Promise.allSettled(list.slice(0, 4).map((s) => answers(toTrack(s), open)));
  const i = tries.findIndex((x) => x.status === 'fulfilled');
  if (i < 0) return [];
  // the directory asks apps to report what was played
  if (/^[0-9a-f-]{36}$/.test(list[i].stationuuid)) void directory(`url/${list[i].stationuuid}`, o).catch(() => {});
  return [tries[i].value];
}
