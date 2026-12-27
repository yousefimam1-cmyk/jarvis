// Music inside the bot: own library, radio, Audius, Jamendo, licensed Internet Archive releases. Rules of each source: sources.js. API for other modules: API.md.
import { STATIONS } from './stations.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, GatewayIntentBits as I, ModalBuilder, PermissionFlagsBits as P, SlashCommandBuilder, TextInputBuilder, TextInputStyle, escapeMarkdown } from 'discord.js';
import { Library, LibError, MIGRATIONS, isAudioName } from './library.js';
import { LOOPS, Player } from './player.js';
import * as S from './sources.js';
import * as M from './more.js';
import { CLEAR, closest, heard } from './closest.js';
import { FILTERS } from './lib/audio.js';
import { expand } from './lib/aliases.js';
import { coverage, fmtTime, norm, parseTime } from './lib/text.js';
import { api, openUrl, readAll } from './lib/net.js';
import { watchView } from '../watch/index.js';

/** Replaced by tests. */
export const deps = { open: openUrl, openTrack: S.openTrack, api: {}, timing: {}, random: Math.random };
const st = new WeakMap();                          // ctx.db -> { players, library, web, pending, panels }
const state = (ctx) => st.get(ctx.db);
const R = (say_ar, say_en, more = {}) => ({ ok: true, say_ar, say_en, ...more });
const NO = (say_ar, say_en, code = 'no', more = {}) => ({ ok: false, code, say_ar, say_en, ...more });
const esc = (s) => escapeMarkdown(String(s ?? '')).replace(/([[\]])/g, '\\$1').slice(0, 200);
const label = (t) => (t.artist && !t.live ? `${t.artist} - ${t.title}` : t.title);
const humans = (ch) => [...(ch?.members?.values() ?? [])].filter((m) => !m.user.bot);
const SRC = { library: 'مكتبة السيرفر', radio: 'راديو', audius: 'Audius', jamendo: 'Jamendo', archive: 'Internet Archive', commons: 'Wikimedia Commons', podcast: 'بودكاست', librivox: 'LibriVox', quran: 'قرآن', direct: 'لينك مباشر' };
const EN_SRC = { ...SRC, library: 'Server library', radio: 'Radio', podcast: 'Podcast', quran: 'Quran', direct: 'Direct link' };
const btn = (id, l, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`music:${id}`).setLabel(l).setStyle(style);
const settings = (ctx, g) => ({ order: 'bot', upload_channel: null, ...ctx.db.kv('music').get(`settings:${g}`, {}) });
const setSetting = (ctx, g, k, v) => ctx.db.kv('music').set(`settings:${g}`, { ...settings(ctx, g), [k]: v });

/** A 24/7 or queued Quran station from before their removal does not come back; a surah stays. */
function noQuranRadio(x) {
  const gone = (t) => Boolean(t?.live) && (t.stationId === 'quran' || S.QURAN.test(`${t.title} ${t.url}`));
  if (!x) return x;
  return { ...x, always: gone(x.always?.track) ? null : x.always, current: gone(x.current) ? null : x.current, queue: (x.queue ?? []).filter((t) => !gone(t)) };
}
export function playerOf(ctx, guildId) {
  const s = state(ctx);
  let p = s.players.get(guildId);
  if (!p) {
    const kv = ctx.db.kv('music');
    p = new Player({ guildId, voice: ctx.voice, log: ctx.log, timing: deps.timing, open: (t, o) => deps.openTrack(t, o), store: { load: () => noQuranRadio(kv.get(`player:${guildId}`)), save: (x) => kv.set(`player:${guildId}`, x) } });
    p.on('change', () => { panelSoon(ctx, guildId); ctx.bus.emit('music.state', { guildId }); });
    p.on('start', (t) => { if (t.source === 'library') s.library.played(t.id); });
    p.on('failed', (t) => { void textOf(ctx, p)?.send({ content: `مقدرتش أشغل **${esc(label(t))}**، عديتها.` }).catch(() => {}); });
    s.players.set(guildId, p);
  }
  return p;
}
const textOf = (ctx, p) => ctx.client.channels.cache.get(p.textId);
export const webOpen = (ctx, guildId, userId) => state(ctx)?.web.has(`${guildId}:${userId}`) ?? false;
const toWeb = (ctx, who, cmd, more = {}) => { ctx.bus.emit('music.web', { guildId: who.guild.id, userId: who.member.id, cmd, ...more }); };

