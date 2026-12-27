// "Slade is live", new videos, a summary after the stream, and /clip markers for editing.
import path from 'node:path';
import { AttachmentBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, GatewayIntentBits as I, PermissionFlagsBits as P, SlashCommandBuilder, escapeMarkdown } from 'discord.js';
import * as X from './providers.js';
import { Markers, dayOf, hms, inRecording } from './markers.js';

export { inRecording };
const MIGRATIONS = [`
CREATE TABLE alerts_subs (id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, platform TEXT NOT NULL, account_id TEXT NOT NULL, handle TEXT NOT NULL, name TEXT NOT NULL, channel_id TEXT NOT NULL, role_id TEXT, videos INTEGER NOT NULL DEFAULT 1, main INTEGER NOT NULL DEFAULT 0, last_ping INTEGER NOT NULL DEFAULT 0, UNIQUE (guild_id, platform, account_id));
CREATE TABLE alerts_streams (id INTEGER PRIMARY KEY, sub_id INTEGER NOT NULL REFERENCES alerts_subs(id) ON DELETE CASCADE, stream_id TEXT NOT NULL, title TEXT, url TEXT, started INTEGER NOT NULL, last_seen INTEGER NOT NULL, ended INTEGER, peak INTEGER NOT NULL DEFAULT 0, sum INTEGER NOT NULL DEFAULT 0, samples INTEGER NOT NULL DEFAULT 0, games TEXT NOT NULL DEFAULT '[]', message_id TEXT, UNIQUE (sub_id, stream_id));
CREATE TABLE alerts_seen (sub_id INTEGER NOT NULL REFERENCES alerts_subs(id) ON DELETE CASCADE, video_id TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (sub_id, video_id));
`];
const ICON = { twitch: 'Twitch', youtube: 'YouTube', tiktok: 'TikTok', other: 'Live' };
const COLOR = { twitch: 0x9146ff, youtube: 0xff0033, tiktok: 0x25f4ee, other: 0x00a878 };
const R = (say_ar, say_en, more = {}) => ({ ok: true, say_ar, say_en, ...more });
const NO = (say_ar, say_en, code = 'no') => ({ ok: false, code, say_ar, say_en });
const esc = (s) => escapeMarkdown(String(s ?? '')).slice(0, 300);
const st = new WeakMap();
const S = (ctx) => st.get(ctx.db);
const span = (ms, en) => { const m = Math.max(1, Math.round(ms / 60_000)), h = Math.floor(m / 60); return en ? (h ? `${h} h ${m % 60} min` : `${m} min`) : (h ? `${h} س ${m % 60} د` : `${m} د`); };
const L = (ctx, g) => (ar, en) => (ctx.langOf(g) === 'en' ? en : ar);
const link = (url, label) => new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(label));

async function send(ctx, sub, payload, { ping = false, now = Date.now() } = {}) {
  const ch = ctx.client.channels.cache.get(sub.channel_id);
  if (!ch) { ctx.log.warn(`alert channel ${sub.channel_id} is gone`); return null; }
  // the same people are not pinged twice within the cooldown, also when several platforms go live together
  const last = sub.role_id ? ctx.db.prepare('SELECT MAX(last_ping) AS t FROM alerts_subs WHERE guild_id = ? AND role_id = ?').get(sub.guild_id, sub.role_id).t : 0;
  const may = ping && sub.role_id && now - last > ctx.config.ping_cooldown_hours * 3_600_000;
  if (may) payload = { ...payload, content: `${sub.role_id === sub.guild_id ? '@everyone' : `<@&${sub.role_id}>`} ${payload.content}`, allowedMentions: sub.role_id === sub.guild_id ? { parse: ['everyone'] } : { roles: [sub.role_id] } };
  try { const m = await ch.send(payload); if (may) ctx.db.prepare('UPDATE alerts_subs SET last_ping = ? WHERE id = ?').run(now, sub.id); return m; } catch (e) { ctx.log.warn(`alert: ${e.message}`); return null; }
}
const liveNow = (ctx, g, mainOnly = false) => ctx.db.prepare(`SELECT t.*, s.platform, s.name, s.main, s.channel_id FROM alerts_streams t JOIN alerts_subs s ON s.id = t.sub_id WHERE s.guild_id = ? AND t.ended IS NULL ${mainOnly ? 'AND s.main = 1' : ''} ORDER BY t.started`).all(g);
/** stream.live {guildId, live}: only for the server's own streamer, once at the first platform and once after the last one. */
function shield(ctx, g) {
  const live = liveNow(ctx, g, true).length > 0, s = S(ctx);
  if (Boolean(s.live.get(g)) === live) return;
  s.live.set(g, live);
  ctx.bus.emit('stream.live', { guildId: g, live });
}

