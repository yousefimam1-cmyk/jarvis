// Jarvis's music page. "In the call" = remote control for the music module. "Here" = YouTube's own player on the person's page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder } from 'discord.js';
import { MIGRATIONS, createAuth, limiter } from './auth.js';
import { Here } from './here.js';
import { createServer } from './server.js';
import { ID, createYouTube, videoId } from './youtube.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const TERMS = 1;                                        // raise it when /privacy changes: everybody is asked again
const PAGE = 50;
/** Replaced by tests. */
export const deps = { fetchFn: (...a) => fetch(...a), music: async () => { const [m, s] = await Promise.all([import('../music/index.js'), import('../music/sources.js')]); return { playerOf: m.playerOf, libraryOf: m.libraryOf, stationList: s.stationList }; } };
const st = new WeakMap();
const state = (ctx) => st.get(ctx.db);
const no = (code, say) => ({ ok: false, code, say });
const plain = (s) => String(s ?? '').replace(/\\([\\`*_~|>[\]()#.!-])/g, '$1').replace(/\*\*|`/g, '').slice(0, 300);
const web = (u) => (/^https:\/\//.test(u ?? '') ? u : null);
const clip = (s, n = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v, lo, hi) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : null);

/** The public address: config, or a file that the tunnel's start script writes (free tunnels change their address). */
export function publicUrl(ctx) {
  let u = ctx.config.public_url;
  if (!u) { try { u = fs.readFileSync(path.join(ctx.appConfig.data_dir, 'web_url.txt'), 'utf8').trim(); } catch { /* none yet */ } }
  try { const x = new URL(u); return x.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(x.hostname) ? x.origin : null; } catch { return null; }
}
const origins = (ctx) => [publicUrl(ctx), ...(ctx.config.allow_localhost ? [`http://localhost:${state(ctx)?.port}`] : [])].filter(Boolean);
export const linkFor = (ctx, member) => { const base = publicUrl(ctx) ?? (ctx.config.allow_localhost ? origins(ctx)[0] : null); return base ? `${base}/#k=${state(ctx).auth.link(member.id, member.guild.id)}` : null; };   // after '#': never sent to servers, logs or other sites

// ---------- what the page sees ----------
const row = (t) => ({ t: t.title, a: t.artist ?? '', d: Math.round(t.duration || 0), by: t.by ?? '', live: Boolean(t.live) || undefined });
function callView(ctx, guild) {
  const s = state(ctx); if (!s.music || !ctx.isEnabled('music')) return { t: 'call', off: true };
  const p = s.music.playerOf(ctx, guild.id), c = p.current;
  return {
    t: 'call', cur: c && { ...row(c), src: c.source, page: web(c.page), lic: web(c.license), now: p.nowTitle ?? '' },
    pos: Math.round(p.position()), paused: p.paused, vol: p.volume, loop: p.loop, n: p.queue.length,
    next: p.queue[0] ? row(p.queue[0]) : null, room: c ? guild.channels.cache.get(p.channelId)?.name ?? '' : '',
  };
}
const page = (list, at, map) => { const o = num(at, 0, 1e6) ?? 0; return { total: list.length, rows: list.slice(o, o + PAGE).map(map) }; };

// ---------- operations ----------
const viaAction = (name, args) => async (m, c) => {
  const r = await c.ctx.actions.invoke(`music.${name}`, args ? args(m) : {}, { member: c.member, guild: c.guild, source: 'web' });
  return { ok: r.ok !== false, code: r.code, say: plain(r.say_ar) };
};
const same = (c, i, title) => state(c.ctx).music.playerOf(c.ctx, c.guild.id).queue[i]?.title === title;
const guarded = (fn) => async (m, c) => (same(c, m.i, m.title) ? fn(m, c) : no('changed', 'القايمة اتغيرت، جرب تاني.'));
const lib = (c) => state(c.ctx).music.libraryOf(c.ctx);
const say = { NO_KEY: 'البحث محتاج مفتاح YouTube من الأدمن. الزق لينك الأغنية بدل الاسم.', QUOTA: 'خلصنا بحث يوتيوب النهارده. الزق لينك الأغنية، أو جرب بكرة.', NOT_FOUND: 'مالقتش الأغنية دي.', NO_EMBED: 'صاحب الأغنية مش سامح تشتغل برا يوتيوب.', FORBIDDEN: 'مفتاح YouTube مش شغال. قول للأدمن.', DOWN: 'يوتيوب مش بيرد دلوقتي، جرب تاني.' };
const yt = (fn) => async (m, c) => {
  if (!c.terms) return no('terms', 'وافق على الشروط الأول.');
  try { return await fn(m, c); } catch (e) { if (say[e.code]) return no(e.code, say[e.code]); throw e; }
};
const item = (c, v) => c.found.get(v) ?? c.here.list.find((x) => x.v === v) ?? null;
/** From this person's last results, else asked from YouTube. The page can never invent a title. */
const need = async (c, v) => item(c, v) ?? state(c.ctx).yt.one(ID.test(v ?? '') ? v : fail('NOT_FOUND'));
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const keep = (c, list) => { for (const x of list) c.found.set(x.v, x); while (c.found.size > 200) c.found.delete(c.found.keys().next().value); return list; };
async function find(ctx, c, q) {
  const s = state(ctx), id = videoId(q);
  if (id) return keep(c, [await s.yt.one(id)]);
  if (!s.searches(c.member.id)) fail('QUOTA');
  return keep(c, await s.yt.search(q));
}

const CALL = {
  play: viaAction('play', (m) => ({ query: clip(m.q, 300) || '-', ...(m.next ? { next: true } : {}) })),
  pause: viaAction('pause'), resume: viaAction('resume'), skip: viaAction('skip'), prev: viaAction('previous'), stop: viaAction('stop'), loop: viaAction('loop'), shuffle: viaAction('shuffle'), clear: viaAction('clear'),
  vol: viaAction('volume', (m) => ({ percent: num(m.x, 0, 150) ?? 60 })),
  seek: viaAction('seek', (m) => ({ time: num(m.x, 0, 1e6) ?? 0 })),
  remove: guarded(viaAction('remove', (m) => ({ position: m.i + 1 }))),
  up: guarded(viaAction('move', (m) => ({ from: m.i + 1, to: 1 }))),
  async find(m, c) {                                     // songs, stations, then the sources inside the bot
    const q = clip(m.q, 200); if (!q) return { ok: true, rows: [] };
    const r = await c.ctx.actions.invoke('music.search', { query: q }, { member: c.member, guild: c.guild, source: 'web' });
    return { ok: true, rows: (r.tracks ?? []).slice(0, 30).map((t) => ({ ...row(t), src: t.source, page: web(t.page), q: t.source === 'audius' && web(t.page) ? t.page : clip(`${t.artist ?? ''} ${t.title}`) })) };
  },
  async queue(m, c) { return { ok: true, ...page(state(c.ctx).music.playerOf(c.ctx, c.guild.id).queue, m.at, row) }; },
  async library(m, c) { const q = clip(m.q); const l = q ? lib(c).search(c.guild.id, q, 200) : lib(c).rows(c.guild.id).map((x) => x.r); return { ok: true, ...page(l, m.at, (r) => ({ ...row(r), q: clip(`${r.artist ?? ''} ${r.title}`) })) }; },
  async stations(_m, c) { return { ok: true, rows: state(c.ctx).music.stationList().map((t) => ({ ...row(t), q: t.title })) }; },
  async lists(_m, c) { return { ok: true, rows: lib(c).playlists(c.guild.id, c.member.id).slice(0, 200).map((p) => ({ t: p.name, a: `${p.count} أغنية`, shared: p.shared })) }; },
  list_play: viaAction('playlist_play', (m) => ({ name: clip(m.name, 60) || '-', ...(m.shuffle ? { shuffle: true } : {}) })),
  list_save: viaAction('playlist_save', (m) => ({ name: clip(m.name, 60) || '-' })),
  list_del: viaAction('playlist_delete', (m) => ({ name: clip(m.name, 60) || '-', ...(m.shared ? { shared: true } : {}) })),
  async wishes(_m, c) { return { ok: true, rows: lib(c).requests(c.guild.id).slice(0, 300).map((r) => ({ id: r.id, t: r.text, votes: r.votes })) }; },
  wish: viaAction('request', (m) => ({ song: clip(m.q, 150) || '-' })),
  wish_done: viaAction('request_done', (m) => ({ id: num(m.id, 1, 1e9) ?? 1 })),
  async vote(m, c) { return lib(c).vote(num(m.id, 1, 1e9) ?? 0, c.guild.id, c.member.id, true) ? { ok: true } : no('gone', 'الطلب ده خلص.'); },
};

const HERE = {
  find: yt(async (m, c) => ({ ok: true, rows: await find(c.ctx, c, clip(m.q)), left: state(c.ctx).yt.left() })),
  play: yt(async (m, c) => { const x = await need(c, m.v); c.here.claim(c.ws); return c.here.add([x], { play: true }) ? { ok: true } : no('full', 'القايمة مليانة.'); }),
  add: yt(async (m, c) => (c.here.add([await need(c, m.v)]) ? { ok: true, say: 'اتضافت للدور.' } : no('full', 'القايمة مليانة.'))),
  jump: yt(async (m, c) => { if (!c.here.list[m.i]) return no('changed', 'القايمة اتغيرت، جرب تاني.'); c.here.claim(c.ws); c.here.go(m.i); return { ok: true }; }),
  take: yt(async (_m, c) => { c.here.claim(c.ws); if (c.here.cur) c.here.go(c.here.i); return { ok: true }; }),       // move the player to this page
  do: yt(async (m, c) => ({ ok: ['pause', 'resume'].includes(m.c) && c.here.tell(m.c) })),
  next: yt(async (_m, c) => { c.here.next(); return { ok: true }; }), prev: yt(async (_m, c) => { c.here.go(Math.max(0, c.here.i - 1)); return { ok: true }; }),
  stop: async (_m, c) => { c.here.s = 'idle'; c.here.tell('stop'); c.here.share(); return { ok: true }; },
  loop: async (_m, c) => { c.here.loop = { off: 'queue', queue: 'track', track: 'off' }[c.here.loop]; c.here.share(); return { ok: true }; },
  shuffle: async (_m, c) => { c.here.shuffle(); return { ok: true }; }, clear: async (_m, c) => { c.here.clear(); return { ok: true }; },
  remove: async (m, c) => (c.here.remove(m.i, m.v) ? { ok: true } : no('changed', 'القايمة اتغيرت، جرب تاني.')),
  vol: async (m, c) => { c.here.vol = num(m.x, 0, 100) ?? 100; c.here.tell('vol', c.here.vol); return { ok: true }; },
  ev: async (m, c) => { const bad = c.here.event(c.ws, m); return bad ? no('embed', say.NO_EMBED) : { ok: true }; },
  async saved(_m, c) { const rows = c.ctx.db.prepare('SELECT video AS v, title, channel, duration AS d, kind FROM webplayer_saved WHERE user_id = ? AND fetched > ? ORDER BY at DESC').all(c.member.id, Date.now() - 30 * 86_400_000); keep(c, rows); return { ok: true, rows }; },
  save: yt(async (m, c) => {
    const x = await need(c, m.v), db = c.ctx.db, now = Date.now();
    if (db.prepare('SELECT COUNT(*) AS n FROM webplayer_saved WHERE user_id = ?').get(c.member.id).n >= 200) return no('full', 'المحفوظات مليانة (200).');
    db.prepare('INSERT INTO webplayer_saved VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET at = excluded.at').run(c.member.id, x.v, x.title, x.channel, x.d ?? 0, x.kind, now, now);
    return { ok: true, say: 'اتحفظت.' };
  }),
  async unsave(m, c) { c.ctx.db.prepare('DELETE FROM webplayer_saved WHERE user_id = ? AND video = ?').run(c.member.id, String(m.v).slice(0, 11)); return { ok: true, say: 'شلتها.' }; },
};

function hello(ctx, c) {
  const s = state(ctx);
  return { t: 'hi', name: c.member.displayName, level: ctx.can(c.member, 'owner') ? 'owner' : ctx.can(c.member, 'mod') ? 'mod' : 'everyone', guild: c.guild.name, music: Boolean(s.music) && ctx.isEnabled('music'), key: s.yt.hasKey, terms: c.terms };
}
/** The music module sends songs it does not have to this page only while somebody can really play them there. */
function openState(ctx, guildId, userId, pages, terms) {
  const s = state(ctx), k = `${guildId}:${userId}`, open = Boolean(pages.size && terms && (s.yt.hasKey || s.here.get(k)?.list.length));
  if (s.open.has(k) === open) return;
  if (open) s.open.add(k); else s.open.delete(k);
  ctx.bus.emit('webplayer.open', { guildId, userId, open });
}
const hasTerms = (ctx, u) => ctx.db.prepare('SELECT version FROM webplayer_terms WHERE user_id = ?').get(u)?.version === TERMS;

async function onPage(ctx, ws, session) {
  const s = state(ctx), guild = ctx.client.guilds.cache.get(session.guild_id);
  const member = await guild?.members.fetch({ user: session.user_id, force: true }).catch(() => null);
  if (!member) { ws.close(4401, 'login'); return; }
  if (ws.readyState !== 1) return;
  const k = `${guild.id}:${member.id}`;
  let here = s.here.get(k);
  if (!here) { here = new Here((page_, msg) => { if (page_.readyState === 1) page_.send(JSON.stringify(msg)); }); s.here.set(k, here); if (s.here.size > 300) for (const [x, h] of s.here) if (!h.pages.size) { s.here.delete(x); break; } }
  const c = { ctx, ws, guild, member, here, found: here.found ??= new Map(), terms: hasTerms(ctx, member.id) };
  const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
  here.open(ws); s.pages.set(ws, { guild, send, c });
  send(hello(ctx, c)); send(callView(ctx, guild)); send(here.view(ws));
  openState(ctx, guild.id, member.id, here.pages, c.terms);
  ws.on('close', () => { here.close(ws); s.pages.delete(ws); openState(ctx, guild.id, member.id, here.pages, c.terms); });
  let busy = 0;
  ws.on('message', async (raw, binary) => {
    let m; try { m = binary ? null : JSON.parse(raw.toString()); } catch { m = null; }
    if (!m || typeof m !== 'object' || typeof m.o !== 'string') { ws.close(1003); return; }
    const reply = (r) => send({ ...r, t: 're', n: m.n });
    const free = m.o === 'here.ev';
    if (!s.ops(member.id, free ? 0.2 : 1) || busy >= 6) { reply(no('fast', 'براحة شوية.')); return; }
    busy++;
    try {
      const [area, op] = m.o.split('.');
      if (m.o === 'terms') { ctx.db.prepare('INSERT INTO webplayer_terms VALUES (?,?,?) ON CONFLICT DO UPDATE SET version = excluded.version, at = excluded.at').run(member.id, TERMS, Date.now()); c.terms = true; reply({ ok: true }); send(hello(ctx, c)); return; }
      const table = area === 'call' ? CALL : area === 'here' ? HERE : null;
      const fn = table && Object.hasOwn(table, op) ? table[op] : null;
      if (!fn) { reply(no('unknown', 'مش عارف أعمل ده.')); return; }
      if (area === 'call' && (!s.music || !ctx.isEnabled('music'))) { reply(no('off', 'قسم الموسيقى مقفول دلوقتي.')); return; }
      if (area === 'call') c.member = guild.members.cache.get(member.id) ?? c.member;
      reply(await fn(m, c));
      if (area === 'here' && !free) openState(ctx, guild.id, member.id, here.pages, c.terms);
    } catch (e) { ctx.log.error(`page ${m.o}:`, e); reply(no('error', 'حصلت مشكلة، جرّب تاني.')); } finally { busy--; }
  });
}

/** Commands from Jarvis's voice and /play for the person's own page. */
async function fromJarvis(ctx, { guildId, userId, cmd, value, url, query }) {
  const s = state(ctx), here = s.here.get(`${guildId}:${userId}`);
  if (!here?.pages.size) return;
  const pg = [...s.pages.values()].find((p) => p.guild.id === guildId && p.c.member.id === userId), c = pg?.c;
  if (!c?.terms) return;
  const tell = (m) => { for (const w of here.pages) s.pages.get(w)?.send({ t: 'say', ...m }); };
  if (cmd === 'play') {
    try {
      const list = await find(ctx, c, url ?? query ?? '');
      const x = list.find((y) => y.kind === 'song') ?? list[0];
      if (!x) fail('NOT_FOUND');
      here.add([x], { play: true });
    } catch (e) { if (!say[e.code]) ctx.log.error('web play:', e); tell({ say: say[e.code] ?? 'حصلت مشكلة، جرّب تاني.', q: String(query ?? '').slice(0, 100) }); }
    return;
  }
  const v = Number(value);
  const map = {
    pause: () => here.tell('pause'), resume: () => (here.s === 'idle' && here.cur ? here.go(here.i) : here.tell('resume')), skip: () => here.next(), previous: () => here.go(Math.max(0, here.i - 1)),
    stop: () => HERE.stop(null, c), shuffle: () => here.shuffle(), loop: () => { here.loop = ['off', 'track', 'queue'].includes(value) ? value : { off: 'queue', queue: 'track', track: 'off' }[here.loop]; here.share(); },
    volume: () => { if (value === null || !Number.isFinite(v)) return; here.vol = Math.max(0, Math.min(100, v)); here.tell('vol', here.vol); here.share(); },
    seek: () => { const p = String(value ?? '').split(':').map(Number); if (p.every(Number.isFinite)) here.tell('seek', p.reduce((a, b) => a * 60 + b, 0)); },
  };
  map[cmd]?.();
}

/** YouTube data may be kept 30 days at most: read again after 25, or deleted. */
export async function refreshSaved(ctx, now = Date.now()) {
  const s = state(ctx), db = ctx.db;
  for (const { video } of db.prepare('SELECT DISTINCT video FROM webplayer_saved WHERE fetched < ? LIMIT 100').all(now - 25 * 86_400_000)) {
    try { const x = await s.yt.one(video); db.prepare('UPDATE webplayer_saved SET title = ?, channel = ?, duration = ?, kind = ?, fetched = ? WHERE video = ?').run(x.title, x.channel, x.d, x.kind, now, video); } catch (e) { if (['NOT_FOUND', 'NO_EMBED'].includes(e.code)) db.prepare('DELETE FROM webplayer_saved WHERE video = ?').run(video); }
  }
  db.prepare('DELETE FROM webplayer_saved WHERE fetched < ?').run(now - 30 * 86_400_000);
}

const NOLINK = { ar: 'صفحة الموسيقى لسه مالهاش عنوان. الأدمن محتاج يشغل النفق (web/HOSTING.md).', en: 'The music page has no address yet. The admin has to start the tunnel (web/HOSTING.md).' };
export default {
  name: 'webplayer', intents: [], permissions: [], env: ['YOUTUBE_API_KEY'],
  defaults: { host: '127.0.0.1', port: 8787, public_url: '', allow_localhost: false, link_minutes: 5, session_days: 30, ip_header: null, region: 'EG' },
  strings: {
    ar: { link: 'ده لينك الدخول بتاعك. بيشتغل مرة واحدة، ولمدة {min} دقايق، فما تبعتوش لحد.', open: 'افتح المشغل', kick_done: 'خرجتك من كل الأجهزة.' },
    en: { link: 'This is your login link. It works once, for {min} minutes. Do not share it.', open: 'Open the player', kick_done: 'You are logged out everywhere.' },
  },
  commands: [{
    data: new SlashCommandBuilder().setName('web').setDescription('مشغل الموسيقى على الويب · Music web player').addBooleanOption((o) => o.setName('logout').setDescription('اخرج من كل الأجهزة · Log out everywhere')),
    level: 'everyone',
    async run(i, ctx) {
      if (i.options.getBoolean('logout')) { state(ctx).auth.endAll(i.member.id); state(ctx).http.kick(i.member.id); await i.reply({ content: ctx.t('kick_done', {}, i.locale), flags: 64 }); return; }
      const link = linkFor(ctx, i.member);
      if (!link) { await i.reply({ content: String(i.locale).startsWith('en') ? NOLINK.en : NOLINK.ar, flags: 64 }); return; }
      await i.reply({ content: ctx.t('link', { min: ctx.config.link_minutes }, i.locale), components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(link).setLabel(ctx.t('open', {}, i.locale)))], flags: 64 });
    },
  }],
  actions: [{
    name: 'webplayer.link', description: 'Send this person a private login link for the music web page', level: 'everyone', danger: 'none', args: { type: 'object', properties: {} },
    async run(_a, { member }, ctx) {
      const link = linkFor(ctx, member);
      if (!link) return { ok: false, say_ar: NOLINK.ar, say_en: NOLINK.en };
      try { await member.send({ content: `${ctx.both('link', { min: ctx.config.link_minutes })}\n<${link}>` }); } catch { return { ok: false, say_ar: 'الخاص عندك مقفول. اكتب /web.', say_en: 'Your DMs are closed. Type /web.' }; }
      return { ok: true, say_ar: 'بعتهولك في الخاص.', say_en: 'I sent it to you in private.' };
    },
  }],
  status(ctx) { const s = state(ctx); return `${s.pages.size} صفحة مفتوحة · ${publicUrl(ctx) ?? 'من غير عنوان عام'} · بحث يوتيوب ${s.yt.hasKey ? `باقي ${s.yt.left()} النهارده` : 'مقفول (ناقص YOUTUBE_API_KEY)'}`; },
  async init(ctx) {
    ctx.db.migrate('webplayer', MIGRATIONS);
    const c = ctx.config, sessionMs = c.session_days * 86_400_000;
    const s = { auth: createAuth(ctx.db, { linkMs: c.link_minutes * 60_000, sessionMs }), yt: createYouTube({ key: ctx.env.YOUTUBE_API_KEY, kv: ctx.db.kv('webplayer'), fetchFn: deps.fetchFn, region: c.region }),
      pages: new Map(), here: new Map(), open: new Set(), offs: [], ops: limiter({ burst: 25, perSec: 4 }), searches: limiter({ burst: 15, perSec: 15 / 3600 }), music: null, port: c.port };
    st.set(ctx.db, s);
    try { s.music = await deps.music(); } catch (e) { ctx.log.warn(`music module is not available: ${e.message}`); }
    s.http = createServer({ dir: path.join(ROOT, 'web'), auth: s.auth, origins: () => origins(ctx), onPage: (ws, x) => onPage(ctx, ws, x), log: ctx.log, sessionMs, ipHeader: c.ip_header });
    s.port = await s.http.listen(c.port, c.host);
    const on = (ev, fn) => { ctx.bus.on(ev, fn); s.offs.push(() => ctx.bus.off(ev, fn)); };
    const timers = new Map();
    on('music.state', ({ guildId }) => {                         // several changes at once become one message
      if (timers.has(guildId)) return;
      const t = setTimeout(() => { timers.delete(guildId); const list = [...s.pages.values()].filter((p) => p.guild.id === guildId); if (!list.length) return; const v = callView(ctx, list[0].guild); for (const p of list) p.send(v); }, 120);
      t.unref(); timers.set(guildId, t);
    });
    on('music.web', (x) => void fromJarvis(ctx, x).catch((e) => ctx.log.error('web player:', e)));
    const t = setInterval(() => void refreshSaved(ctx).catch((e) => ctx.log.warn('saved songs:', e)), 6 * 3_600_000); t.unref();
    s.offs.push(() => clearInterval(t));
    ctx.log.info(`music page on http://${c.host}:${s.port}`);
  },
  async stop(ctx) { const s = state(ctx); if (!s) return; s.offs.forEach((f) => f()); await s.http?.close(); },
  forget(userId, ctx) {
    const s = state(ctx); if (!s) return;
    s.auth.endAll(userId); s.http?.kick(userId);
    for (const t of ['webplayer_saved', 'webplayer_terms']) ctx.db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(userId);
    for (const k of [...s.here.keys()]) if (k.endsWith(`:${userId}`)) s.here.delete(k);
  },
  events: { guildMemberRemove(ctx, member) { const s = state(ctx); s?.auth.endAll(member.id); s?.http.kick(member.id); } },
};