// ---------- searching ----------
const soon = (p, ms, note = () => {}) => new Promise((r) => {
  const t = setTimeout(() => { note('too slow'); r([]); }, ms); t.unref();
  p.then((x) => { clearTimeout(t); r(x); }, (e) => { clearTimeout(t); note(e.message); r([]); });
});
const SEARCH_MS = 2500;
const shuffled = (ctx, guildId, n = 50) => { const { library } = state(ctx); return library.rows(guildId).map((x) => library.toTrack(x.r)).sort(() => deps.random() - 0.5).slice(0, n); };
/** Every answer of the song sources with its score, best first, also the poor ones. */
async function online(ctx, text) {
  const o = deps.api, c = ctx.config, query = expand(text);
  const ask = (name, p) => soon(p, SEARCH_MS, (why) => ctx.log.info?.(`search: ${name} skipped: ${why}`));
  const lists = await Promise.all([
    c.audius !== false ? ask('audius', S.audiusSearch(query, o)) : [],
    ask('jamendo', S.jamendoSearch(query, ctx.env.JAMENDO_CLIENT_ID, o)),
    c.archive !== false ? ask('archive', S.archiveSearch(query, o)) : [],
    ...M.songSources(c).map(([name, f]) => ask(name, f(query, o))),
  ]);
  return lists.flat().map((t) => ({ ...t, score: t.score ?? S.score(query, t) })).sort((a, b) => b.score - a.score || (b.plays ?? 0) - (a.plays ?? 0));
}
/** All sources inside the bot, best real match first. [] when nothing is really that song. */
export async function searchAll(ctx, guildId, query, { limit = 10 } = {}) {
  const { library } = state(ctx);
  const sure = limit === 1 && library.pick(guildId, query);
  if (sure) return [{ ...library.toTrack(sure), score: sure.score }];
  const own = limit === 1 ? [] : library.search(guildId, query, limit).filter((r) => r.score >= 0.62).map((r) => ({ ...library.toTrack(r), score: r.score }));
  return [...own, ...(await online(ctx, query)).filter((t) => t.score >= S.GOOD)].slice(0, limit);
}
const radioApi = () => ({ ...deps.api, open: deps.open });
/** A radio station for a name, country, kind of music or language; the closest one when there is none. '' = a popular one. */
async function tune(ctx, text) {
  if (S.QURAN.test(text)) return { missing: true, kind: 'quran', query: null };
  const note = (why) => ctx.log.info?.(`radio: ${why}`), any = S.anyRadio(text);
  const got = (t, guess) => ({ tracks: [t], kind: 'radio', radio: true, ...(guess ? { guess: text } : {}) });
  if (!any) {
    const t = S.findStation(text) ?? S.findStation(text, { exact: false }) ?? (await soon(S.radioSearch(text, radioApi()), 8000, note))[0];
    if (t) return got(t);
    const [near] = await soon(S.nearStation(text, radioApi()), 8000, note);
    if (near) return got(near, true);
  }
  const [t] = await soon(S.popularStation(radioApi()), 8000, note);
  return t ? got(t, !any) : { missing: true, kind: 'radio', query: null };
}
/** A song, station, surah, podcast or audiobook by name. Not there: the closest thing, with guess = what was asked. */
async function byName(ctx, guildId, asked) {
  const { library } = state(ctx), note = (why) => ctx.log.info?.(`search: ${why}`); let text = asked;
  const own = !S.wantsRadio(text) && library.pick(guildId, text);
  if (own) return { tracks: [library.toTrack(own)], kind: 'library' };
  const exact = S.findStation(text);
  if (exact) return { tracks: [exact], kind: 'radio' };
  const sp = M.special(text);
  if (sp) {
    let tracks = await soon(M.openSpecial(sp, radioApi()), 15_000, note);
    if (tracks.length) return { tracks, kind: tracks[0].source };
    if (sp.kind === 'surah') return { missing: true, kind: 'text', query: asked };      // never a song instead of a surah
    if (sp.kind === 'podcast') tracks = await soon(M.nearPodcast(sp, radioApi()), 10_000, note);
    if (tracks.length) return { tracks, kind: 'podcast', guess: asked };
    text = sp.show ?? sp.title ?? asked;
  }
  if (S.QURAN.test(text)) return { missing: true, kind: 'quran', query: null };
  if (S.asksRadio(text) || S.onlyKind(text)) return tune(ctx, text);
  const said = heard(text), near = closest(library.rows(guildId), said, deps.random), mine = () => ({ tracks: [library.toTrack(near.row)], kind: 'library', guess: asked });
  if (!sp && near.how === 'title' && near.score >= CLEAR) return { tracks: [library.toTrack(near.row)], kind: 'library' };
  const [all, [station]] = await Promise.all([online(ctx, said), soon(S.radioSearch(text, { ...radioApi(), exact: true }), 5000, note)]);      // "play Nogoum"
  const guess = sp ? { guess: asked } : {};
  if (all[0]?.score >= S.GOOD) return { tracks: [all[0]], kind: all[0].source, ...guess };
  if (station) return { tracks: [station], kind: 'radio', ...guess };
  if (near.how) return mine();
  const loose = S.loose(expand(said), all);
  if (loose) return { tracks: [loose], kind: loose.source, guess: asked };
  const [r] = await soon(S.nearStation(text, radioApi(), false), 6000, note);
  if (r) return { tracks: [r], kind: 'radio', guess: asked };
  if (near.score >= 0.5) return mine();
  const [any] = shuffled(ctx, guildId, 1);
  if (any) return { tracks: [any], kind: 'library', guess: asked };
  const p = await tune(ctx, '');
  return p.missing ? { missing: true, kind: 'text', query: asked } : { ...p, guess: asked };
}
/** Text or link -> { tracks, kind, guess? } or { missing:true, kind, query } */
export async function resolve(ctx, guildId, input) {
  const q = S.classify(input), o = deps.api;
  if (q.kind === 'text') return byName(ctx, guildId, q.text);
  if (q.kind === 'audius') { const tracks = await S.audiusLink(q.url, o).catch(() => []); return tracks.length ? { tracks, kind: 'audius' } : { missing: true, kind: 'audius', query: q.url }; }
  if (q.kind === 'direct') {
    const u = new URL(q.url);
    let name; try { name = decodeURIComponent(u.pathname.split('/').pop()) || u.hostname; } catch { name = u.hostname; }
    return { tracks: [{ source: 'direct', title: name.replace(/\.\w{2,5}$/, '').slice(0, 120), artist: null, duration: 0, url: q.url, page: q.url }], kind: 'direct' };
  }
  if (q.kind === 'soundcloud') {                     // the title only (official oEmbed); its sound may not be played by a bot like this
    const j = await api(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(q.url)}`, o).catch(() => null);
    const m = /^(.+) by (.+?)$/.exec(j?.title ?? '');
    if (m) { const name = `${m[2]} ${m[1]}`; const [t] = await searchAll(ctx, guildId, name, { limit: 1 }); return t ? { tracks: [t], kind: t.source } : await byName(ctx, guildId, name).then((r) => (r.missing ? { ...r, kind: 'soundcloud', url: q.url } : r)); }
    return { missing: true, kind: 'soundcloud', query: null, url: q.url };
  }
  return { missing: true, kind: q.kind, query: q.kind === 'youtube' ? q.url : null, url: q.url };
}

// ---------- cards ----------
function pend(ctx, value) { const s = state(ctx); const k = randomBytes(6).toString('hex'); s.pending.set(k, { ...value, at: Date.now() }); if (s.pending.size > 500) s.pending.delete(s.pending.keys().next().value); return k; }
const WHY = {
  text: ['مش موجودة في المصادر اللي جوه البوت.', 'It is not in the sources inside the bot.'], youtube: ['يوتيوب مسموح من مشغله هو بس، فهنفتحه سوا في الروم.', 'YouTube is allowed only in its own player, so we open it together.'],
  soundcloud: ['ساوند كلاود مابيسمحش لبوت زيي يشغل صوته، ومالقتهاش في مصادري.', 'SoundCloud does not let a bot like me play its sound, and I do not have the song.'], spotify: ['سبوتيفاي مابيسمحش للبوتات. اكتبلي اسم الأغنية وأنا أدور عليها.', 'Spotify does not allow bots. Write the name of the song and I will look for it.'],
  audius: ['اللينك ده مافيهوش أغنية أقدر أشغلها.', 'I cannot play anything from that link.'], other: ['الموقع ده مابيسمحش للبوتات. اكتبلي اسم الأغنية وأنا أدور عليها.', 'That site does not allow bots. Write the name of the song and I will look for it.'],
};
async function missingView(ctx, who, r) {
  const { member, guild } = who, lang = who.interaction?.locale ?? ctx.langOf(guild.id, member.id), en = lang === 'en';
  const why = (WHY[r.kind] ?? WHY.other)[en ? 1 : 0], rows = [];
  if (!r.query) {
    const e = new EmbedBuilder().setColor(0xffb020).setTitle(en ? 'What is the song?' : 'اسم الأغنية إيه؟').setDescription(why);
    rows.push(new ActionRowBuilder().addComponents(btn('ask', en ? 'Write the name' : 'اكتب الاسم', ButtonStyle.Primary), new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(r.url.slice(0, 512)).setLabel(en ? 'Open the link' : 'افتح اللينك')));
    return { embeds: [e], components: rows };
  }
  const extra = r.kind === 'youtube' ? [] : [btn(`wish:${pend(ctx, { text: r.query, guildId: guild.id })}`, en ? 'Ask for it' : 'اطلبها للمكتبة').setEmoji('📝')];
  return (await watchView(ctx, { member, query: r.query, extra, intro: why, lang })).view;
}
export function trackCard(ctx, p) {
  const t = p.current, L = (ar, en) => (ctx.langOf(p.guildId) === 'en' ? en : ar);
  const e = new EmbedBuilder().setColor(p.paused ? 0x888888 : 0x00a878).setAuthor({ name: p.paused ? L('واقفة مؤقتا', 'Paused') : t.live ? L('على الهوا', 'On air') : L('شغال دلوقتي', 'Now playing') }).setTitle(esc(t.title).slice(0, 250));
  if (t.page) e.setURL(t.page);
  if (t.art) e.setThumbnail(t.art);
  const lines = [];
  if (t.live) { if (p.nowTitle) lines.push(`🎵 ${esc(p.nowTitle)}`); } else if (t.artist) lines.push(`🎤 ${esc(t.artist)}`);
  if (!t.live) lines.push(`⏱️ ${fmtTime(p.position())}${t.duration ? ` / ${fmtTime(t.duration)}` : ''}`);
  const bits = [`🔊 ${p.volume}%`];
  if (p.loop !== 'off') bits.push(p.loop === 'track' ? L('🔂 الأغنية', '🔂 song') : L('🔁 القايمة', '🔁 queue'));
  if (p.filter !== 'none' && !t.quran) bits.push(`🎛️ ${L(FILTERS[p.filter].ar, FILTERS[p.filter].en)}`);
  if (p.always) bits.push('♾️ 24/7');
  lines.push(bits.join(' · '));
  if (p.queue.length) lines.push(`⏭️ ${L('اللي بعدها', 'Next')}: ${esc(label(p.queue[0]))}${p.queue.length > 1 ? ` (+${p.queue.length - 1})` : ''}`);
  e.setDescription(lines.join('\n'));
  e.setFooter({ text: [L(SRC[t.source], EN_SRC[t.source]) ?? t.source, t.by && L(`طلبها ${t.by}`, `asked by ${t.by}`), /^https?:\/\/(?:www\.)?creativecommons\.org\/(?:licenses|publicdomain)\/([\w-]+)/.exec(t.license ?? '')?.[1]?.toUpperCase()].filter(Boolean).join(' · ').slice(0, 300) });
  const rows = [
    new ActionRowBuilder().addComponents(btn('b:toggle', p.paused ? '▶️' : '⏸️', ButtonStyle.Primary), btn('b:skip', '⏭️'), btn('b:loop', p.loop === 'track' ? '🔂' : '🔁', p.loop === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success), btn('b:shuffle', '🔀'), btn('b:stop', '⏹️', ButtonStyle.Danger)),
    new ActionRowBuilder().addComponents(btn('b:quieter', '🔉'), btn('b:louder', '🔊'), btn('b:queue', '📜'), btn('b:fav', '❤️')),
  ];
  return { embeds: [e], components: rows };
}
/** One card per server. Changes are collected, so Discord's limits are never reached. */
function panelSoon(ctx, guildId) {
  const s = state(ctx);
  if (!s || s.stopped) return;
  const x = s.panels.get(guildId) ?? {}; s.panels.set(guildId, x);
  if (x.timer) return;
  x.timer = setTimeout(async () => { x.timer = null; try { await panel(ctx, guildId, x); } catch (e) { ctx.log.debug?.(`panel: ${e.message}`); } }, deps.timing.panelMs ?? 1200);
  x.timer.unref?.();
}
async function panel(ctx, guildId, x) {
  const p = playerOf(ctx, guildId), ch = textOf(ctx, p);
  if (!p.current || !ch) { const m = x.msg; x.msg = null; x.key = null; if (m) await m.edit({ components: [] }); return; }
  const view = trackCard(ctx, p), key = p.current;
  if (x.msg && x.key === key && x.msg.channelId === ch.id) { await x.msg.edit(view); return; }
  const old = x.msg; x.msg = null;
  if (old) await old.delete().catch(() => {});
  x.msg = await ch.send(view); x.key = key;
}
function queueText(p, page = 1, en = false) {
  if (!p.current && !p.queue.length) return en ? 'The queue is empty. Use `/play` and a song name.' : 'القايمة فاضية. قول `/play` واسم أغنية.';
  const n = 12, pages = Math.max(1, Math.ceil(p.queue.length / n)), at = Math.min(pages, Math.max(1, page));
  const total = p.queue.reduce((a, t) => a + (t.duration || 0), 0);
  return [p.current ? `▶️ **${esc(label(p.current))}**` : '', ...p.queue.slice((at - 1) * n, at * n).map((t, i) => `\`${(at - 1) * n + i + 1}.\` ${esc(label(t)).slice(0, 110)}${t.duration ? ` · ${fmtTime(t.duration)}` : ''}`),
    p.queue.length ? (en ? `Page ${at}/${pages} · ${p.queue.length} songs · ${fmtTime(total)}` : `صفحة ${at}/${pages} · ${p.queue.length} في القايمة · ${fmtTime(total)}`) : en ? 'Nothing after this.' : 'مفيش حاجة بعدها.'].filter(Boolean).join('\n').slice(0, 1950);
}