export async function goLive(ctx, sub, s, now = Date.now()) {
  // a short break of the connection is the same stream, also when the platform gives it a new id
  const old = ctx.db.prepare('SELECT * FROM alerts_streams WHERE sub_id = ? AND (stream_id = ? OR ended IS NULL OR ended > ?) ORDER BY started DESC').get(sub.id, s.id, now - ctx.config.same_stream_minutes * 60_000);
  if (old) { ctx.db.prepare('UPDATE alerts_streams SET ended = NULL, last_seen = ?, stream_id = ? WHERE id = ?').run(now, s.id, old.id); sample(ctx, old.id, s, now); shield(ctx, sub.guild_id); return old.id; }
  const id = ctx.db.prepare('INSERT INTO alerts_streams (sub_id, stream_id, title, url, started, last_seen) VALUES (?,?,?,?,?,?)').run(sub.id, s.id, s.title ?? null, s.url, s.started || now, now).lastInsertRowid;
  sample(ctx, id, s, now);
  shield(ctx, sub.guild_id);
  const t = L(ctx, sub.guild_id), e = new EmbedBuilder().setColor(COLOR[sub.platform] ?? COLOR.other).setTitle((s.title || t(`${sub.name} لايف`, `${sub.name} is live`)).slice(0, 250)).setURL(s.url).setAuthor({ name: `${sub.name} · ${ICON[sub.platform] ?? ICON.other}` }).setTimestamp(s.started || now);
  if (s.game) e.addFields({ name: t('اللعبة', 'Game'), value: esc(s.game), inline: true });
  if (s.thumb) e.setImage(`${s.thumb}${s.thumb.includes('?') ? '&' : '?'}t=${now}`);
  const m = await send(ctx, sub, { content: t(`🔴 **${esc(sub.name)}** لايف دلوقتي! تعالوا 👇`, `🔴 **${esc(sub.name)}** is live now! Come over 👇`), embeds: [e], components: [link(s.url, t('اتفرج', 'Watch'))] }, { ping: true, now });
  if (m) ctx.db.prepare('UPDATE alerts_streams SET message_id = ? WHERE id = ?').run(m.id, id);
  return id;
}
function sample(ctx, id, s, now) {
  const r = ctx.db.prepare('SELECT * FROM alerts_streams WHERE id = ?').get(id), games = JSON.parse(r.games), v = Number(s.viewers) || 0;
  if (s.game && !games.includes(s.game) && games.length < 20) games.push(s.game);
  ctx.db.prepare('UPDATE alerts_streams SET last_seen = ?, title = COALESCE(?, title), peak = MAX(peak, ?), sum = sum + ?, samples = samples + ?, games = ? WHERE id = ?').run(now, s.title || null, v, v, s.viewers === undefined ? 0 : 1, JSON.stringify(games), id);
}
export async function goOffline(ctx, sub, row, ended) {
  ctx.db.prepare('UPDATE alerts_streams SET ended = ? WHERE id = ?').run(ended, row.id);
  shield(ctx, sub.guild_id);
  // the summary waits, so a reconnect does not make two of them
  S(ctx).summaries.set(row.id, { sub, due: ended + ctx.config.same_stream_minutes * 60_000 });
}
async function summary(ctx, sub, id) {
  const r = ctx.db.prepare('SELECT * FROM alerts_streams WHERE id = ?').get(id);
  if (!r || r.ended === null) return;
  const t = L(ctx, sub.guild_id), games = JSON.parse(r.games), clips = await S(ctx).markers.count(r.started, r.ended, sub.guild_id).catch(() => 0);
  const f = [[t('المدة', 'Length'), span(r.ended - r.started, ctx.langOf(sub.guild_id) === 'en')]];
  if (r.samples && r.peak) f.push([t('أعلى مشاهدة', 'Peak viewers'), String(r.peak)], [t('المتوسط', 'Average'), String(Math.round(r.sum / r.samples))]);
  if (games.length) f.push([t('لعبنا', 'Games'), esc(games.join('، '))]);
  if (clips) f.push([t('لحظات متعلمة', 'Marked moments'), String(clips)]);
  const e = new EmbedBuilder().setColor(COLOR[sub.platform] ?? COLOR.other).setAuthor({ name: `${sub.name} · ${ICON[sub.platform] ?? ICON.other}` }).setTitle(t('ملخص الستريم', 'Stream summary')).setDescription(r.title ? esc(r.title) : null).addFields(f.map(([name, value]) => ({ name, value, inline: true }))).setTimestamp(r.ended);
  await send(ctx, sub, { content: t('الستريم خلص، شكرا للي نور 💚', 'The stream is over, thanks for coming 💚'), embeds: [e] });
  const old = r.message_id && ctx.client.channels.cache.get(sub.channel_id)?.messages;
  if (old) { const m = await old.fetch(r.message_id).catch(() => null); await m?.edit({ content: t(`⚫ **${esc(sub.name)}** كان لايف ${span(r.ended - r.started)}.`, `⚫ **${esc(sub.name)}** was live for ${span(r.ended - r.started, true)}.`), components: [] }).catch(() => {}); }
}

