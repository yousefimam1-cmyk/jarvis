// YouTube on the web page: official Data API for search, official oEmbed for a pasted link. No audio or video ever passes through this server.
// Rules used (read on 26 Dec 2026): developer policies III.C.5 (results are shown unchanged, never mixed with other sources), III.E.4 (nothing kept over 30 days),
// quota page: search.list has its own limit of 100 calls a day per project; videos.list costs 1 of 10,000.
const API = 'https://www.googleapis.com/youtube/v3/';
export const ID = /^[A-Za-z0-9_-]{11}$/;
const fail = (code) => { throw Object.assign(new Error(code), { code }); };

/** Any YouTube / YouTube Music link, or a bare id -> video id, else null. */
export function videoId(text) {
  const s = String(text ?? '').trim().replace(/^<|>$/g, '');
  let u; try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.replace(/^(www|m|music)\./, '');
  let id = null;
  if (h === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (h === 'youtube.com' || h === 'youtube-nocookie.com') id = u.pathname === '/watch' ? u.searchParams.get('v') : /^\/(?:embed|shorts|live|v)\/([^/]+)/.exec(u.pathname)?.[1];
  return ID.test(id ?? '') ? id : null;
}
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unescapeHtml = (s) => String(s ?? '').replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w+));/gi, (m, d, h, n) => { if (n) return NAMED[n] ?? m; const c = d ? Number(d) : parseInt(h, 16); return c <= 0x10ffff ? String.fromCodePoint(c) : m; });
export const seconds = (iso) => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso ?? ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0; };

/** 'song' = album audio with the cover as picture ("Topic" uploads) or official audio, 'lyrics', 'video'. */
export function kindOf({ title = '', channel = '', description = '' }) {
  if (/ - Topic$/.test(channel) || /^Provided to YouTube by /.test(description)) return 'song';
  if (/\bofficial\s+(?:music\s+)?audio\b|\baudio\s+(?:officiel|oficial)\b|[([]\s*audio\s*[)\]]|(?:^|\s)[أا]وديو(?:\s|$)/i.test(title)) return 'song';
  if (/\blyrics?\b|\bvisuali[sz]er\b|كلمات/i.test(title)) return 'lyrics';
  return 'video';
}
const isTopic = (x) => (/ - Topic$/.test(x.channel) ? 0 : 1);
const ORDER = { song: 0, lyrics: 1, video: 2 };
/** Groups by kind; inside a group YouTube's own order stays. */
export const rank = (list) => list.map((x, i) => ({ x, i })).sort((a, b) => ORDER[a.x.kind] - ORDER[b.x.kind] || (a.x.kind === 'song' ? isTopic(a.x) - isTopic(b.x) : 0) || a.i - b.i).map((y) => y.x);

export const pacificDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(t);

export function createYouTube({ key, kv, fetchFn = fetch, now = Date.now, dailyLimit = 95, region = 'EG' }) {
  const cache = new Map();                              // in memory only, 12 hours, 60 searches
  async function call(url) {
    const r = await fetchFn(url, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
    if (!r.ok) fail(r.status === 401 || r.status === 403 ? 'FORBIDDEN' : r.status === 404 || r.status === 400 ? 'NOT_FOUND' : 'DOWN');
    return r.json();
  }
  const api = (path, q) => call(`${API}${path}?${new URLSearchParams({ ...q, key })}`);
  const used = () => { const c = kv.get('yt_day', {}); return c.day === pacificDay(now()) ? c.n : 0; };
  const left = () => (key ? Math.max(0, dailyLimit - used()) : 0);
  async function details(ids) {
    const r = await api('videos', { part: 'snippet,contentDetails,status', id: ids.join(',') });
    return new Map((r.items ?? []).map((v) => [v.id, v]));
  }
  const fromVideo = (v) => { const s = v.snippet ?? {}; const x = { v: v.id, title: unescapeHtml(s.title), channel: unescapeHtml(s.channelTitle), d: seconds(v.contentDetails?.duration) }; return { ...x, kind: kindOf({ ...x, description: s.description }) }; };

  async function search(text) {
    if (!key) fail('NO_KEY');
    const q = String(text).replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!q) return [];
    const k = q.toLowerCase(), hit = cache.get(k);
    if (hit && now() - hit.at < 12 * 3_600_000) return hit.list;
    if (!left()) fail('QUOTA');
    kv.set('yt_day', { day: pacificDay(now()), n: used() + 1 });
    const r = await api('search', { part: 'snippet', type: 'video', videoEmbeddable: 'true', videoCategoryId: '10', maxResults: '50', regionCode: region, q });
    const ids = (r.items ?? []).map((i) => i.id?.videoId).filter((id) => ID.test(id ?? ''));
    const info = ids.length ? await details(ids) : new Map();
    const list = rank(ids.map((id) => info.get(id)).filter((v) => v && v.status?.embeddable !== false && v.snippet?.liveBroadcastContent !== 'upcoming').map(fromVideo));
    cache.set(k, { at: now(), list });
    if (cache.size > 60) cache.delete(cache.keys().next().value);
    return list;
  }
  /** One video by id. Codes: NOT_FOUND, NO_EMBED, DOWN */
  async function one(id) {
    if (!ID.test(id)) fail('NOT_FOUND');
    if (key) {
      const v = (await details([id])).get(id);
      if (!v) fail('NOT_FOUND');
      if (v.status?.embeddable === false) fail('NO_EMBED');
      return fromVideo(v);
    }
    let j;
    try { j = await call(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`); } catch (e) { if (e.code === 'FORBIDDEN') fail('NO_EMBED'); throw e; }
    const x = { v: id, title: String(j.title ?? '').slice(0, 200), channel: String(j.author_name ?? '').slice(0, 120), d: 0 };
    return { ...x, kind: kindOf(x) };
  }
  return { search, one, left, hasKey: Boolean(key) };
}