// ---------- rules ----------
/** The voice room where this person may control the music, or an answer that says why not. */
function roomFor(ctx, { member, guild }, { start = false } = {}) {
  const p = playerOf(ctx, guild.id), room = member.voice?.channel;
  const boss = ctx.can(member, 'mod');
  if (!room) return { p, no: NO('ادخل روم صوتي الأول.', 'Join a voice channel first.', 'no_voice') };
  if (p.current && p.channelId && p.channelId !== room.id && !boss && humans(guild.channels.cache.get(p.channelId)).length) return { p, no: NO('أنا مشغل حاجة في روم تانية وفيها ناس.', 'I am playing in another room with people in it.', 'busy') };
  if (start) { const perm = room.permissionsFor(guild.members.me); if (!perm?.has(P.Connect) || !perm.has(P.Speak)) return { p, no: NO('مش مسموحلي أدخل أو أتكلم في الروم دي.', 'I may not connect or speak in that channel.', 'no_permission') }; }
  return { p, room, boss, alone: humans(room).length <= 1 };
}
async function begin(ctx, who, tracks, { next } = {}) {
  const r = roomFor(ctx, who, { start: true });
  if (r.no) return r.no;
  try { await r.p.join(r.room); } catch (e) { return e.code === 'BUSY' ? NO('أنا مشغول في روم تانية دلوقتي (تسجيل أو أوامر صوتية).', 'I am busy in another channel right now.', 'busy') : NO('مقدرتش أدخل الروم، جرب تاني.', 'I could not join the channel, try again.', 'no_voice'); }
  if (who.channel?.id) r.p.textId = who.channel.id;
  const by = who.member.displayName, by_id = who.member.id;
  const list = tracks.map((t) => ({ ...t, by, by_id }));
  if (list[0].live) { r.p.queue.unshift(...list); if (r.p.current) { if (!r.p.current.live) r.p.queue.push(r.p.current); r.p.current = null; } await r.p.advance(); return { p: r.p, added: 1, started: true, list }; }
  if (r.p.current?.live) { r.p.queue.unshift(...list); const keep = r.p.loop; r.p.loop = 'off'; await r.p.skip(); r.p.loop = keep; return { p: r.p, added: list.length, started: true, list }; }
  return { p: r.p, list, ...(await r.p.add(list, { next })) };
}
const view = (ctx, p) => (p.current ? { view: trackCard(ctx, p) } : {});
/** Wraps a control action: same room, something playing; otherwise the person's own web player gets the command. */
const control = (webCmd, fn, { need = true } = {}) => async (args, who, ctx) => {
  const p = playerOf(ctx, who.guild.id);
  if (!p.current && webCmd && webOpen(ctx, who.guild.id, who.member.id)) { toWeb(ctx, who, webCmd, { value: args.percent ?? args.change ?? args.time ?? args.mode ?? null }); return R('تمام، في مشغل الويب.', 'OK, in the web player.', { web: true }); }
  if (need && !p.current) return NO('مفيش حاجة شغالة.', 'Nothing is playing.', 'idle');
  const r = roomFor(ctx, who);
  return r.no ?? fn(args, who, ctx, r);
};
const act = (name, description, args, run, level = 'everyone', more = {}) => ({ name: `music.${name}`, description, level, danger: 'none', args: { type: 'object', properties: args, required: more.required ?? [] }, run, ...more.extra });
const str = (maxLength = 300, more = {}) => ({ type: 'string', minLength: 1, maxLength, ...more });
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });

/** "play some music" with nothing on: the library, mixed. */
const startOr = (fn) => async (args, who, ctx) => {
  const p = playerOf(ctx, who.guild.id);
  if (p.current || webOpen(ctx, who.guild.id, who.member.id)) return fn(args, who, ctx);
  const { library } = state(ctx), all = library.rows(who.guild.id).map((x) => library.toTrack(x.r)).sort(() => Math.random() - 0.5).slice(0, 50);
  if (!all.length) return fn(args, who, ctx);
  const b = await begin(ctx, who, all);
  if (b.ok === false) return b;
  const name = esc(label(b.list[0]));
  return R(`شغلت **${name}**`, `Playing **${name}**`);
};
/** Plays what resolve() found and says so. */
async function start(ctx, who, r, { query, next, kind = 'text' } = {}) {
  if (r.missing && r.kind === 'quran') return NO('إذاعات القرآن اتشالت. قول اسم السورة وأنا أشغلها.', 'The Quran radio stations are gone. Tell me the name of a surah and I will play it.', 'missing');
  if (r.missing && r.kind === 'radio') return NO('مفيش محطة بترد دلوقتي. جرب كمان شوية.', 'No radio station answers right now. Try again in a moment.', 'missing');
  // the web player can show the real song: better than something close
  if (r.guess && !r.radio && webOpen(ctx, who.guild.id, who.member.id)) r = { missing: true, kind: 'text', query: r.guess };
  if (r.missing) {
    if (webOpen(ctx, who.guild.id, who.member.id) && r.query) { toWeb(ctx, who, 'play', kind === 'youtube' ? { url: query } : { query: r.query }); return R('شغلتهالك في مشغل الويب.', 'Playing it in your web player.', { web: true }); }
    const v = await missingView(ctx, who, r);
    if (who.source === 'voice') await who.channel?.send(v).catch(() => {});
    return NO(r.query ? 'مالقتهاش عندي، بس حطيتلك زرار يوتيوب في الشات.' : 'اكتبلي اسم الأغنية، اللينك ده مقدرش أشغله.', r.query ? 'I do not have it, but there is a YouTube button in the chat.' : 'I cannot play that link. Tell me the name of the song.', 'missing', { view: v });
  }
  const b = await begin(ctx, who, r.tracks, { next });
  if (b.ok === false) return b;
  if (!b.added) return NO('القايمة مليانة.', 'The queue is full.', 'full');
  const t = b.list[0], name = esc(label(t));
  if (r.guess) {
    const asked = esc(String(r.guess).slice(0, 80)); let view;
    if (!r.radio && r.kind !== 'podcast') {        // the real song with YouTube Watch Together, as an extra in the chat
      const card = missingView(ctx, who, { missing: true, kind: 'text', query: r.guess }).catch(() => null);
      if (who.source === 'voice') void card.then((v) => v && who.channel?.send(v)).catch(() => {}); else view = (await soon(card, 3000)) ?? undefined;
      if (Array.isArray(view)) view = undefined;
    }
    return b.started ? R(`ملقتش ${asked}، فشغلت **${name}**.`, `I could not find ${asked}, so here is **${name}**.`, { view })
      : R(`ملقتش ${asked}، فحطيت **${name}** في القايمة.`, `I could not find ${asked}, so **${name}** is in the queue.`, { view });
  }
  if (b.list.length > 1) return R(`ضفت ${b.added} أغنية.`, `Added ${b.added} songs.`);
  return b.started ? R(`شغلت **${name}** 🎶`, `Playing **${name}**`) : R(`**${name}** في القايمة، رقم ${next ? 1 : b.p.queue.length}.`, `**${name}** is number ${next ? 1 : b.p.queue.length} in the queue.`);
}
/** "play some music": the library, mixed. */
async function someMusic(ctx, who) {
  const p = playerOf(ctx, who.guild.id);
  if (webOpen(ctx, who.guild.id, who.member.id) || (p.current && p.paused)) return ctx.actions.invoke('music.resume', {}, who);
  if (p.current && !p.current.live) return R(`**${esc(label(p.current))}** شغالة دلوقتي.`, `**${esc(label(p.current))}** is already playing.`);
  const all = shuffled(ctx, who.guild.id);
  if (!all.length) return start(ctx, who, await tune(ctx, ''));
  const b = await begin(ctx, who, all);
  return b.ok === false ? b : R(`شغلت **${esc(label(b.list[0]))}**.`, `Playing **${esc(label(b.list[0]))}**.`);
}
const actions = [
  act('play', 'Play a song, a radio station or a link in the voice room. Searches every source inside the bot; when it is not there the closest thing plays.', { query: str(300), next: { type: 'boolean' } }, async ({ query, next }, who, ctx) => {
    const g = who.guild.id;
    const kind = S.classify(query).kind;
    if (kind === 'text' && S.anyMusic(query)) return someMusic(ctx, who);
    if (kind === 'text' && S.anyRadio(query)) return start(ctx, who, await tune(ctx, ''), { next });
    const r = settings(ctx, g).order === 'youtube' && kind === 'text' && who.source !== 'voice' && !S.findStation(query) && !S.asksRadio(query) && !S.onlyKind(query) && !M.special(query) ? { missing: true, kind: 'youtube', query } : await resolve(ctx, g, query);
    return start(ctx, who, r, { query, next, kind });
  }, 'everyone', { required: ['query'] }),
  act('radio', 'Play a radio station in the voice room by name, country, kind of music or language. Without a station: a popular one', { station: str(100), next: { type: 'boolean' } }, async ({ station = '', next }, who, ctx) => {
    const room = roomFor(ctx, who, { start: true });
    if (room.no) return room.no;
    const id = /^rb:([0-9a-f-]{36})$/i.exec(station)?.[1];
    const picked = id && await soon(S.stationById(id, radioApi()), 6000);
    if (picked?.url) return start(ctx, who, { tracks: [picked], kind: 'radio', radio: true }, { next });
    // "play celebration station" is a song when the library has it
    const { library } = state(ctx), song = station && library.rows(who.guild.id).find(({ r }) => ['station', 'radio'].some((w) => norm(r.title) === norm(`${station} ${w}`)));
    return start(ctx, who, song ? { tracks: [library.toTrack(song.r)], kind: 'library' } : await tune(ctx, id ? '' : station), { next });
  }),
  act('search', 'List songs that can be played inside the bot for a search text', { query: str(200) }, async ({ query }, who, ctx) => {
    const l = await searchAll(ctx, who.guild.id, query);
    const text = l.map((t, i) => `\`${i + 1}.\` ${esc(label(t))} · ${SRC[t.source]}`).join('\n');
    return l.length ? R(text, text, { tracks: l }) : NO('مالقتش حاجة قريبة من الاسم ده.', 'Nothing close to that name.', 'missing');
  }, 'everyone', { required: ['query'] }),
  act('pause', 'Pause the music', {}, control('pause', async (_a, _w, ctx, { p }) => (p.pause() ? R('وقفتها مؤقتا.', 'Paused.', view(ctx, p)) : NO('واقفة أصلا.', 'It is already paused.')))),
  act('resume', 'Continue the music, or start songs from the library when nothing is on', {}, startOr(control('resume', async (_a, _w, ctx, { p }) => ((await p.resume()) ? R('كملنا.', 'Resumed.', view(ctx, p)) : NO('شغالة أصلا.', 'It is already playing.'))))),
  act('skip', 'Next song. In a full room it needs votes, unless the person asked for the song or is a moderator', {}, control('skip', async (_a, { member }, ctx, { p, room, boss, alone }) => {
    if (!boss && !alone && p.current.by_id !== member.id) {
      p.votes.add(member.id);
      const inRoom = new Set(humans(room).map((m) => m.id));
      const have = [...p.votes].filter((id) => inRoom.has(id)).length, need = Math.ceil(inRoom.size * ctx.config.skip_share);
      if (have < need) return R(`صوتك اتحسب: ${have} من ${need} عشان نعديها.`, `Vote counted: ${have} of ${need} to skip.`, { voted: true });
    }
    const t = await p.skip();
    return p.current ? R(`عديت **${esc(label(t))}**، ودلوقتي **${esc(label(p.current))}**.`, `Skipped. Now: **${esc(label(p.current))}**.`) : R('عديتها، والقايمة خلصت.', 'Skipped. The queue is empty.');
  })),
  act('previous', 'Play the song before this one', {}, control('previous', async (_a, _w, _c, { p }) => { const t = await p.previous(); return t ? R(`رجعنا لـ **${esc(label(t))}**.`, `Back to **${esc(label(t))}**.`) : NO('مفيش حاجة قبلها.', 'There is no earlier song.'); }, { need: false })),
  act('leave', 'Leave the voice channel: stops the music and the listening', {}, async (_a, { member, guild }, ctx) => {
    const here = ctx.voice.current(guild.id);
    if (!here) return NO('أنا مش في روم صوت.', 'I am not in a voice channel.', 'idle');
    if (member.voice?.channelId !== here.channelId && !ctx.can(member, 'mod')) return NO('ادخل الروم بتاعتي الأول.', 'Join my voice channel first.');
    ctx.voice.kick(guild.id);
    return R('خرجت من الروم.', 'I left the channel.');
  }),
  act('stop', 'Stop the music, empty the queue and leave the room', {}, control('stop', async (_a, { member }, ctx, { p, boss, alone }) => {
    if (!boss && !alone && p.current?.by_id !== member.id) return NO('وقف الكل للأدمن أو اللي طلب الأغنية. تقدر تصوت بـ «عديها».', 'Stopping is for moderators or the person who asked for the song. You can vote to skip.', 'denied');
    p.stop(); return R('وقفت، سلام 👋', 'Stopped, bye 👋');
  }, { need: false })),
  act('now', 'What is playing now', {}, async (_a, { guild }, ctx) => { const p = playerOf(ctx, guild.id); return p.current ? R(`شغال **${esc(label(p.current))}**${p.nowTitle ? `: ${esc(p.nowTitle)}` : ''}`, `Playing **${esc(label(p.current))}**`, view(ctx, p)) : NO('مفيش حاجة شغالة.', 'Nothing is playing.', 'idle'); }),
  act('queue', 'Show the queue', { page: int(1, 60) }, async ({ page }, { guild }, ctx) => { const p = playerOf(ctx, guild.id); return R(queueText(p, page), queueText(p, page, true)); }),
  act('loop', 'Repeat: off, track or queue', { mode: { type: 'string', enum: LOOPS } }, control('loop', async ({ mode }, _w, _c, { p }) => { p.loop = mode ?? LOOPS[(LOOPS.indexOf(p.loop) + 1) % 3]; p.touch(); const x = { off: ['من غير تكرار.', 'Repeat is off.'], track: ['هكرر الأغنية دي.', 'Repeating this song.'], queue: ['هكرر القايمة كلها.', 'Repeating the queue.'] }[p.loop]; return R(...x); }, { need: false })),
  act('shuffle', 'Mix the order of the queue', {}, control('shuffle', async (_a, _w, _c, { p }) => (p.queue.length > 1 ? (p.shuffle(), R('لخبطت القايمة 🔀', 'Shuffled 🔀')) : NO('القايمة قصيرة أوي.', 'The queue is too short.')), { need: false })),
  act('volume', 'Set the volume in percent (0-150), or change it by a number', { percent: int(0, 150), change: int(-150, 150) }, control('volume', async ({ percent, change }, _w, _c, { p }) => { const v = percent ?? (change === undefined ? null : p.volume + change); if (v === null) return R(`الصوت ${p.volume}%.`, `Volume is ${p.volume}%.`); p.setVolume(v); return R(`الصوت بقى ${p.volume}%.`, `Volume is now ${p.volume}%.`); }, { need: false })),
  act('seek', 'Jump to a time in the song, such as "1:30"', { time: { type: ['string', 'number'] } }, control('seek', async ({ time }, _w, _c, { p }) => { const s = parseTime(time); if (s === null) return NO('اكتب الوقت كده: 1:30', 'Write the time like 1:30', 'bad_args'); return (await p.seek(s)) ? R(`روحنا لـ ${fmtTime(s)}.`, `Jumped to ${fmtTime(s)}.`) : NO('مينفعش هنا.', 'Not possible here.'); }), 'everyone', { required: ['time'] }),
  act('filter', `Sound effect on the music: ${Object.keys(FILTERS).join(', ')}`, { name: { type: 'string', enum: Object.keys(FILTERS) } }, control(null, async ({ name }, _w, _c, { p }) => { if (p.current?.quran) return NO('دي تلاوة قرآن، هنسيب الصوت زي ما هو.', 'This is a Quran recitation, the sound stays as it is.'); await p.setFilter(name); return R(`الصوت: ${FILTERS[name].ar}.`, `Sound: ${FILTERS[name].en}.`); }, { need: false }), 'everyone', { required: ['name'] }),
  act('remove', 'Remove a song from the queue by its number', { position: int(1, 500) }, control(null, async ({ position }, _w, _c, { p }) => { const t = p.remove(position); return t ? R(`شلت **${esc(label(t))}**.`, `Removed **${esc(label(t))}**.`) : NO('مفيش رقم كده.', 'No such number.'); }, { need: false }), 'everyone', { required: ['position'] }),
  act('move', 'Move a song in the queue', { from: int(1, 500), to: int(1, 500) }, control(null, async ({ from, to }, _w, _c, { p }) => { const t = p.move(from, to); return t ? R(`**${esc(label(t))}** بقت رقم ${Math.min(to, p.queue.length)}.`, `Moved **${esc(label(t))}**.`) : NO('مفيش رقم كده.', 'No such number.'); }, { need: false }), 'everyone', { required: ['from', 'to'] }),
  act('clear', 'Empty the queue; the current song goes on', {}, control(null, async (_a, _w, _c, { p }) => { const n = p.queue.length; p.queue = []; p.touch(); return R(`فضيت القايمة (${n}).`, `Queue cleared (${n}).`); }, { need: false }), 'mod'),
  act('stations', 'List the radio stations', {}, async (_, who) => {
    if (who?.source === 'voice') { const n = STATIONS.map((s) => s.en); return R(`عندي ${n.length} محطات، والقايمة في /music stations.`, `There are ${n.length} stations, such as ${n.slice(0, 2).join(', ')} and ${n[4]}. Say play and the name.`); }
    const x = S.stationList().map((s) => `📻 ${s.title} · \`${s.stationId}\``).join('\n'); return R(`${x}\nوأي محطة تانية: \`/play راديو <الاسم>\``, x); }),
  act('always', 'Keep a radio station playing 24/7 in the current voice room, or switch that off (station "off")', { station: str(100) }, async ({ station }, who, ctx) => {
    const p = playerOf(ctx, who.guild.id);
    if (/^(off|لا|اقفل|وقف)$/i.test(station.trim())) { await p.setAlways(null); return R('قفلت وضع 24/7. اللي شغال هيكمل عادي.', '24/7 is off. The current music goes on.'); }
    const found = await tune(ctx, station), t = found.tracks?.[0];
    if (found.kind === 'quran') return start(ctx, who, found);
    if (!t) return NO('مش لاقي المحطة دي. شوف `/music stations`.', 'I cannot find that station.', 'missing');
    const r = roomFor(ctx, who, { start: true }); if (r.no) return r.no;
    try { await p.join(r.room); } catch { return NO('مقدرتش أدخل الروم.', 'I could not join the channel.', 'busy'); }
    p.textId = who.channel?.id ?? p.textId;
    await p.setAlways(t);
    return R(`**${esc(t.title)}** شغالة 24/7 هنا. بتسكت لوحدها لما الروم تفضى.`, `**${esc(t.title)}** plays here 24/7. It goes quiet while the room is empty.`);
  }, 'mod', { required: ['station'] }),
  act('source_order', 'What /play tries first: "bot" (sound inside the bot) or "youtube" (Watch Together)', { first: { type: 'string', enum: ['bot', 'youtube'] } }, async ({ first }, { guild }, ctx) => { setSetting(ctx, guild.id, 'order', first); return first === 'bot' ? R('هدور جوه البوت الأول، وبعدين يوتيوب.', 'I search inside the bot first, then YouTube.') : R('هفتح يوتيوب الأول.', 'YouTube comes first.'); }, 'mod', { required: ['first'] }),

  // playlists
  act('playlist_save', 'Save the current song and the queue as a playlist', { name: str(60), shared: { type: 'boolean' } }, async ({ name, shared }, { member, guild }, ctx) => {
    if (shared && !ctx.can(member, 'mod')) return NO('قوايم السيرفر للأدمن.', 'Server playlists are for moderators.', 'denied');
    const p = playerOf(ctx, guild.id), l = [p.current, ...p.queue].filter((t) => t && !t.live).map(plain);
    if (!l.length) return NO('مفيش أغاني أحفظها.', 'There are no songs to save.');
    if (!state(ctx).library.savePlaylist(guild.id, shared ? '' : member.id, name, l)) return NO('الاسم ده مينفعش.', 'That name does not work.', 'bad_args');
    return R(`حفظت **${esc(name)}** (${l.length} أغنية).`, `Saved **${esc(name)}** (${l.length} songs).`);
  }, 'everyone', { required: ['name'] }),
  act('playlist_play', 'Play a saved playlist', { name: str(60), shuffle: { type: 'boolean' } }, async ({ name, shuffle }, who, ctx) => {
    const l = state(ctx).library.playlist(who.guild.id, who.member.id, name);
    if (!l?.tracks.length) return NO('مش لاقي القايمة دي.', 'I cannot find that playlist.', 'missing');
    if (shuffle) l.tracks.sort(() => Math.random() - 0.5);
    const b = await begin(ctx, who, l.tracks);
    return b.ok === false ? b : R(`شغلت قايمة **${esc(l.name)}** (${b.added}).`, `Playing playlist **${esc(l.name)}** (${b.added}).`);
  }, 'everyone', { required: ['name'] }),
  act('playlist_list', 'List the saved playlists', {}, async (_a, { member, guild }, ctx) => { const l = state(ctx).library.playlists(guild.id, member.id); const x = l.map((p) => `${p.shared ? '🌐' : '👤'} **${esc(p.name)}** · ${p.count}`).join('\n').slice(0, 1900); return l.length ? R(x, x) : NO('مفيش قوايم محفوظة لسه.', 'No playlists yet.', 'missing'); }),
  act('playlist_delete', 'Delete one of your playlists', { name: str(60), shared: { type: 'boolean' } }, async ({ name, shared }, { member, guild }, ctx) => { if (shared && !ctx.can(member, 'mod')) return NO('قوايم السيرفر للأدمن.', 'Server playlists are for moderators.', 'denied'); return state(ctx).library.deletePlaylist(guild.id, shared ? '' : member.id, name) ? R('مسحتها.', 'Deleted.') : NO('مش لاقيها.', 'Not found.', 'missing'); }, 'everyone', { required: ['name'] }),

  // library and wish list
  act('library_search', 'Search or list the server library', { query: str(200), page: int(1, 500) }, async ({ query, page = 1 }, { guild }, ctx) => {
    const { library } = state(ctx);
    const all = query ? library.search(guild.id, query, 15) : library.rows(guild.id).map((x) => x.r);
    if (!all.length) return NO(query ? 'مش في المكتبة.' : 'المكتبة فاضية. ارفع أغاني بـ `/library upload`.', query ? 'Not in the library.' : 'The library is empty.', 'missing');
    const l = all.slice((page - 1) * 15, page * 15);
    const x = `${l.map((r) => `\`#${r.id}\` ${esc(r.artist ? `${r.artist} - ${r.title}` : r.title).slice(0, 100)} · ${fmtTime(r.duration)}`).join('\n')}\n${query ? '' : `صفحة ${page}/${Math.ceil(all.length / 15)} · `}${library.count(guild.id)} أغنية · ${Math.round(library.used(guild.id) / 1048576)} ميجا`;
    return R(x, x);
  }),
  act('library_edit', 'Correct the title or artist of a library song, or add other names for the search', { id: int(1, 1e9), title: str(150), artist: str(150), aliases: str(200) }, async ({ id, ...x }, { guild }, ctx) => { const r = state(ctx).library.edit(id, guild.id, x); return r ? R(`بقت **${esc(label(r))}**.`, `Now **${esc(label(r))}**.`) : NO('مفيش رقم كده في المكتبة.', 'No such number in the library.', 'missing'); }, 'mod', { required: ['id'] }),
  act('library_delete', 'Delete a song file from the library for good', { id: int(1, 1e9) }, async ({ id }, { guild }, ctx) => { const r = await state(ctx).library.remove(id, guild.id); return r ? R(`مسحت **${esc(label(r))}**.`, `Deleted **${esc(label(r))}**.`) : NO('مفيش رقم كده في المكتبة.', 'No such number in the library.', 'missing'); }, 'mod', { required: ['id'], extra: { danger: 'confirm', confirmText: ({ id }) => `أمسح الأغنية رقم ${id} من المكتبة؟ مفيش رجوع.` } }),
  act('library_scan', 'Read songs that were copied into the library folder on the server', {}, async (_a, { guild }, ctx) => { const r = await scan(ctx, [guild.id]); return R(`ضفت ${r.added.length}، شلت ${r.removed}، ومقدرتش أقرا ${r.failed.length}.`, `Added ${r.added.length}, removed ${r.removed}, failed ${r.failed.length}.`); }, 'mod'),
  act('library_channel', 'Every song file posted in this text channel goes into the library (moderators choose the channel; off stops it)', { on: { type: 'boolean' } }, async ({ on }, { guild, channel }, ctx) => { setSetting(ctx, guild.id, 'upload_channel', on ? channel.id : null); return on ? R('تمام. ارموا الأغاني هنا (١٠ في الرسالة) وأنا أرتبها. ارفعوا اللي ليكم حق فيه بس.', 'OK. Drop songs here, 10 per message. Only upload what you have the right to.') : R('وقفت استقبال الأغاني هنا.', 'Song uploads here are off.'); }, 'mod', { required: ['on'] }),
  act('request', 'Ask for a song that is missing from the library, or vote for it', { song: str(150) }, async ({ song }, { member, guild, channel }, ctx) => {
    let r; try { r = state(ctx).library.request(guild.id, song, member.id, channel?.id); } catch { return NO('قايمة الطلبات مليانة.', 'The request list is full.', 'full'); }
    return r.isNew ? R(`كتبت **${esc(r.text)}** في الطلبات 📝`, `**${esc(r.text)}** is on the list 📝`) : R(`موجودة في الطلبات، وبقى ليها ${r.votes} صوت.`, `Already on the list, now with ${r.votes} votes.`);
  }, 'everyone', { required: ['song'] }),
  act('requests', 'The list of wanted songs with votes', {}, async (_a, { guild }, ctx) => { const v = requestsView(ctx, guild.id); return v ? R(v.text, v.text, { view: v.view }) : NO('مفيش طلبات.', 'No requests.', 'missing'); }),
  act('request_done', 'Take a song off the request list', { id: int(1, 1e9) }, async ({ id }, { guild }, ctx) => (state(ctx).library.closeRequest(id, guild.id) ? R('شلتها من الطلبات.', 'Removed from the list.') : NO('مفيش رقم كده.', 'No such number.', 'missing')), 'mod', { required: ['id'] }),
];
const plain = ({ by, by_id, score, plays, ...t }) => t;

function requestsView(ctx, guildId) {
  const l = state(ctx).library.requests(guildId).slice(0, 10);
  if (!l.length) return null;
  const text = l.map((r) => `\`#${r.id}\` ${esc(r.text)} · 👍 ${r.votes}`).join('\n');
  const rows = [];
  for (let i = 0; i < l.length; i += 5) rows.push(new ActionRowBuilder().addComponents(l.slice(i, i + 5).map((r) => btn(`vote:${r.id}`, `👍 #${r.id}`))));
  return { text, view: { components: rows } };
}

