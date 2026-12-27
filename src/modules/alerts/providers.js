// Official ways to know that somebody is live or has a new video.
//  Twitch: Helix API with the app's own token (free; TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET)
//  YouTube: the public Atom feed of a channel (no key) for new uploads; the Data API (YOUTUBE_API_KEY, free) also tells live / planned / finished
//  TikTok: no official way (its webhooks have no LIVE event), so /live is by hand
import { api } from '../music/lib/net.js';

export const deps = { api };
let token = null;
export const resetToken = () => { token = null; };
async function twitchToken(env) {
  if (token && token.until > Date.now()) return token.value;
  const body = new URLSearchParams({ client_id: env.TWITCH_CLIENT_ID, client_secret: env.TWITCH_CLIENT_SECRET, grant_type: 'client_credentials' });
  const j = await deps.api('https://id.twitch.tv/oauth2/token', { method: 'POST', body });
  token = { value: j.access_token, until: Date.now() + Math.max(60, (j.expires_in ?? 3600) - 300) * 1000 };
  return token.value;
}
async function helix(path, env, again = true) {
  try { return await deps.api(`https://api.twitch.tv/helix/${path}`, { headers: { 'client-id': env.TWITCH_CLIENT_ID, authorization: `Bearer ${await twitchToken(env)}` } }); } catch (e) {
    if (e.status === 401 && again) { token = null; return helix(path, env, false); }
    throw e;
  }
}
export async function twitchUser(login, env) { const u = (await helix(`users?login=${encodeURIComponent(login)}`, env)).data?.[0]; return u ? { id: u.id, handle: u.login, name: u.display_name } : null; }
/** ids -> Map(id -> stream) of those who are live */
export async function twitchLive(ids, env) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const j = await helix(`streams?first=100&${ids.slice(i, i + 100).map((x) => `user_id=${encodeURIComponent(x)}`).join('&')}`, env);
    for (const s of j.data ?? []) out.set(s.user_id, { id: s.id, title: s.title, game: s.game_name || null, viewers: s.viewer_count, started: Date.parse(s.started_at), url: `https://www.twitch.tv/${s.user_login}`, thumb: s.thumbnail_url?.replace('{width}', '1280').replace('{height}', '720') ?? null });
  }
  return out;
}

const yt = (path, params, key) => deps.api(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams({ ...params, key })}`);
/** Channel id, link with the id, or @handle (a handle needs the key). */
export async function youtubeChannel(text, env) {
  const id = /(UC[\w-]{22})/.exec(text)?.[1];
  if (id) { const f = await youtubeFeed(id); return { id, handle: id, name: f.name ?? id }; }
  const handle = /@?([\w.\-·\u00C0-\uFFFF]{2,40})\/?$/.exec(text.trim())?.[1];
  if (!handle || !env.YOUTUBE_API_KEY) return null;
  const c = (await yt('channels', { part: 'snippet', forHandle: `@${handle}` }, env.YOUTUBE_API_KEY)).items?.[0];
  return c ? { id: c.id, handle: `@${handle}`, name: c.snippet.title } : null;
}
const ent = (s) => s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, c) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" })[c]);
export function parseFeed(xml) {
  const one = (s, re) => { const m = re.exec(s); return m ? ent(m[1].trim()) : null; };
  const items = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({ id: one(e, /<yt:videoId>([\w-]{11})<\/yt:videoId>/), title: one(e, /<title>([\s\S]*?)<\/title>/), url: one(e, /<link rel="alternate" href="([^"]+)"/), at: Date.parse(one(e, /<published>([^<]+)</) ?? '') })).filter((x) => x.id);
  return { name: one(xml.split('<entry>')[0], /<title>([\s\S]*?)<\/title>/), items };
}
export const youtubeFeed = async (id) => parseFeed(await deps.api(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(id)}`, { as: 'text' }));
/** ids -> Map(id -> {state:'live'|'upcoming'|'video'|'ended', ...}) */
export async function youtubeVideos(ids, key) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const j = await yt('videos', { part: 'snippet,liveStreamingDetails', id: ids.slice(i, i + 50).join(',') }, key);
    for (const v of j.items ?? []) {
      const l = v.liveStreamingDetails, b = v.snippet.liveBroadcastContent;
      out.set(v.id, { id: v.id, title: v.snippet.title, state: b === 'live' ? 'live' : b === 'upcoming' ? 'upcoming' : l?.actualEndTime ? 'ended' : 'video', viewers: Number(l?.concurrentViewers) || 0, started: Date.parse(l?.actualStartTime ?? '') || null, ended: Date.parse(l?.actualEndTime ?? '') || null, url: `https://www.youtube.com/watch?v=${v.id}`, thumb: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg` });
    }
  }
  return out;
}
