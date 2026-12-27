// Where songs come from. A track is plain JSON: { source, title, artist, duration, live, page, license, art, file|url|hls, gain, quran }
// TERMS (checked 26 Dec 2026 on the services' own pages):
//  own files      yes, whoever adds a file answers for having the right to it
//  radio             public streams of the stations; Radio Browser's directory data is public domain (radio.js)
//  Audius         yes, the Open Music License lets music players stream; artist and link are shown
//  Jamendo        yes for non-commercial use; needs a free client id; artist and link are shown
//  Internet Archive  only items with a Creative Commons / public domain licence from the netlabels collection
//  SoundCloud     no: API terms, "User Content": no on-demand service over many uploaders, no mixing with other services
//  Spotify        no: policy III.3, III.4, III.5 (no voice control, no webcasting, no mixing with other services)
//  YouTube        no audio: developer policies I.7 and I.9 (no separating audio, no background player) -> watch module
//  podcasts, audiobooks, surahs, Wikimedia Commons: see more.js
import { api, openUrl, UA } from './lib/net.js';
import { coverage, norm, tokens, wordSim, cleanTitle } from './lib/text.js';
import { IcyStripper, openPcm } from './lib/audio.js';
import { STATIONS } from './stations.js';
import { AUDIO_TYPE, bare, firstAlive, kindIn, kindOfRadio, openLive, radioSearch, wish } from './radio.js';
import { alike } from './closest.js';

export { radioSearch };
export { QURAN, anyRadio, onlyKind, stationById, suggest } from './radio.js';

const fail = (c) => { throw Object.assign(new Error(c), { code: c }); };
const OTHER = { 'soundcloud.com': 'soundcloud', 'snd.sc': 'soundcloud', 'spotify.com': 'spotify', 'spotify.link': 'spotify', 'anghami.com': 'anghami', 'deezer.com': 'deezer', 'tidal.com': 'tidal', 'apple.com': 'apple', 'tiktok.com': 'tiktok', 'instagram.com': 'instagram', 'facebook.com': 'facebook' };
/** What did the person type? {kind:'text'|'youtube'|'soundcloud'|...|'audius'|'direct'} */
export function classify(q) {
  const s = String(q).trim().replace(/^<|>$/g, '');
  if (!/^https?:\/\/\S+$/i.test(s)) return { kind: 'text', text: s };
  let u; try { u = new URL(s); } catch { return { kind: 'text', text: s }; }
  const h = u.hostname.replace(/^(www|m|music|open|on|play)\./, '');
  if (h === 'youtube.com' || h === 'youtu.be' || h === 'youtube-nocookie.com') return { kind: 'youtube', url: u.href };
  if (h === 'audius.co') return { kind: 'audius', url: u.href };
  return OTHER[h] ? { kind: OTHER[h], url: u.href } : { kind: 'direct', url: u.href };
}

export const ALTERED = /\b(cover|remix|karaoke|instrumental|type beat|sped ?up|slowed|nightcore|mashup|bootleg|edit|flip|live|tribute|8d|reverb|mix)\b|كاريوكي|ريمكس|موسيقى فقط|بطيء|كوفر|عزف/i;
/** 0..1. High only when it is really the song: words match, no remix or cover nobody asked for, and not somebody else's upload. */
export function score(query, t) {
  const q = tokens(query);
  const got = coverage(q, `${t.artist ?? ''} ${t.title}`);
  if (got < 0.7) return 0;
  const extra = coverage(tokens(t.title), q);                 // low when the title has words that nobody asked for
  let s = got * 0.7 + extra * 0.3;
  if (ALTERED.test(t.title) && !ALTERED.test(query)) s -= 0.4;
  if (t.source === 'library') return Math.max(0, Math.min(1, s));
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(t.title);            // "The Weeknd - X" uploaded by somebody else
  if (m && t.artist && coverage(m[1], t.artist) < 0.6 && coverage(m[2], t.artist) < 0.6) s -= 0.4;
  // everything asked for (artist too) stands in the title, but somebody else uploaded it: not the artist's own upload
  const allInTitle = q.every((w) => tokens(t.title).some((x) => wordSim(w, x) >= 0.6));
  if (allInTitle && t.artist && coverage(t.artist, q) < 0.5 && !ALTERED.test(query)) s -= q.length >= 3 ? 0.4 : extra < 0.95 ? 0.2 : 0;
  return Math.max(0, Math.min(1, s));
}
export const GOOD = 0.72;
export function best(query, list) {
  return list.map((t) => ({ t, s: score(query, t) })).filter((x) => x.s >= GOOD).sort((a, b) => b.s - a.s || (b.t.plays ?? 0) - (a.t.plays ?? 0))[0] ?? null;
}