// ---------- uploads ----------
const CDN = /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//;
const UPLOAD_ERR = { TOO_BIG: 'كبير أوي', FULL: 'المساحة خلصت', DUPLICATE: 'موجودة أصلا', NOT_AUDIO: 'مش ملف صوت', TIMEOUT: 'التحميل طوّل' };
/** files: [{name, url, size}] -> lines for the answer */
export async function importFiles(ctx, { guild, member, files, title, artist }) {
  const { library } = state(ctx), out = [];
  for (const f of files) {
    const tmp = path.join(os.tmpdir(), `jarvis-${randomBytes(8).toString('hex')}`);
    try {
      if (!CDN.test(f.url) || !isAudioName(f.name)) throw new LibError('NOT_AUDIO');
      if (f.size > library.maxFileMb * 1048576) throw new LibError('TOO_BIG');
      const { res } = await deps.open(f.url);
      await fsp.writeFile(tmp, await readAll(res, library.maxFileMb * 1048576));
      const one = files.length === 1;
      const row = await library.add(tmp, { guildId: guild.id, name: f.name, by: member.id, title: one ? title : undefined, artist: one ? artist : undefined });
      out.push({ ok: true, row });
    } catch (e) { if (!UPLOAD_ERR[e.code]) ctx.log.warn(`upload: ${e.message}`); out.push({ ok: false, name: f.name, code: e.code ?? 'ERROR', dup: e.track }); } finally { await fsp.rm(tmp, { force: true }); }
  }
  await fulfil(ctx, guild.id, out.filter((x) => x.ok).map((x) => x.row));
  return out;
}
async function fulfil(ctx, guildId, rows) {
  for (const row of rows) for (const r of state(ctx).library.fulfil(row, guildId)) {
    await ctx.client.channels.cache.get(r.channel_id)?.send({ content: `📀 وصلت **${esc(label(row))}** اللي كانت مطلوبة${r.by ? ` يا <@${r.by}>` : ''}.`, allowedMentions: { users: r.by ? [r.by] : [] } }).catch(() => {});
  }
}
const uploadText = (out) => out.map((x) => (x.ok ? `✅ #${x.row.id} ${esc(label(x.row))}` : `${x.code === 'DUPLICATE' ? '♻️' : '❌'} ${esc(x.name)}: ${UPLOAD_ERR[x.code] ?? 'حصلت مشكلة'}`)).join('\n').slice(0, 1900);
/** /library sync: a webhook in this text channel. Its address goes only to the owner, as a file for deploy/pc/jarvis_songs.py; Jarvis keeps just the id. */
async function syncLink(i, ctx) {
  const say = (content, files) => i.editReply({ content, ...(files && { files }), allowedMentions: { parse: [] } });
  await i.deferReply({ flags: 64 });
  if (!ctx.can(i.member, 'owner')) return say('Only the server owner can do this.');
  const old = settings(ctx, i.guildId).song_hook;
  setSetting(ctx, i.guildId, 'song_hook', null);
  if (old) await i.guild.fetchWebhooks?.().then((all) => all.get(old.id)?.delete('new song link')).catch(() => {});   // the old address stops working
  if (!i.options.getBoolean('on')) return say('Song sync is off. The old link no longer works.');
  let hook; try { hook = await i.channel.createWebhook({ name: 'Jarvis songs', reason: `song sync for ${i.user.id}` }); } catch (e) {
    ctx.log.warn(`song sync: ${e.message}`); return say('I need the **Manage Webhooks** permission in this channel. Give my role that permission, then run this again.'); }
  setSetting(ctx, i.guildId, 'song_hook', { id: hook.id, by: i.user.id });
  return say('Song sync is on. **Download this file and leave it in your Downloads folder**, then run `JARVIS_SONGS_START.bat` on your PC. New songs will appear in this channel.\nKeep the file to yourself: whoever has it can post here.', [{ attachment: Buffer.from(`${hook.url}\n`), name: 'jarvis-songs-link.txt' }]);
}
/** A song from the owner's PC. The message text is the real file name: Discord changes names of attachments. */
async function fromPc(ctx, msg) {
  const h = settings(ctx, msg.guild.id).song_hook; if (!h || h.id !== msg.webhookId) return;
  const a = [...msg.attachments.values()].filter((x) => isAudioName(x.name)), real = String(msg.content ?? '').trim();
  if (!a.length) return;
  const files = a.map((x) => ({ name: a.length === 1 && isAudioName(real) ? real.slice(0, 200) : x.name, url: x.url, size: x.size }));
  const out = await importFiles(ctx, { guild: msg.guild, member: { id: h.by }, files });
  ctx.log.info(`songs from the PC: ${out.filter((x) => x.ok).length} added, ${out.filter((x) => x.code === 'DUPLICATE').length} already there, ${out.filter((x) => !x.ok && x.code !== 'DUPLICATE').length} failed`);
  if (out.every((x) => x.ok || x.code === 'DUPLICATE')) await msg.react(out.some((x) => x.ok) ? '✅' : '♻️').catch(() => {});
  else await msg.reply({ content: uploadText(out), allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
}
async function scan(ctx, guildIds) {
  const s = state(ctx);
  s.scanning ??= s.library.scan(guildIds, { settleMs: deps.timing.settleMs ?? 5000 }).finally(() => { s.scanning = null; });
  const r = await s.scanning;
  for (const row of r.added) await fulfil(ctx, row.guild_id, [row]);
  return r;
}

// ---------- commands ----------
/** Runs an action and answers with its text and its card. */
async function flow(i, ctx, name, args, { ephemeral = false } = {}) {
  if (!i.deferred && !i.replied) await i.deferReply(ephemeral ? { flags: 64 } : {});
  const clean = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null && v !== undefined));
  const r = await ctx.actions.invoke(`music.${name}`, clean, { member: i.member, guild: i.guild, channel: i.channel, interaction: i });
  await i.editReply({ content: (i.locale === 'en' ? r.say_en : r.say_ar) || null, components: [], ...r.view, allowedMentions: { parse: [] } });
  return r;
}
const sub = (b, n, d, f) => b.addSubcommand((s) => { s.setName(n).setDescription(d); f?.(s); return s; });
const so = (n, d, req = true, more) => (o) => { o.setName(n).setDescription(d).setRequired(req); more?.(o); return o; };
const HIDE = new Set(['queue', 'stations', 'volume', 'now']);        // answers only the asker sees