// ---------- checking ----------
const subs = (ctx, platform) => ctx.db.prepare('SELECT * FROM alerts_subs WHERE platform = ?').all(platform);
const open = (ctx, sub) => ctx.db.prepare('SELECT * FROM alerts_streams WHERE sub_id = ? AND ended IS NULL ORDER BY started DESC').get(sub.id);
export async function checkTwitch(ctx, now = Date.now()) {
  const l = subs(ctx, 'twitch');
  if (!l.length || !ctx.env.TWITCH_CLIENT_ID || !ctx.env.TWITCH_CLIENT_SECRET) return;
  const live = await X.twitchLive([...new Set(l.map((s) => s.account_id))], ctx.env);
  for (const sub of l) {
    const s = live.get(sub.account_id), row = open(ctx, sub);
    if (s && row) { sample(ctx, row.id, s, now); if (row.stream_id !== s.id) ctx.db.prepare('UPDATE alerts_streams SET stream_id = ? WHERE id = ?').run(s.id, row.id); } else if (s) await goLive(ctx, sub, s, now);
    else if (row && now - row.last_seen > ctx.config.offline_minutes * 60_000) await goOffline(ctx, sub, row, row.last_seen);
  }
}
export async function checkYoutube(ctx, now = Date.now()) {
  const l = subs(ctx, 'youtube'), key = ctx.env.YOUTUBE_API_KEY, db = ctx.db;
  for (const id of new Set(l.map((s) => s.account_id))) {
    let feed;
    try { feed = await X.youtubeFeed(id); } catch (e) { ctx.log.warn(`youtube feed: ${e.message}`); continue; }
    const mine = l.filter((s) => s.account_id === id), known = new Map();
    for (const sub of mine) for (const r of db.prepare('SELECT * FROM alerts_seen WHERE sub_id = ?').all(sub.id)) known.set(`${sub.id}:${r.video_id}`, r.state);
    // ask the API only about new ones and about those that can still change
    const ask = feed.items.filter((v) => mine.some((s) => ['upcoming', 'live', undefined].includes(known.get(`${s.id}:${v.id}`)))).map((v) => v.id);
    let info = new Map();
    if (key && ask.length) { try { info = await X.youtubeVideos(ask, key); } catch (e) { ctx.log.warn(`youtube api: ${e.message}`); if (e.status !== 400) continue; } }
    for (const sub of mine) {
      const first = !db.prepare('SELECT 1 FROM alerts_seen WHERE sub_id = ?').get(sub.id);
      for (const v of [...feed.items].reverse()) {
        const was = known.get(`${sub.id}:${v.id}`), i = info.get(v.id), state = i?.state ?? (key ? was ?? 'video' : 'video');
        if (was === state && state !== 'live') continue;
        const row = open(ctx, sub);
        if (state === 'live') { if (row?.stream_id === v.id) sample(ctx, row.id, i, now); else await goLive(ctx, sub, i, now); } else if (state === 'ended' && row?.stream_id === v.id) await goOffline(ctx, sub, row, i.ended ?? now);
        else if (state === 'video' && !was && !first && sub.videos && now - v.at < 2 * 86_400_000) {
          const t = L(ctx, sub.guild_id);
          await send(ctx, sub, { content: `${t(`🎬 فيديو جديد من **${esc(sub.name)}**!`, `🎬 New video from **${esc(sub.name)}**!`)}\n${v.url}` }, { ping: true, now });
        }
        db.prepare('INSERT INTO alerts_seen VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET state = excluded.state, at = excluded.at').run(sub.id, v.id, state, now);
      }
      if (first && !feed.items.length) db.prepare("INSERT OR IGNORE INTO alerts_seen VALUES (?, '-', 'video', ?)").run(sub.id, now);
    }
  }
  // YouTube allows data from its API to be kept for 30 days; the ids that are still in the feed are written again
  db.prepare("DELETE FROM alerts_seen WHERE at < ? AND video_id != '-' AND state != 'live'").run(now - 30 * 86_400_000);
}
export async function flushSummaries(ctx, now = Date.now()) {
  const s = S(ctx);
  for (const [id, x] of s.summaries) if (x.due <= now) { s.summaries.delete(id); await summary(ctx, x.sub, id); }
}