// ---------- Audius ----------
const A = 'https://api.audius.co/v1';
const audiusTrack = (t) => ({ source: 'audius', title: cleanTitle(t.title), artist: t.user?.name, duration: t.duration, page: `https://audius.co${t.permalink}`, license: t.license || 'Open Music License', art: t.artwork?.['480x480'] ?? null, url: `${A}/tracks/${encodeURIComponent(t.id)}/stream?app_name=Jarvis`, plays: t.play_count });
const audiusOk = (t) => t.is_streamable !== false && !t.is_stream_gated && !t.is_delete && !t.is_unlisted && !t.allowed_api_keys && t.access?.stream !== false;
export async function audiusSearch(q, o) { return ((await api(`${A}/tracks/search?app_name=Jarvis&limit=15&query=${encodeURIComponent(q)}`, o)).data ?? []).filter(audiusOk).map(audiusTrack); }
export async function audiusLink(url, o) {
  const d = (await api(`${A}/resolve?app_name=Jarvis&url=${encodeURIComponent(url)}`, o)).data;
  if (Array.isArray(d)) {
    if (!d[0]?.id || !d[0].playlist_name) return [];
    return ((await api(`${A}/playlists/${encodeURIComponent(d[0].id)}/tracks?app_name=Jarvis`, o)).data ?? []).filter(audiusOk).slice(0, 100).map(audiusTrack);
  }
  return d?.title && audiusOk(d) ? [audiusTrack(d)] : [];
}
// ---------- Jamendo ----------
export async function jamendoSearch(q, clientId, o) {
  if (!clientId) return [];
  const r = await api(`https://api.jamendo.com/v3.0/tracks/?format=json&limit=15&audioformat=mp32&client_id=${encodeURIComponent(clientId)}&search=${encodeURIComponent(q)}`, o);
  return (r.results ?? []).filter((t) => t.audio).map((t) => ({ source: 'jamendo', title: t.name, artist: t.artist_name, duration: Number(t.duration) || 0, page: t.shareurl, license: t.license_ccurl, art: t.image, url: t.audio }));
}
// ---------- Internet Archive: licensed netlabel releases only ----------
export async function archiveSearch(q, o) {
  const words = norm(q).split(' ').filter(Boolean).slice(0, 8).map((w) => `"${w}"`).join(' AND ');
  if (!words) return [];
  const p = new URLSearchParams({ q: `mediatype:audio AND collection:netlabels AND licenseurl:(*creativecommons*) AND (title:(${words}) OR creator:(${words}))`, rows: '3', output: 'json' });
  for (const f of ['identifier', 'title', 'creator', 'licenseurl']) p.append('fl[]', f);
  const docs = (await api(`https://archive.org/advancedsearch.php?${p}`, o)).response?.docs ?? [];
  const lists = await Promise.all(docs.map(async (d) => {
    const m = await api(`https://archive.org/metadata/${encodeURIComponent(d.identifier)}`, o).catch(() => null);
    return (m?.files ?? []).filter((f) => /MP3|Ogg/i.test(f.format ?? '') && /\.(mp3|ogg)$/i.test(f.name)).slice(0, 60).map((f) => ({
      source: 'archive', title: cleanTitle(f.title ?? f.name.replace(/\.\w+$/, '')), artist: f.artist ?? [d.creator].flat()[0] ?? null, duration: Number(f.length) || 0,
      page: `https://archive.org/details/${encodeURIComponent(d.identifier)}`, license: d.licenseurl, url: `https://archive.org/download/${encodeURIComponent(d.identifier)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
    }));
  }));
  return lists.flat();
}
// ---------- radio ----------
const station = (s) => ({ source: 'radio', stationId: s.id, title: s.name, artist: s.en ?? null, duration: 0, live: true, page: s.page ?? null, url: s.url, hls: Boolean(s.hls) });
/** Exact name of one of our stations; exact:false also takes a close one. */
export function findStation(q, { exact = true } = {}) {
  const n = norm(q), b = bare(q);
  if (!n) return null;
  const names = (s) => [s.id, s.name, s.en, ...s.alias].map(norm);
  const hit = STATIONS.find((s) => names(s).some((x) => x === n || x === b || bare(x) === b));
  if (hit || exact) return hit ? station(hit) : null;
  if (wish(q).code) return null;            // "radio egypt" is not "Mix FM Egypt"
  const r = STATIONS.map((s) => ({ s, c: Math.max(...names(s).map((x) => coverage(b, x))) })).sort((x, y) => y.c - x.c)[0];
  return r.c >= 0.8 ? station(r.s) : null;
}
export const wantsRadio = (q) => /^(راديو|[اإ]ذاع[هة]|محط[هة]|radio|station)(\s|$)/i.test(q.trim()) || /\sfm$/i.test(q.trim()) || kindOfRadio(q);
export const stationList = () => STATIONS.map(station);
/** Like wantsRadio, and also "nogoum radio". "on the radio" stays a song. Ask the library first. */
export const asksRadio = (q) => wantsRadio(q) || (/\s(?:radio|station|\u0631\u0627\u062f\u064a\u0648)$/.test(norm(q)) && !/(?:^|\s)(?:the|on|a|my) (?:radio|station)$/.test(norm(q)));
/** [the closest station] or []. asked: a radio was asked for; otherwise only a station that clearly fits. */
export async function nearStation(q, { open, ...o } = {}, asked = true) {
  const w = bare(q).split(' ');
  const own = STATIONS.map((s) => ({ s, n: Math.max(...[s.name, s.en, ...s.alias].map((x) => alike(w, bare(x).split(' ')))) })).sort((a, b) => b.n - a.n)[0];
  if (own.n >= (asked ? 0.75 : 0.82)) return [station(own.s)];
  const kind = kindIn(q, asked);
  const list = kind ? await radioSearch(`radio ${kind}`, { open, ...o }).catch(() => []) : [];
  if (list.length || !asked) return list;
  const heard = await radioSearch(q, { open, sound: true, ...o }).catch(() => []);
  return heard.length ? heard : radioSearch(q, { open, loose: true, ...o });
}
/** [a well known station that answers now] or []. */
export async function popularStation({ open, ...o } = {}) {
  const t = await firstAlive(['hits', 'mixfm', '9090', 'sotak'].map((id) => STATIONS.find((s) => s.id === id)).filter((s) => s && !s.hls).map(station), open);
  return t ? [t] : radioSearch('radio egypt', { open, ...o });
}
/** The answer that shares the most words with the request (at least half of them), or null. */
export function loose(q, list) {
  const w = tokens(q), changed = ALTERED.test(q);
  return list.filter((t) => !(t.duration > 1200)).map((t) => {
    const c = coverage(w, `${t.artist ?? ''} ${t.title}`);
    return { t, n: c < 0.5 ? 0 : c + coverage(t.title, q) * 0.3 - (!changed && ALTERED.test(t.title) ? 0.25 : 0) };
  }).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || (b.t.plays ?? 0) - (a.t.plays ?? 0))[0]?.t ?? null;
}
const MUSIC = /^(?:(?:a|an|any|some|the|my|our|good|nice|cool|random|more|me|us|اي|شويه|حبه|لي|لنا) )*(?:music|song|songs|track|tracks|tune|tunes|something|anything|library|mazika|aghany|aghani|اغنيه|اغاني|مزيكا|موسيقي|حاجه|الاغاني|المزيكا)(?: (?:please|now|good|nice|cool|random|for me|for us|from (?:the|my) library|حلوه|كويسه|بقي|عشوائي))*$/;
/** "some music", "a song": no title at all. */
export const anyMusic = (q) => MUSIC.test(norm(q));

// ---------- playing ----------
/** Opens a track as PCM. onTitle: the station says what it is playing. */
export async function openTrack(t, { seek = 0, filter = 'none', onTitle, open = openUrl } = {}) {
  const o = { seek, filter, gain: t.gain ?? 0 };
  if (t.file) return openPcm({ file: t.file }, o);
  if (t.hls) return openPcm({ hls: STATIONS.find((s) => s.id === t.stationId && s.hls)?.url ?? fail('HLS') }, { filter });
  const o1 = { headers: { 'user-agent': UA, ...(t.live ? { 'icy-metadata': '1' } : {}) }, ...(t.source === 'podcast' ? { redirects: 10 } : {}) };   // podcast links pass several counters
  const { res, headers } = await (t.live ? openLive(t.url, open, o1) : open(t.url, o1));
  const type = String(headers['content-type'] ?? 'audio/mpeg');
  if (/mpegurl|scpls/i.test(type) || !AUDIO_TYPE.test(type)) { res.destroy(); throw Object.assign(new Error(`not an audio file (${type})`), { code: 'NOT_AUDIO' }); }
  const every = Number(headers['icy-metaint']);
  let readable = res;
  if (every > 0) { readable = new IcyStripper(every, onTitle); res.on('error', () => readable.end()); readable.on('close', () => res.destroy()); res.pipe(readable); }
  return openPcm({ readable }, { ...o, seek: t.live ? 0 : seek });
}