function commands(c) {
  const play = new SlashCommandBuilder().setName(c.command_name).setDescription('شغل أغنية أو راديو أو لينك · Play a song, radio or link')
    .addStringOption(so('song', 'اسم أو لينك · name or link', true, (o) => o.setMaxLength(300).setAutocomplete(true))).addBooleanOption(so('next', 'تبقى هي اللي جاية · play it next', false));
  const m = new SlashCommandBuilder().setName(c.control_name).setDescription('التحكم في المزيكا · Control the music');
  for (const [n, d] of [['pause', 'وقف مؤقت · Pause'], ['resume', 'كمل · Resume'], ['skip', 'اللي بعدها · Skip'], ['previous', 'اللي قبلها · Previous'], ['stop', 'وقف واخرج · Stop'], ['now', 'إيه اللي شغال؟ · Now playing'], ['shuffle', 'لخبط القايمة · Shuffle'], ['clear', 'فضي القايمة · Clear the queue'], ['stations', 'محطات الراديو · Radio stations']]) sub(m, n, d);
  sub(m, 'queue', 'القايمة · Queue', (s) => s.addIntegerOption(so('page', 'صفحة · page', false)));
  sub(m, 'loop', 'تكرار · Repeat', (s) => s.addStringOption(so('mode', 'النوع · mode', false, (o) => o.addChoices({ name: 'لا · off', value: 'off' }, { name: 'الأغنية · song', value: 'track' }, { name: 'القايمة · queue', value: 'queue' }))));
  sub(m, 'volume', 'الصوت · Volume', (s) => s.addIntegerOption(so('percent', '0-150', false, (o) => o.setMinValue(0).setMaxValue(150))));
  sub(m, 'seek', 'روح لوقت معين · Jump to a time', (s) => s.addStringOption(so('time', '1:30')));
  sub(m, 'filter', 'تأثير صوت · Sound filter', (s) => s.addStringOption(so('name', 'التأثير · filter', true, (o) => o.addChoices(...Object.entries(FILTERS).map(([value, f]) => ({ name: `${f.ar} · ${f.en}`, value }))))));
  sub(m, 'remove', 'شيل من القايمة · Remove from the queue', (s) => s.addIntegerOption(so('position', 'الرقم · number')));
  sub(m, 'move', 'غير الترتيب · Move in the queue', (s) => s.addIntegerOption(so('from', 'من · from')).addIntegerOption(so('to', 'إلى · to')));
  sub(m, 'always', 'راديو 24/7 (off = اقفل) · Radio all day', (s) => s.addStringOption(so('station', 'المحطة أو off · station or off')));
  sub(m, 'source_order', 'ندور فين الأول؟ · What to try first', (s) => s.addStringOption(so('first', 'الأول · first', true, (o) => o.addChoices({ name: 'جوه البوت · inside the bot', value: 'bot' }, { name: 'يوتيوب · YouTube', value: 'youtube' }))));
  const pl = new SlashCommandBuilder().setName('playlist').setDescription('قوايمك المحفوظة · Playlists');
  const nameOpt = so('name', 'اسم القايمة · name', true, (o) => o.setMaxLength(60)), shared = so('shared', 'للسيرفر كله · for the whole server', false);
  sub(pl, 'save', 'احفظ اللي شغال والقايمة · Save the queue', (s) => s.addStringOption(nameOpt).addBooleanOption(shared));
  sub(pl, 'play', 'شغل قايمة · Play one', (s) => s.addStringOption(nameOpt).addBooleanOption(so('shuffle', 'لخبطها · shuffle', false)));
  sub(pl, 'list', 'كل القوايم · List them');
  sub(pl, 'delete', 'امسح قايمة · Delete one', (s) => s.addStringOption(nameOpt).addBooleanOption(shared));
  const li = new SlashCommandBuilder().setName('library').setDescription('مكتبة أغاني السيرفر · Server song library');
  sub(li, 'upload', 'ارفع لحد ١٠ أغاني (اللي ليك حق فيها) · Upload up to 10 songs', (s) => {
    for (let n = 1; n <= 10; n++) s.addAttachmentOption(so(`file${n}`, `ملف ${n} · file`, n === 1));
    return s.addStringOption(so('title', 'الاسم، لملف واحد · title', false, (o) => o.setMaxLength(150))).addStringOption(so('artist', 'المغني، لملف واحد · artist', false, (o) => o.setMaxLength(150)));
  });
  sub(li, 'search', 'دور أو اتفرج على المكتبة · Search or list', (s) => s.addStringOption(so('query', 'الاسم · name', false)).addIntegerOption(so('page', 'صفحة · page', false)));
  sub(li, 'edit', 'صلح الاسم أو المغني · Correct a song', (s) => s.addIntegerOption(so('id', 'رقم الأغنية · number')).addStringOption(so('title', 'الاسم · title', false)).addStringOption(so('artist', 'المغني · artist', false)).addStringOption(so('aliases', 'أسماء تانية للبحث · other names', false)));
  sub(li, 'delete', 'امسح أغنية · Delete a song', (s) => s.addIntegerOption(so('id', 'رقم الأغنية · number')));
  sub(li, 'scan', 'اقرا الملفات اللي اتحطت على السيرفر · Read copied files');
  sub(li, 'sync', 'ابعت الأغاني الجديدة من الكمبيوتر لوحدها · Send new songs from your PC by themselves', (s) => s.addBooleanOption(so('on', 'شغل / اقفل · on / off')));
  sub(li, 'channel', 'خلي الروم الكتابي ده لرفع الأغاني · Upload channel', (s) => s.addBooleanOption(so('on', 'شغل / اقفل · on / off')));
  const rq = new SlashCommandBuilder().setName('request').setDescription('أغاني ناقصة من المكتبة · Missing songs');
  sub(rq, 'add', 'اطلب أغنية · Ask for a song', (s) => s.addStringOption(so('song', 'المغني والاسم · artist and title', true, (o) => o.setMaxLength(150))));
  sub(rq, 'list', 'الطلبات والتصويت · List and vote');
  sub(rq, 'done', 'شيل طلب · Remove a request', (s) => s.addIntegerOption(so('id', 'رقم الطلب · number')));

  const rad = new SlashCommandBuilder().setName(c.radio_name).setDescription('شغل أي محطة راديو · Play any radio station')
    .addStringOption(so('station', 'اسم أو بلد أو نوع أو لغة · name, country, genre or language', true, (o) => o.setMaxLength(100).setAutocomplete(true)));
  const opts = (i, ...n) => Object.fromEntries(n.map((x) => [x, i.options.getString(x) ?? null]));
  return [
    {
      data: rad, level: 'everyone',
      run: (i, ctx) => flow(i, ctx, 'radio', { station: i.options.getString('station') }),
      async autocomplete(i, ctx) {
        const q = String(i.options.getFocused() ?? '').trim().slice(0, 100), want = norm(q);
        const own = STATIONS.filter((s) => !want || [s.id, s.name, s.en, ...s.alias].some((x) => norm(x).includes(want) || coverage(want, x) >= 0.85)).map((s) => ({ name: `${s.name} · ${s.en}`, value: s.id }));
        const far = want.length > 1 && !S.QURAN.test(q) ? await soon(S.suggest(q, deps.api), deps.timing.suggestMs ?? 1500) : [];
        const seen = new Set();
        const list = [...own, ...far.map((s) => ({ name: `${s.name.slice(0, 90)}${s.country ? ` · ${s.country}` : ''}`, value: `rb:${s.id}` }))].filter((x) => !seen.has(x.name) && seen.add(x.name));
        await i.respond((list.length || !q ? list : [{ name: q, value: q }]).slice(0, 25).map((x) => ({ ...x, name: x.name.slice(0, 100) }))).catch(() => {});
      },
    },
    {
      data: play, level: 'everyone',
      run: (i, ctx) => flow(i, ctx, 'play', { query: i.options.getString('song'), next: i.options.getBoolean('next') }),
      async autocomplete(i, ctx) {
        const q = String(i.options.getFocused() ?? '').trim(), { library } = state(ctx);
        const own = q ? library.search(i.guild.id, q, 15).map((r) => label(r)) : library.rows(i.guild.id).slice(0, 12).map((x) => label(x.r));
        const names = [...new Set([...(q ? [q] : []), ...own, ...S.stationList().map((s) => s.title).filter((x) => !q || x.includes(q))])].slice(0, 20);
        await i.respond(names.map((x) => ({ name: x.slice(0, 100), value: x.slice(0, 100) })));
      },
    },
    ...[['pause', 'وقف مؤقتا أو كمل · Pause, or go on'], ['skip', 'الأغنية اللي بعدها · Next song'], ['stop', 'اقفل المزيكا · Stop the music'], ['leave', 'اخرج من الروم الصوتي · Leave the voice channel']].map(([n, d]) => ({
      data: new SlashCommandBuilder().setName(n).setDescription(d), level: 'everyone',
      run: (i, ctx) => flow(i, ctx, n === 'pause' && playerOf(ctx, i.guildId).paused ? 'resume' : n, {}),
    })),
    { data: m, level: 'everyone', run: (i, ctx) => { const n = i.options.getSubcommand(); return flow(i, ctx, n, { ...opts(i, 'mode', 'time', 'name', 'station', 'first'), ...Object.fromEntries(['page', 'percent', 'position', 'from', 'to'].map((x) => [x, i.options.getInteger(x)])) }, { ephemeral: HIDE.has(n) }); } },
    { data: pl, level: 'everyone', run: (i, ctx) => { const n = i.options.getSubcommand(); return flow(i, ctx, `playlist_${n}`, { name: i.options.getString('name'), shared: i.options.getBoolean('shared'), shuffle: i.options.getBoolean('shuffle') }, { ephemeral: n !== 'play' }); } },
    {
      data: li, level: 'everyone',
      async run(i, ctx) {
        const n = i.options.getSubcommand();
        if (n === 'sync') return syncLink(i, ctx);
        if (n !== 'upload') return flow(i, ctx, `library_${n}`, { ...opts(i, 'query', 'title', 'artist', 'aliases'), page: i.options.getInteger('page'), id: i.options.getInteger('id'), on: i.options.getBoolean('on') }, { ephemeral: true });
        await i.deferReply({ flags: 64 });
        if (!ctx.can(i.member, ctx.config.upload_level)) return i.editReply({ content: 'الرفع للأدمن. اطلب الأغنية بـ `/request add`.' });
        const files = Array.from({ length: 10 }, (_, k) => i.options.getAttachment(`file${k + 1}`)).filter(Boolean).map((a) => ({ name: a.name, url: a.url, size: a.size }));
        return i.editReply({ content: uploadText(await importFiles(ctx, { guild: i.guild, member: i.member, files, title: i.options.getString('title') ?? undefined, artist: i.options.getString('artist') ?? undefined })), allowedMentions: { parse: [] } });
      },
    },
    { data: rq, level: 'everyone', run: (i, ctx) => { const n = i.options.getSubcommand(); return flow(i, ctx, { add: 'request', list: 'requests', done: 'request_done' }[n], { song: i.options.getString('song'), id: i.options.getInteger('id') }); } },
  ];
}
const DEFAULTS = {
  command_name: 'play', control_name: 'music', radio_name: 'radio',      // change these while another music bot is in the server
  library_dir: null, max_file_mb: 200, max_library_mb: 20_000, upload_level: 'mod', skip_share: 0.5, idle_minutes: 5, leave_minutes: 10, resume_after_restart: false, audius: true, archive: true, scan_minutes: 10,
};
const NAME = /^[\p{Ll}\p{Lo}\p{N}_-]{1,32}$/u;