// ---------- actions ----------
const str = (maxLength) => ({ type: 'string', minLength: 1, maxLength });
const act = (name, description, properties, run, level = 'mod', required = []) => ({ name: `alerts.${name}`, description, level, danger: 'none', args: { type: 'object', properties, required }, run });
const isLink = (x) => { try { return ['https:', 'http:'].includes(new URL(x).protocol); } catch { return false; } };
const manualSub = (ctx, guild, platform) => ctx.db.prepare('SELECT * FROM alerts_subs WHERE guild_id = ? AND platform = ?').get(guild.id, platform);

const actions = [
  act('add', 'Watch a Twitch, YouTube or TikTok account and post alerts in this text channel. main = this is the streamer of this server', { platform: { type: 'string', enum: ['twitch', 'youtube', 'tiktok'] }, account: str(200), channel_id: { type: 'string', pattern: '^\\d{15,21}$' }, role_id: { type: 'string', pattern: '^\\d{15,21}$' }, videos: { type: 'boolean' }, main: { type: 'boolean' } }, async (a, { guild, channel }, ctx) => {
    const target = guild.channels.cache.get(a.channel_id ?? channel?.id);
    if (!target?.isTextBased()) return NO('اختار روم كتابي من السيرفر.', 'Choose a text channel of this server.', 'bad_args');
    if (a.role_id && a.role_id !== guild.id && !guild.roles.cache.get(a.role_id)) return NO('الرول دي مش في السيرفر.', 'That role is not in this server.', 'bad_args');
    const raw = a.account.trim(); let acc;
    try {
      if (a.platform === 'twitch') { if (!ctx.env.TWITCH_CLIENT_ID || !ctx.env.TWITCH_CLIENT_SECRET) return NO('تويتش محتاج TWITCH_CLIENT_ID و TWITCH_CLIENT_SECRET في ملف ‎.env. لحد وقتها استعمل `/live`.', 'Twitch needs TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in .env. Use `/live` until then.', 'no_key'); acc = await X.twitchUser(/([A-Za-z0-9_]{3,25})\/?$/.exec(raw)?.[1]?.toLowerCase() ?? '-', ctx.env); } else if (a.platform === 'youtube') {
        acc = await X.youtubeChannel(raw, ctx.env);
        if (!acc && !ctx.env.YOUTUBE_API_KEY) return NO('من غير YOUTUBE_API_KEY محتاج رقم القناة اللي بيبدأ بـ UC (يوتيوب: الإعدادات، إعدادات متقدمة).', 'Without YOUTUBE_API_KEY I need the channel id that starts with UC (YouTube: Settings, Advanced settings).', 'no_key');
      } else { const h = /@?([\w.]{2,24})\/?$/.exec(raw)?.[1]; acc = h ? { id: h.toLowerCase(), handle: `@${h}`, name: h } : null; }
    } catch (e) { ctx.log.warn(`alerts add: ${e.message}`); return NO('الموقع مردش، جرب تاني.', 'The site did not answer, try again.', 'net'); }
    if (!acc) return NO('مش لاقي الحساب ده.', 'I cannot find that account.', 'missing');
    const main = a.main ?? !ctx.db.prepare('SELECT 1 FROM alerts_subs WHERE guild_id = ?').get(guild.id);
    ctx.db.prepare('INSERT INTO alerts_subs (guild_id, platform, account_id, handle, name, channel_id, role_id, videos, main) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT (guild_id, platform, account_id) DO UPDATE SET name = excluded.name, channel_id = excluded.channel_id, role_id = excluded.role_id, videos = excluded.videos, main = excluded.main')
      .run(guild.id, a.platform, acc.id, acc.handle, acc.name.slice(0, 80), target.id, a.role_id ?? null, a.videos === false ? 0 : 1, main ? 1 : 0);
    if (a.platform === 'tiktok') return R(`حفظت **${esc(acc.name)}**. تيك توك مالوش طريقة رسمية أعرف بيها اللايف، فاكتب \`/live start\` لما تبدأ.`, `Saved **${esc(acc.name)}**. TikTok has no official way to see a live, so use \`/live start\` when you begin.`);
    const note = a.platform === 'youtube' && !ctx.env.YOUTUBE_API_KEY ? [' من غير مفتاح يوتيوب هعرف الفيديوهات الجديدة بس، مش اللايف.', ' Without the YouTube key I see new videos only, not lives.'] : ['', ''];
    return R(`متابع **${esc(acc.name)}** في <#${target.id}>.${note[0]}`, `Watching **${esc(acc.name)}** in <#${target.id}>.${note[1]}`);
  }, 'mod', ['platform', 'account']),
  act('list', 'List the watched accounts', {}, async (_a, { guild }, ctx) => { const l = ctx.db.prepare('SELECT * FROM alerts_subs WHERE guild_id = ?').all(guild.id), x = l.map((s) => `\`#${s.id}\` ${ICON[s.platform]} **${esc(s.name)}** <#${s.channel_id}>${s.role_id ? ` · <@&${s.role_id}>` : ''}${s.main ? ' · ⭐' : ''}`).join('\n'); return l.length ? R(x, x) : NO('مش متابع حد لسه. ابدأ بـ `/alerts add`.', 'Not watching anybody yet. Start with `/alerts add`.', 'missing'); }),
  act('remove', 'Stop watching an account by its number', { id: { type: 'integer', minimum: 1 } }, async ({ id }, { guild }, ctx) => { const n = ctx.db.prepare('DELETE FROM alerts_subs WHERE id = ? AND guild_id = ?').run(id, guild.id).changes; shield(ctx, guild.id); return n ? R('وقفت متابعته.', 'Removed.') : NO('مفيش رقم كده.', 'No such number.', 'missing'); }, 'mod', ['id']),
  act('live_start', 'Announce by hand that the streamer is live (for TikTok or any other site)', { platform: { type: 'string', enum: ['tiktok', 'youtube', 'twitch', 'other'] }, link: str(300), title: str(200) }, async (a, { guild, channel, member }, ctx) => {
    const platform = a.platform ?? 'tiktok';
    let sub = manualSub(ctx, guild, platform);
    const url = a.link ?? (sub && platform === 'tiktok' ? `https://www.tiktok.com/${sub.handle}/live` : sub && platform === 'twitch' ? `https://www.twitch.tv/${sub.handle}` : null);
    if (!url || !isLink(url)) return NO('حط لينك اللايف، أو احفظ الحساب بـ `/alerts add`.', 'Give the link, or save the account with `/alerts add`.', 'bad_args');
    if (!sub) { // announced without a saved account: where the main account posts, else here
      const m = ctx.db.prepare('SELECT * FROM alerts_subs WHERE guild_id = ? AND main = 1').get(guild.id);
      ctx.db.prepare('INSERT INTO alerts_subs (guild_id, platform, account_id, handle, name, channel_id, role_id, main) VALUES (?,?,?,?,?,?,?,1)').run(guild.id, platform, 'manual', 'manual', m?.name ?? guild.members.cache.get(guild.ownerId)?.displayName ?? member.displayName, m?.channel_id ?? channel.id, m?.role_id ?? null);
      sub = manualSub(ctx, guild, platform);
    }
    if (open(ctx, sub)) return NO('الإعلان نازل أصلا.', 'It is already announced.', 'exists');
    const now = Date.now();
    await goLive(ctx, sub, { id: `manual-${now}`, title: a.title ?? null, url, started: now }, now);
    return R('نزلت الإعلان 🔴 متنساش `/live end` في الآخر.', 'Announced 🔴 Remember `/live end` at the end.');
  }),
  act('live_end', 'Say by hand that the stream is over; posts the summary', {}, async (_a, { guild }, ctx) => {
    const l = liveNow(ctx, guild.id).filter((r) => r.stream_id.startsWith('manual-')), now = Date.now();
    if (!l.length) return NO('مفيش لايف متعلن بالإيد.', 'No live was announced by hand.', 'missing');
    for (const r of l) { const sub = ctx.db.prepare('SELECT * FROM alerts_subs WHERE id = ?').get(r.sub_id); await goOffline(ctx, sub, r, now); S(ctx).summaries.delete(r.id); await summary(ctx, sub, r.id); }
    return R('تمام، قفلته ونزلت الملخص.', 'Closed, and the summary is posted.');
  }),
  act('status', 'Who is live now', {}, async (_a, { guild }, ctx) => { const l = liveNow(ctx, guild.id), f = (en) => l.map((r) => `🔴 **${esc(r.name)}** ${ICON[r.platform]} · ${span(Date.now() - r.started, en)}\n${r.url}`).join('\n'); return l.length ? R(f(false), f(true)) : R('محدش لايف دلوقتي.', 'Nobody is live now.'); }, 'everyone'),
  act('clip', 'Mark this moment for editing later, with a note. back = how many seconds ago it happened', { note: { type: 'string', maxLength: 300 }, back: { type: 'integer', minimum: 0, maximum: 3600 } }, async ({ note, back = 0 }, { member, guild }, ctx) => {
    const at = Date.now(), live = liveNow(ctx, guild.id, true)[0] ?? null;
    const m = await S(ctx).markers.add({ at, note, member, guildId: guild.id, back, stream: live && { platform: live.platform, id: live.stream_id, title: live.title, started: live.started } });
    const w = live ? [` عند ${hms(m.stream_offset_ms)} من اللايف`, ` at ${hms(m.stream_offset_ms)} of the live`] : ['', ''];
    return R(`✂️ علمت اللحظة #${m.id}${w[0]}${note ? `: ${esc(note)}` : ''}.`, `✂️ Marked #${m.id}${w[1]}${note ? `: ${esc(note)}` : ''}.`, { marker: m });
  }, 'everyone'),
  act('clips', 'List the marked moments of a day (YYYY-MM-DD, default today)', { date: { type: 'string', pattern: '^\\d{4}-\\d\\d-\\d\\d$' } }, async ({ date }, { guild }, ctx) => {
    const { markers } = S(ctx), day = date ?? dayOf(Date.now(), markers.tz), l = (await markers.read(day)).markers.filter((m) => m.guild_id === guild.id);
    if (!l.length) return NO('مفيش لحظات متعلمة في اليوم ده.', 'No marked moments on that day.', 'missing');
    const x = `**${day}**\n${l.map((m) => `\`#${m.id}\` ${m.stream_offset_ms !== undefined ? `\`${hms(m.stream_offset_ms)}\` ` : ''}<t:${Math.floor(m.utc_ms / 1000)}:T> ${esc(m.note) || '·'} (${esc(m.by)})`).join('\n')}`.slice(0, 1900);
    return R(x, x, { markers: l });
  }),
  act('clip_delete', 'Delete a marked moment of a day by its number', { id: { type: 'integer', minimum: 1 }, date: { type: 'string', pattern: '^\\d{4}-\\d\\d-\\d\\d$' } }, async ({ id, date }, { guild }, ctx) => { const { markers } = S(ctx); return (await markers.remove(date ?? dayOf(Date.now(), markers.tz), id, guild.id)) ? R('مسحتها.', 'Deleted.') : NO('مفيش رقم كده.', 'No such number.', 'missing'); }, 'mod', ['id']),
];

const o = (n, d, req = false) => (x) => x.setName(n).setDescription(d).setRequired(req);
const cAlerts = new SlashCommandBuilder().setName('alerts').setDescription('إشعارات اللايف والفيديوهات · Live and video alerts')
  .addSubcommand((s) => s.setName('add').setDescription('تابع حساب · Watch an account')
    .addStringOption((x) => o('platform', 'الموقع · site', true)(x).addChoices({ name: 'Twitch', value: 'twitch' }, { name: 'YouTube', value: 'youtube' }, { name: 'TikTok (/live)', value: 'tiktok' }))
    .addStringOption(o('account', 'اسم الحساب أو اللينك · name or link', true)).addChannelOption((x) => o('channel', 'فين؟ · where', false)(x).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addRoleOption(o('role', 'رول تتمنشن · role to ping')).addBooleanOption(o('videos', 'فيديوهات جديدة كمان؟ · new videos too')).addBooleanOption(o('main', 'ده ستريمر السيرفر · this is our streamer')))
  .addSubcommand((s) => s.setName('list').setDescription('المتابعين · List'))
  .addSubcommand((s) => s.setName('remove').setDescription('وقف متابعة · Remove').addIntegerOption(o('id', 'الرقم · number', true)));
const cLive = new SlashCommandBuilder().setName('live').setDescription('اللايف · Live')
  .addSubcommand((s) => s.setName('start').setDescription('أعلن إني لايف (تيك توك أو غيره) · Announce a live').addStringOption((x) => o('platform', 'الموقع · site')(x).addChoices({ name: 'TikTok', value: 'tiktok' }, { name: 'YouTube', value: 'youtube' }, { name: 'Twitch', value: 'twitch' }, { name: 'غيره · other', value: 'other' })).addStringOption(o('link', 'اللينك · link')).addStringOption(o('title', 'العنوان · title')))
  .addSubcommand((s) => s.setName('end').setDescription('خلصت + الملخص · End and summary'))
  .addSubcommand((s) => s.setName('status').setDescription('مين لايف؟ · Who is live'));
const cClip = new SlashCommandBuilder().setName('clip').setDescription('علم اللحظة دي للمونتاج · Mark this moment')
  .addStringOption((x) => o('note', 'حصل إيه؟ · note')(x).setMaxLength(300)).addIntegerOption((x) => o('back', 'من كام ثانية؟ · seconds ago')(x).setMinValue(0).setMaxValue(3600));
const cClips = new SlashCommandBuilder().setName('clips').setDescription('اللحظات المتعلمة · Marked moments')
  .addSubcommand((s) => s.setName('list').setDescription('لحظات يوم · Moments of a day').addStringOption(o('date', 'YYYY-MM-DD')))
  .addSubcommand((s) => s.setName('export').setDescription('ملف للمونتاج · File for editing').addStringOption(o('date', 'YYYY-MM-DD')))
  .addSubcommand((s) => s.setName('delete').setDescription('امسح لحظة · Delete one').addIntegerOption(o('id', 'الرقم · number', true)).addStringOption(o('date', 'YYYY-MM-DD')));
const flow = async (i, ctx, name, args, ephemeral = true) => ctx.actions.slash(i, `alerts.${name}`, Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null && v !== undefined)), { ephemeral });