const mod = {
  name: 'music', intents: [I.Guilds, I.GuildVoiceStates, I.GuildMessages, I.MessageContent], permissions: [P.Connect, P.Speak, P.EmbedLinks, P.AddReactions, P.ReadMessageHistory, P.ManageWebhooks], env: ['JAMENDO_CLIENT_ID', 'YOUTUBE_API_KEY'],
  defaults: DEFAULTS, commands: commands(DEFAULTS), actions,
  status(ctx, i) { const s = state(ctx); return `${s.library.count(i?.guild?.id ?? '')} أغنية في المكتبة · Audius${ctx.env.JAMENDO_CLIENT_ID ? ' · Jamendo' : ' · Jamendo مقفول (ناقص JAMENDO_CLIENT_ID)'}`; },
  async init(ctx) {
    ctx.db.migrate('music', MIGRATIONS);
    const c = ctx.config;
    for (const k of ['command_name', 'control_name', 'radio_name']) if (!NAME.test(c[k])) throw new Error(`music.${k} is not a valid command name`);
    mod.commands = commands(c);
    const dir = path.resolve(ctx.appConfig.data_dir, c.library_dir ?? 'library');
    const s = { players: new Map(), web: new Set(), pending: new Map(), panels: new Map(), offs: [], library: new Library({ db: ctx.db, dir, log: ctx.log, maxFileMb: c.max_file_mb, maxTotalMb: c.max_library_mb }) };
    st.set(ctx.db, s);
    fs.mkdirSync(path.join(dir, 'shared'), { recursive: true });
    const on = (ev, fn) => { ctx.bus.on(ev, fn); s.offs.push(() => ctx.bus.off(ev, fn)); };
    on('webplayer.open', ({ guildId, userId, open }) => { if (open === false) s.web.delete(`${guildId}:${userId}`); else s.web.add(`${guildId}:${userId}`); });
    on('voice:moved', ({ guildId, to }) => { const p = s.players.get(guildId); if (p) { p.channelId = to; if (p.always) p.always.channelId = to; crowd(ctx, guildId); } });
    on('voice:left', ({ guildId, reason }) => {
      const p = s.players.get(guildId);
      if (!p || reason === 'left') return;
      if (reason === 'kicked') { p.always = null; p.queue = []; }       // somebody removed Jarvis: respect that
      p.reset(); p.touch();
      if (reason === 'failed' && p.always) { s.back = setTimeout(() => void restore(ctx, guildId, true), 60_000); s.back.unref?.(); }
    });
    const every = (min, fn) => { const t = setInterval(() => void Promise.resolve(fn()).catch((e) => ctx.log.warn('music:', e)), min * 60_000); t.unref(); s.offs.push(() => clearInterval(t)); };
    every(0.33, () => { for (const p of s.players.values()) if (p.current && !p.current.live && !p.paused) p.save(); });
    // nothing plays and nobody asks for anything: leave, also while listening is on
    const used = new Map(); on('speech:command', ({ guildId }) => used.set(guildId, Date.now()));
    if (c.leave_minutes > 0) every(0.5, () => {
      const live = new Set(ctx.voice.guilds?.() ?? []);
      for (const g of used.keys()) if (!live.has(g)) used.delete(g);
      for (const g of live) {
        const v = ctx.voice.current(g);
        if (!used.has(g) || v?.playing || v?.owners.includes('recorder') || s.players.get(g)?.always) { used.set(g, Date.now()); continue; }
        if (Date.now() - used.get(g) > c.leave_minutes * 60_000) { ctx.log.info('nothing to do, leaving the voice channel'); used.delete(g); ctx.voice.kick(g); }
      }
    });
    if (c.scan_minutes > 0) every(c.scan_minutes, () => scan(ctx, [...ctx.client.guilds.cache.keys()]));
  },
  async stop(ctx) {
    const s = state(ctx); if (!s) return;
    s.stopped = true;
    s.offs.forEach((f) => f());
    clearTimeout(s.back);
    for (const x of s.panels.values()) clearTimeout(x.timer);
    for (const p of s.players.values()) p.close();
  },
  forget(userId, ctx) {
    const s = state(ctx); if (!s) return undefined;
    const n = s.library.forget(userId);
    for (const p of s.players.values()) { for (const t of [p.current, ...p.queue, ...p.history]) if (t?.by_id === userId) { delete t.by; delete t.by_id; } p.votes.delete(userId); p.save(); }
    return n ? { kept: { ar: `${n} أغنية رفعتها للمكتبة لسه موجودة من غير اسمك. قول للأدمن يمسحها لو عايز.`, en: `${n} songs you uploaded stay in the library without your name. Ask a moderator to delete them.` } } : undefined;
  },
  events: {
    async clientReady(ctx) {
      const ids = [...ctx.client.guilds.cache.keys()];
      for (const id of ids) { fs.mkdirSync(state(ctx).library.folder(id), { recursive: true }); await restore(ctx, id); }
      void scan(ctx, ids).catch((e) => ctx.log.warn('library:', e));
    },
    voiceStateUpdate(ctx, old, now) { if (old?.channelId !== now?.channelId) crowd(ctx, (now ?? old).guild.id); },
    async messageCreate(ctx, msg) {
      if (msg.guild && msg.webhookId && msg.attachments?.size) return fromPc(ctx, msg);
      if (!msg.guild || !msg.member || msg.author?.bot || !msg.attachments?.size) return;
      if (settings(ctx, msg.guild.id).upload_channel !== msg.channelId || !ctx.can(msg.member, ctx.config.upload_level)) return;
      const files = [...msg.attachments.values()].filter((a) => isAudioName(a.name)).map((a) => ({ name: a.name, url: a.url, size: a.size }));
      if (!files.length) return;
      await msg.react('⏳').catch(() => {});
      await msg.reply({ content: uploadText(await importFiles(ctx, { guild: msg.guild, member: msg.member, files })), allowedMentions: { parse: [], repliedUser: false } });
    },
  },
  async onComponent(i, ctx, [what, arg]) {
    const s = state(ctx);
    if (what === 'ask') {
      await i.showModal(new ModalBuilder().setCustomId('music:asked').setTitle(i.locale === 'en' ? 'Song name' : 'اسم الأغنية').addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('song').setLabel(i.locale === 'en' ? 'Artist and title' : 'المغني واسم الأغنية').setStyle(TextInputStyle.Short).setMaxLength(150).setRequired(true))));
      return;
    }
    if (what === 'asked') { await flow(i, ctx, 'play', { query: i.fields.getTextInputValue('song') }); return; }
    if (what === 'wish') {
      const w = s.pending.get(arg);
      if (!w || w.guildId !== i.guild.id) { await i.reply({ content: 'الزرار ده قديم. اكتب `/request add`.', flags: 64 }); return; }
      await flow(i, ctx, 'request', { song: w.text }, { ephemeral: true });
      return;
    }
    if (what === 'vote') {
      const ok = s.library.vote(Number(arg), i.guild.id, i.user.id, true);
      const v = requestsView(ctx, i.guild.id);
      if (ok && v) await i.update({ content: v.text, ...v.view, allowedMentions: { parse: [] } }); else await i.reply({ content: 'الطلب ده خلص.', flags: 64 });
      return;
    }
    if (what !== 'b') return;
    const p = playerOf(ctx, i.guild.id);
    if (arg === 'fav') {
      if (!p.current || p.current.live) { await i.reply({ content: 'مفيش أغنية أحفظها.', flags: 64 }); return; }
      const f = s.library.playlist(i.guild.id, i.user.id, 'المفضلة')?.tracks ?? [], t = plain(p.current);
      const same = (x) => (x.id && x.id === t.id) || (x.url && x.url === t.url);
      const had = f.some(same);
      s.library.savePlaylist(i.guild.id, i.user.id, 'المفضلة', had ? f.filter((x) => !same(x)) : [...f, t]);
      await i.reply({ content: had ? 'شلتها من المفضلة.' : 'في المفضلة ❤️ شغلها بـ `/playlist play المفضلة`.', flags: 64 });
      return;
    }
    const map = { toggle: [p.paused ? 'resume' : 'pause'], skip: ['skip'], loop: ['loop'], shuffle: ['shuffle'], stop: ['stop'], quieter: ['volume', { change: -10 }], louder: ['volume', { change: 10 }], queue: ['queue'] };
    if (map[arg]) { const [n, a = {}] = map[arg]; await i.deferReply({ flags: 64 }); const r = await ctx.actions.invoke(`music.${n}`, a, { member: i.member, guild: i.guild, channel: i.channel, interaction: i }); await i.editReply({ content: i.locale === 'en' ? r.say_en : r.say_ar, allowedMentions: { parse: [] } }); }
  },
};
function crowd(ctx, guildId) {
  const p = state(ctx)?.players.get(guildId);
  if (!p || !(p.current || p.always) || ctx.voice.current(guildId)?.channelId !== p.channelId) return;
  p.people(humans(ctx.client.guilds.cache.get(guildId)?.channels.cache.get(p.channelId)).length);
}
/** After a restart: 24/7 radio comes back; a song goes on when it stopped less than 15 minutes ago and people are still there. */
async function restore(ctx, guildId, again = false) {
  const p = playerOf(ctx, guildId), x = p.saved ?? {};
  const room = ctx.client.guilds.cache.get(guildId)?.channels.cache.get(p.always?.channelId ?? x.channelId);
  const recent = ctx.config.resume_after_restart && x.current && Date.now() - (x.at ?? 0) < 900_000 && humans(room).length > 0;
  if (!room || !(p.always || (recent && !again))) { if (!again) p.queue = []; return; }
  try {
    await p.join(room);
    await p.start(p.always ? p.always.track : x.current, p.always ? 0 : x.pos ?? 0);
    crowd(ctx, guildId);
    ctx.log.info('music is back after a restart');
  } catch (e) { ctx.log.warn(`music could not come back: ${e.message}`); }
}
/** For other modules; see API.md. */
export const libraryOf = (ctx) => state(ctx)?.library ?? null;
export default mod;