export default {
  name: 'alerts', intents: [I.Guilds], permissions: [P.SendMessages, P.EmbedLinks, P.MentionEveryone], env: ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET', 'YOUTUBE_API_KEY'],
  defaults: { twitch_seconds: 60, youtube_seconds: 300, offline_minutes: 3, same_stream_minutes: 10, ping_cooldown_hours: 4, time_zone: 'Asia/Riyadh' },
  status: (ctx) => `Twitch ${ctx.env.TWITCH_CLIENT_ID && ctx.env.TWITCH_CLIENT_SECRET ? '✓' : 'ناقص مفتاحين'} · YouTube ${ctx.env.YOUTUBE_API_KEY ? '✓' : 'فيديوهات بس (ناقص YOUTUBE_API_KEY)'} · TikTok بالإيد`,
  actions,
  commands: [
    { data: cAlerts, level: 'mod', run: (i, ctx) => flow(i, ctx, i.options.getSubcommand(), { platform: i.options.getString('platform'), account: i.options.getString('account'), channel_id: i.options.getChannel('channel')?.id, role_id: i.options.getRole('role')?.id, videos: i.options.getBoolean('videos'), main: i.options.getBoolean('main'), id: i.options.getInteger('id') }) },
    { data: cLive, level: 'everyone', run: (i, ctx) => { const n = i.options.getSubcommand(); return flow(i, ctx, { start: 'live_start', end: 'live_end', status: 'status' }[n], { platform: i.options.getString('platform'), link: i.options.getString('link'), title: i.options.getString('title') }); } },
    { data: cClip, level: 'everyone', run: (i, ctx) => flow(i, ctx, 'clip', { note: i.options.getString('note'), back: i.options.getInteger('back') }) },
    {
      data: cClips, level: 'mod',
      async run(i, ctx) {
        const n = i.options.getSubcommand(), date = i.options.getString('date') ?? undefined;
        if (n !== 'export') return flow(i, ctx, n === 'delete' ? 'clip_delete' : 'clips', { date, id: i.options.getInteger('id') });
        await i.deferReply({ flags: 64 });
        const r = await ctx.actions.invoke('alerts.clips', date ? { date } : {}, { member: i.member, guild: i.guild, channel: i.channel, interaction: i });
        if (!r.ok) return i.editReply({ content: i.locale === 'en' ? r.say_en : r.say_ar });
        const day = date ?? dayOf(Date.now(), S(ctx).markers.tz);
        return i.editReply({ content: `✂️ ${r.markers.length}`, files: [new AttachmentBuilder(Buffer.from(JSON.stringify({ version: 1, date: day, time_zone: S(ctx).markers.tz, markers: r.markers }, null, 1)), { name: `${day}.json` })] });
      },
    },
  ],
  async init(ctx) {
    ctx.db.migrate('alerts', MIGRATIONS);
    const c = ctx.config;
    const s = { live: new Map(), summaries: new Map(), timers: [], markers: new Markers(path.join(ctx.appConfig.data_dir, 'markers'), c.time_zone) };
    st.set(ctx.db, s);
    // a stream that ended just before a restart still gets its summary
    for (const r of ctx.db.prepare('SELECT * FROM alerts_streams WHERE ended > ?').all(Date.now() - c.same_stream_minutes * 60_000)) s.summaries.set(r.id, { sub: ctx.db.prepare('SELECT * FROM alerts_subs WHERE id = ?').get(r.sub_id), due: r.ended + c.same_stream_minutes * 60_000 });
    s.every = (sec, fn) => { // never two runs at once; waits longer after errors
      let bad = 0, stopped = false, t;
      const go = async () => { try { await fn(); bad = 0; } catch (e) { bad = Math.max(e.retryAfter ? Math.ceil(e.retryAfter / sec) : 0, Math.min(bad + 1, 10)); ctx.log.warn(`alerts: ${e.message}`); } if (!stopped) { t = setTimeout(go, sec * 1000 * (1 + bad)); t.unref(); } };
      t = setTimeout(go, 2000); t.unref();
      s.timers.push(() => { stopped = true; clearTimeout(t); });
    };
  },
  events: {
    clientReady(ctx) {
      const s = S(ctx), c = ctx.config;
      for (const g of ctx.client.guilds.cache.keys()) shield(ctx, g);
      s.every(Math.max(30, c.twitch_seconds), () => checkTwitch(ctx));
      s.every(Math.max(120, c.youtube_seconds), () => checkYoutube(ctx));
      s.every(30, () => flushSummaries(ctx));
    },
  },
  async stop(ctx) { S(ctx)?.timers.forEach((f) => f()); },
  async forget(userId, ctx) { await S(ctx)?.markers.forget(userId); },
};
