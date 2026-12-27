// Soundboard: the server's own inside-joke sounds with Arabic names, tags, favourites, a button panel and an entrance sound per person.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, GatewayIntentBits as I, PermissionFlagsBits as P, SlashCommandBuilder, escapeMarkdown } from 'discord.js';
import { makeSfx, openPcm, probe } from '../music/lib/audio.js';
import { openUrl, readAll } from '../music/lib/net.js';
import { coverage, norm, parseTime } from '../music/lib/text.js';

export const deps = { open: openUrl, openPcm };
const OWNER = 'soundboard';
const MIGRATIONS = [`
CREATE TABLE soundboard_sounds (id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '', emoji TEXT, file TEXT NOT NULL, original TEXT, duration REAL NOT NULL, volume INTEGER NOT NULL DEFAULT 100, added_by TEXT, added_at INTEGER NOT NULL, plays INTEGER NOT NULL DEFAULT 0, native_id TEXT, UNIQUE (guild_id, key));
CREATE TABLE soundboard_favs (sound_id INTEGER NOT NULL REFERENCES soundboard_sounds(id) ON DELETE CASCADE, user_id TEXT NOT NULL, PRIMARY KEY (sound_id, user_id));
CREATE TABLE soundboard_entrance (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, sound_id INTEGER NOT NULL REFERENCES soundboard_sounds(id) ON DELETE CASCADE, PRIMARY KEY (guild_id, user_id));
`];
const states = new WeakMap();
const S = (ctx) => states.get(ctx.db);
const R = (say_ar, say_en, more = {}) => ({ ok: true, say_ar, say_en, ...more });
const NO = (say_ar, say_en, code = 'no', more = {}) => ({ ok: false, code, say_ar, say_en, ...more });
const esc = (s) => escapeMarkdown(String(s ?? '')).slice(0, 120);
const PAGE = 20;
const CDN = /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//;

const all = (ctx, g, { fav, tag } = {}) => {
  let l = ctx.db.prepare('SELECT * FROM soundboard_sounds WHERE guild_id = ? ORDER BY plays DESC, name').all(g);
  if (tag) l = l.filter((s) => s.tags.split(',').some((t) => norm(t) === norm(tag)));
  if (fav) { const f = new Set(ctx.db.prepare('SELECT sound_id FROM soundboard_favs WHERE user_id = ?').all(fav).map((x) => x.sound_id)); l = l.filter((s) => f.has(s.id)); }
  return l;
};
/** By name, also in Franco or with a small mistake; a tag works as well. */
export function find(ctx, g, q) {
  const l = all(ctx, g), k = norm(q);
  if (!k) return null;
  return l.find((s) => s.key === k) ?? l.map((s) => ({ s, c: Math.max(Math.min(coverage(q, s.name), coverage(s.name, q)), coverage(q, `${s.name} ${s.tags}`) * 0.9) })).filter((x) => x.c >= 0.7).sort((a, b) => b.c - a.c)[0]?.s ?? null;
}
const settings = (ctx, g) => ({ cooldown: ctx.config.cooldown_seconds, entrance: true, ...ctx.db.kv('soundboard').get(`settings:${g}`, {}) });

async function playSound(ctx, { member, guild, sound }) {
  const room = member.voice?.channel;
  if (!room) return NO('ادخل روم صوتي الأول.', 'Join a voice channel first.', 'no_voice');
  const boss = ctx.can(member, 'mod'), s = S(ctx), key = `${guild.id}:${member.id}`, left = (s.cool.get(key) ?? 0) - Date.now();
  if (!boss && left > 0) return NO(`استنى ${Math.ceil(left / 1000)} ثانية 😅`, `Wait ${Math.ceil(left / 1000)} seconds.`, 'cooldown');
  const cur = ctx.voice.current(guild.id);
  if (cur && cur.channelId !== room.id) return NO('أنا في روم تانية دلوقتي.', 'I am in another channel right now.', 'busy');
  if (!cur) {
    const perm = room.permissionsFor(guild.members.me);
    if (!perm?.has(P.Connect) || !perm.has(P.Speak)) return NO('مش مسموحلي أدخل أو أتكلم في الروم دي.', 'I may not connect or speak in that channel.', 'no_permission');
    try { await ctx.voice.join(room, OWNER); } catch { return NO('مقدرتش أدخل الروم.', 'I could not join the channel.', 'busy'); }
  }
  start(ctx, guild.id, sound);
  s.cool.set(key, Date.now() + settings(ctx, guild.id).cooldown * 1000);
  if (s.cool.size > 2000) for (const [k, v] of s.cool) if (v < Date.now()) s.cool.delete(k);
  return R(`🔊 ${esc(sound.name)}`, `🔊 ${esc(sound.name)}`);
}
function start(ctx, guildId, sound) {
  const src = deps.openPcm({ file: sound.file });
  const h = ctx.voice.play(guildId, src.stream, { kind: 'sfx', type: 'raw', volume: (sound.volume / 100) * (ctx.config.volume / 100) });
  h.on('end', () => src.kill());
  ctx.db.prepare('UPDATE soundboard_sounds SET plays = plays + 1 WHERE id = ?').run(sound.id);
  leaveLater(ctx, guildId);
}
/** Jarvis came only for sounds: it leaves after some quiet minutes. */
function leaveLater(ctx, guildId) {
  const s = S(ctx);
  clearTimeout(s.leave.get(guildId));
  const t = setTimeout(() => { s.leave.delete(guildId); ctx.voice.leave(guildId, OWNER); }, ctx.config.leave_minutes * 60_000);
  t.unref?.(); s.leave.set(guildId, t);
}

const cleanName = (n) => String(n ?? '').replace(/[@`*_~|<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 32);
const cleanTags = (t) => [...new Set(String(t ?? '').split(/[,،\s#]+/).map((x) => x.trim().slice(0, 20)).filter(Boolean))].slice(0, 8).join(',');
async function addSound(ctx, { guild, member, file, name, from, to, tags, emoji }) {
  const c = ctx.config, nm = cleanName(name), key = norm(nm);
  if (!key) return NO('اكتب اسم للصوت.', 'Give the sound a name.', 'bad_args');
  if (ctx.db.prepare('SELECT 1 FROM soundboard_sounds WHERE guild_id = ? AND key = ?').get(guild.id, key)) return NO('فيه صوت بالاسم ده.', 'There is already a sound with that name.', 'exists');
  if (all(ctx, guild.id).length >= c.max_sounds) return NO('السوندبورد مليان.', 'The soundboard is full.', 'full');
  if (!CDN.test(file.url) || file.size > c.max_file_mb * 1048576) return NO(`ابعت ملف صوت أصغر من ${c.max_file_mb} ميجا.`, `Send a sound file under ${c.max_file_mb} MB.`, 'bad_file');
  const a = from ? parseTime(from) : 0, z = to ? parseTime(to) : null;
  if (a === null || (to && z === null) || (z !== null && z <= a)) return NO('الوقت مش مظبوط. مثال: 0:03 و 0:07', 'The times are wrong. Example: 0:03 and 0:07', 'bad_args');
  const dir = path.join(S(ctx).dir, guild.id), id = randomBytes(6).toString('hex'), original = path.join(dir, `${id}.src`), out = path.join(dir, `${id}.ogg`);
  await fsp.mkdir(dir, { recursive: true });
  try {
    const { res } = await deps.open(file.url);
    await fsp.writeFile(original, await readAll(res, c.max_file_mb * 1048576));
    const info = await probe(original);
    if (info.duration && a >= info.duration) throw Object.assign(new Error('start after the end'), { code: 'LATE' });
    await makeSfx(original, out, { start: a, end: z, maxSec: c.max_seconds });
    const { duration } = await probe(out);
    ctx.db.prepare('INSERT INTO soundboard_sounds (guild_id, key, name, tags, emoji, file, original, duration, added_by, added_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(guild.id, key, nm, cleanTags(tags), cleanEmoji(emoji), out, original, duration, member.id, Date.now());
    return R(`ضفت **${esc(nm)}** (${duration.toFixed(1)} ثانية).`, `Added **${esc(nm)}** (${duration.toFixed(1)} s).`);
  } catch (e) {
    await fsp.rm(original, { force: true }); await fsp.rm(out, { force: true });
    ctx.log.warn(`sound: ${e.message}`);
    return e.code === 'LATE' ? NO('وقت البداية بعد نهاية الملف.', 'The start is after the end of the file.', 'bad_args') : NO('مقدرتش أقرا الملف ده كصوت.', 'I could not read that file as sound.', 'bad_file');
  }
}
const cleanEmoji = (e) => { const x = String(e ?? '').trim(); return /^<a?:\w{2,32}:\d{15,21}>$/.test(x) || /^\p{Extended_Pictographic}[\p{Extended_Pictographic}\u200d\ufe0f\p{Emoji_Modifier}]{0,8}$/u.test(x) ? x : null; };

export function panelView(ctx, g, { page = 0, fav = null } = {}) {
  const l = all(ctx, g, { fav }), pages = Math.max(1, Math.ceil(l.length / PAGE)), at = Math.min(Math.max(0, page), pages - 1), rows = [], en = ctx.langOf(g, fav) === 'en';
  const slice = l.slice(at * PAGE, (at + 1) * PAGE);
  for (let i = 0; i < slice.length; i += 5) rows.push(new ActionRowBuilder().addComponents(slice.slice(i, i + 5).map((s) => { const b = new ButtonBuilder().setCustomId(`soundboard:p:${s.id}`).setLabel(s.name.slice(0, 40)).setStyle(ButtonStyle.Secondary); if (s.emoji) b.setEmoji(s.emoji); return b; })));
  const k = fav ? 'f' : 'a', nav = new ActionRowBuilder();
  if (pages > 1) nav.addComponents(new ButtonBuilder().setCustomId(`soundboard:page:${k}:${at - 1}`).setLabel('◀️').setStyle(ButtonStyle.Primary).setDisabled(at === 0), new ButtonBuilder().setCustomId(`soundboard:page:${k}:${at + 1}`).setLabel('▶️').setStyle(ButtonStyle.Primary).setDisabled(at === pages - 1));
  if (!fav) nav.addComponents(new ButtonBuilder().setCustomId('soundboard:mine').setLabel(en ? '⭐ My favourites' : '⭐ المفضلة بتاعتي').setStyle(ButtonStyle.Success), new ButtonBuilder().setCustomId('soundboard:random').setLabel('🎲').setStyle(ButtonStyle.Success));
  if (nav.components.length) rows.push(nav);
  const content = l.length ? (en ? `🎛️ **Sounds** · ${l.length} · page ${at + 1}/${pages}` : `🎛️ **الأصوات** · ${l.length} · صفحة ${at + 1}/${pages}`) : fav ? (en ? 'No favourites yet. Add one with `/sound fav`.' : 'مفيش مفضلة لسه. ضيف بـ `/sound fav`.') : (en ? 'No sounds yet. Add one with `/sound add`.' : 'مفيش أصوات لسه. ضيف بـ `/sound add`.');
  return { content, components: rows };
}
const manage = (ctx, member, s) => s.added_by === member.id || ctx.can(member, 'mod');
const withSound = (fn, { own = false } = {}) => async (a, w, ctx) => {
  const s = find(ctx, w.guild.id, a.name);
  if (!s) return NO('مش لاقي الصوت ده. شوف `/sound list`.', 'I cannot find that sound.', 'missing');
  if (own && !manage(ctx, w.member, s)) return NO('ده للي رفعه أو للأدمن.', 'Only the person who added it or a moderator can do that.', 'denied');
  return fn(a, w, ctx, s);
};
const str = (maxLength) => ({ type: 'string', minLength: 1, maxLength });
const act = (name, description, properties, run, required = [], level = 'everyone', more = {}) => ({ name: `soundboard.${name}`, description, level, danger: 'none', args: { type: 'object', properties, required }, run, ...more });

const actions = [
  act('play', 'Play a sound of the soundboard in the voice room', { name: str(60) }, withSound((_a, w, ctx, s) => playSound(ctx, { ...w, sound: s })), ['name']),
  act('random', 'Play a random sound, or a random one with this tag', { tag: str(20) }, async ({ tag }, w, ctx) => { const l = all(ctx, w.guild.id, { tag }); return l.length ? playSound(ctx, { ...w, sound: l[Math.floor(Math.random() * l.length)] }) : NO('مفيش أصوات كده.', 'No such sounds.', 'missing'); }),
  act('stop', 'Stop all soundboard sounds: Jarvis leaves if it came only for sounds', {}, async (_a, { guild }, ctx) => { clearTimeout(S(ctx).leave.get(guild.id)); ctx.voice.leave(guild.id, OWNER); return R('سكت 🤐', 'Quiet now.'); }),
  act('list', 'List the sounds', { tag: str(20) }, async ({ tag }, { guild }, ctx) => { const l = all(ctx, guild.id, { tag }); if (!l.length) return NO('مفيش أصوات لسه.', 'No sounds yet.', 'missing'); const x = l.map((s) => `${s.emoji ?? '🔊'} **${esc(s.name)}** ${s.duration.toFixed(1)}s${s.tags ? ` · #${s.tags.replace(/,/g, ' #')}` : ''} · ${s.plays}×`).join('\n').slice(0, 1900); return R(x, x); }),
  act('fav', 'Add a sound to your favourites, or take it out', { name: str(60) }, withSound(async (_a, { member }, ctx, s) => {
    const gone = ctx.db.prepare('DELETE FROM soundboard_favs WHERE sound_id = ? AND user_id = ?').run(s.id, member.id).changes;
    if (!gone) ctx.db.prepare('INSERT INTO soundboard_favs VALUES (?, ?)').run(s.id, member.id);
    return gone ? R('شلته من المفضلة.', 'Removed from your favourites.') : R(`**${esc(s.name)}** في المفضلة ⭐`, `**${esc(s.name)}** is a favourite ⭐`);
  }), ['name']),
  act('entrance', 'Choose the sound that plays when you enter the room where Jarvis is; name "off" removes it', { name: str(60) }, async (a, w, ctx) => {
    if (/^(off|لا|اقفل|شيل)$/i.test(a.name.trim())) { ctx.db.prepare('DELETE FROM soundboard_entrance WHERE guild_id = ? AND user_id = ?').run(w.guild.id, w.member.id); return R('شلت صوت الدخول.', 'Entrance sound removed.'); }
    return withSound(async (_x, { member, guild }, c, s) => {
      if (s.duration > c.config.entrance_max_seconds) return NO(`صوت الدخول لازم يكون أقصر من ${c.config.entrance_max_seconds} ثواني.`, `An entrance sound must be under ${c.config.entrance_max_seconds} seconds.`, 'too_long');
      c.db.prepare('INSERT INTO soundboard_entrance VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET sound_id = excluded.sound_id').run(guild.id, member.id, s.id);
      return R(`هدخلك بـ **${esc(s.name)}** 🚪`, `You will enter with **${esc(s.name)}** 🚪`);
    })(a, w, ctx);
  }, ['name']),
  act('edit', 'Rename a sound, or change its tags, emoji or volume (10-200 percent)', { name: str(60), new_name: str(32), tags: { type: 'string', maxLength: 100 }, emoji: str(60), volume: { type: 'integer', minimum: 10, maximum: 200 } }, withSound(async (a, { guild }, ctx, s) => {
    const nm = a.new_name ? cleanName(a.new_name) : s.name, key = norm(nm);
    if (!key || (key !== s.key && ctx.db.prepare('SELECT 1 FROM soundboard_sounds WHERE guild_id = ? AND key = ?').get(guild.id, key))) return NO('الاسم ده مينفعش.', 'That name cannot be used.', 'exists');
    ctx.db.prepare('UPDATE soundboard_sounds SET name = ?, key = ?, tags = ?, emoji = ?, volume = ? WHERE id = ?').run(nm, key, a.tags === undefined ? s.tags : cleanTags(a.tags), a.emoji ? cleanEmoji(a.emoji) : s.emoji, a.volume ?? s.volume, s.id);
    return R(`تمام، **${esc(nm)}** اتعدل.`, `OK, **${esc(nm)}** is changed.`);
  }, { own: true }), ['name']),
  act('trim', 'Cut a sound again from the file that was uploaded, for example from 0:01 to 0:03', { name: str(60), from: str(10), to: str(10) }, withSound(async (a, _w, ctx, s) => {
    const x = parseTime(a.from ?? '0'), y = a.to ? parseTime(a.to) : null;
    if (x === null || (a.to && y === null) || (y !== null && y <= x)) return NO('الوقت مش مظبوط. مثال: 0:01 و 0:03', 'The times are wrong. Example: 0:01 and 0:03', 'bad_args');
    const next = `${s.file}.new`;
    try { await makeSfx(s.original, next, { start: x, end: y, maxSec: ctx.config.max_seconds }); const { duration } = await probe(next); if (!(duration > 0.05)) throw new Error('empty'); await fsp.rename(next, s.file); ctx.db.prepare('UPDATE soundboard_sounds SET duration = ? WHERE id = ?').run(duration, s.id); return R(`قصيته: ${duration.toFixed(1)} ثانية.`, `Trimmed: ${duration.toFixed(1)} s.`); } catch { await fsp.rm(next, { force: true }); return NO('مقدرتش أقصه.', 'I could not trim it.', 'bad_file'); }
  }, { own: true }), ['name']),
  act('delete', 'Delete a sound for good', { name: str(60) }, withSound(async (_a, { guild }, ctx, s) => {
    ctx.db.prepare('DELETE FROM soundboard_sounds WHERE id = ?').run(s.id);
    await fsp.rm(s.file, { force: true }); await fsp.rm(s.original ?? '', { force: true }).catch(() => {});
    if (s.native_id) await guild.soundboardSounds?.delete(s.native_id).catch(() => {});
    return R(`مسحت **${esc(s.name)}**.`, `Deleted **${esc(s.name)}**.`);
  }, { own: true }), ['name'], 'everyone', { danger: 'confirm', confirmText: ({ name }) => `أمسح الصوت «${esc(name)}»؟ مفيش رجوع.` }),
  act('panel', 'Post the soundboard with a button for every sound', {}, async (_a, w, ctx) => { const v = panelView(ctx, w.guild.id); if (w.source !== 'slash') await w.channel?.send(v); return R('السوندبورد في الشات.', 'The soundboard is in the chat.', { view: v }); }),
  act('native', "Copy a sound into Discord's own soundboard, so people can use it without Jarvis (5.2 seconds at most)", { name: str(60) }, withSound(async (_a, { guild, member }, ctx, s) => {
    if (s.duration > 5.2) return NO('سوندبورد ديسكورد بياخد لحد 5.2 ثانية. قصه الأول بـ `/sound trim`.', "Discord's soundboard takes 5.2 seconds at most. Trim it first.", 'too_long');
    const file = await fsp.readFile(s.file);
    if (file.length > 512 * 1024) return NO('الملف أكبر من 512 كيلو.', 'The file is over 512 KB.', 'too_big');
    try {
      const n = await guild.soundboardSounds.create({ file, contentType: 'audio/ogg', name: s.name.padEnd(2, '.').slice(0, 32), volume: Math.min(1, s.volume / 100), reason: `Jarvis, for ${member.user.username}` });
      ctx.db.prepare('UPDATE soundboard_sounds SET native_id = ? WHERE id = ?').run(n.soundId, s.id);
      return R('بقى في سوندبورد ديسكورد كمان.', "It is in Discord's soundboard now too.");
    } catch (e) { ctx.log.warn(`native sound: ${e.message}`); return NO('ديسكورد رفض: يا إما الأماكن خلصت أو ناقصني صلاحية «إنشاء تعبيرات».', 'Discord refused: no free slots, or I lack the "Create Expressions" permission.', 'refused'); }
  }), ['name'], 'mod'),
  act('settings', 'Cooldown between sounds per person in seconds, and entrance sounds on or off', { cooldown: { type: 'integer', minimum: 0, maximum: 600 }, entrance: { type: 'boolean' } }, async (a, { guild }, ctx) => { const n = { ...settings(ctx, guild.id), ...a }; ctx.db.kv('soundboard').set(`settings:${guild.id}`, n); return R(`الانتظار ${n.cooldown} ثانية، وأصوات الدخول ${n.entrance ? 'شغالة' : 'مقفولة'}.`, `Cooldown ${n.cooldown} s, entrance sounds ${n.entrance ? 'on' : 'off'}.`); }, [], 'mod'),
];

const nameOpt = (o) => o.setName('name').setDescription('اسم الصوت · sound').setRequired(true).setMaxLength(60).setAutocomplete(true);
const o = (n, d, req = false) => (x) => x.setName(n).setDescription(d).setRequired(req);
const cmd = new SlashCommandBuilder().setName('sound').setDescription('السوندبورد · Soundboard');
const sub = (n, d, f = (s) => s) => cmd.addSubcommand((s) => f(s.setName(n).setDescription(d)));
sub('play', 'شغل صوت · Play', (s) => s.addStringOption(nameOpt));
sub('panel', 'زراير الأصوات · Button panel');
sub('list', 'كل الأصوات · List', (s) => s.addStringOption(o('tag', 'تاج · tag')));
sub('random', 'صوت عشوائي · Random', (s) => s.addStringOption(o('tag', 'تاج · tag')));
sub('stop', 'سكوت · Stop');
sub('add', 'ضيف صوت · Add a sound', (s) => s.addAttachmentOption(o('file', 'ملف الصوت · sound file', true)).addStringOption((x) => x.setName('name').setDescription('الاسم · name').setRequired(true).setMaxLength(32)).addStringOption(o('from', 'من ثانية · start, 0:03')).addStringOption(o('to', 'لحد · end, 0:07')).addStringOption(o('tags', 'تاجات · tags')).addStringOption(o('emoji', 'إيموجي · emoji')));
sub('trim', 'قص صوت · Trim', (s) => s.addStringOption(nameOpt).addStringOption(o('from', 'من · from 0:01', true)).addStringOption(o('to', 'لحد · to 0:03')));
sub('edit', 'عدل صوت · Edit', (s) => s.addStringOption(nameOpt).addStringOption(o('new_name', 'اسم جديد · new name')).addStringOption(o('tags', 'تاجات · tags')).addStringOption(o('emoji', 'إيموجي · emoji')).addIntegerOption((x) => x.setName('volume').setDescription('10-200%').setMinValue(10).setMaxValue(200)));
sub('delete', 'امسح صوت · Delete', (s) => s.addStringOption(nameOpt));
sub('fav', 'المفضلة · Favourite on/off', (s) => s.addStringOption(nameOpt));
sub('entrance', 'صوت دخولك (off = شيله) · Your entrance sound', (s) => s.addStringOption(nameOpt));
sub('native', 'حطه في سوندبورد ديسكورد · Copy to Discord soundboard', (s) => s.addStringOption(nameOpt));
sub('settings', 'إعدادات · Settings', (s) => s.addIntegerOption((x) => x.setName('cooldown').setDescription('ثواني بين الأصوات · seconds').setMinValue(0).setMaxValue(600)).addBooleanOption(o('entrance', 'أصوات الدخول · entrance sounds')));

export default {
  name: 'soundboard', intents: [I.Guilds, I.GuildVoiceStates], permissions: [P.Connect, P.Speak, P.CreateGuildExpressions],
  defaults: { cooldown_seconds: 5, max_seconds: 15, max_sounds: 300, max_file_mb: 25, volume: 90, leave_minutes: 5, entrance_max_seconds: 8, entrance_minutes: 10, add_level: 'everyone' },
  status: (ctx, i) => `${i ? all(ctx, i.guild.id).length : 0} صوت`,
  actions,
  commands: [{
    data: cmd, level: 'everyone',
    async autocomplete(i, ctx) {
      const q = String(i.options.getFocused() ?? ''), l = all(ctx, i.guild.id), k = norm(q);
      await i.respond(l.filter((s) => !k || s.key.includes(k) || norm(s.tags).includes(k) || coverage(q, s.name) > 0.6).slice(0, 25).map((s) => ({ name: s.name, value: s.name })));
    },
    async run(i, ctx) {
      const n = i.options.getSubcommand();
      await i.deferReply(n === 'panel' ? {} : { flags: 64 });
      let r;
      if (n === 'add') {
        const f = i.options.getAttachment('file');
        r = ctx.can(i.member, ctx.config.add_level) ? await addSound(ctx, { guild: i.guild, member: i.member, file: f, name: i.options.getString('name'), from: i.options.getString('from'), to: i.options.getString('to'), tags: i.options.getString('tags'), emoji: i.options.getString('emoji') }) : NO('الإضافة للأدمن.', 'Adding is for moderators.', 'denied');
      } else {
        const a = {};
        for (const k of ['name', 'tag', 'from', 'to', 'new_name', 'tags', 'emoji']) { const v = i.options.getString(k); if (v !== null) a[k] = v; }
        for (const k of ['volume', 'cooldown']) { const v = i.options.getInteger(k); if (v !== null) a[k] = v; }
        const e = i.options.getBoolean('entrance'); if (e !== null) a.entrance = e;
        r = await ctx.actions.invoke(`soundboard.${n}`, a, { member: i.member, guild: i.guild, channel: i.channel, interaction: i });
      }
      await i.editReply(r.view ?? { content: i.locale === 'en' ? r.say_en : r.say_ar, components: [], allowedMentions: { parse: [] } });
    },
  }],
  async init(ctx) {
    ctx.db.migrate('soundboard', MIGRATIONS);
    const s = { dir: path.join(ctx.appConfig.data_dir, 'soundboard'), cool: new Map(), leave: new Map(), entered: new Map() };
    s.onLeft = ({ guildId }) => { clearTimeout(s.leave.get(guildId)); s.leave.delete(guildId); };
    ctx.bus.on('voice:left', s.onLeft);
    states.set(ctx.db, s);
    fs.mkdirSync(s.dir, { recursive: true });
  },
  async stop(ctx) { const s = S(ctx); if (!s) return; ctx.bus.off('voice:left', s.onLeft); for (const t of s.leave.values()) clearTimeout(t); },
  events: {
    voiceStateUpdate(ctx, old, now) {
      if (!now?.channelId || old?.channelId === now.channelId) return;
      const m = now.member, g = now.guild.id, s = S(ctx);
      if (!m || m.user.bot || ctx.voice.current(g)?.channelId !== now.channelId || !settings(ctx, g).entrance) return;
      const x = ctx.db.prepare('SELECT s.* FROM soundboard_entrance e JOIN soundboard_sounds s ON s.id = e.sound_id WHERE e.guild_id = ? AND e.user_id = ?').get(g, m.id);
      const k = `${g}:${m.id}`;
      if (!x || Date.now() - (s.entered.get(k) ?? 0) < ctx.config.entrance_minutes * 60_000) return;      // no spam by leaving and entering
      s.entered.set(k, Date.now());
      const mine = ctx.voice.current(g).owners?.includes(OWNER);
      const src = deps.openPcm({ file: x.file });
      ctx.voice.play(g, src.stream, { kind: 'sfx', type: 'raw', volume: (x.volume / 100) * (ctx.config.volume / 100) }).on('end', () => src.kill());
      if (mine) leaveLater(ctx, g);
    },
  },
  async onComponent(i, ctx, [what, a, b]) {
    const g = i.guild.id;
    if (what === 'page') { await i.update(panelView(ctx, g, { page: Number(b) || 0, fav: a === 'f' ? i.user.id : null })); return; }
    if (what === 'mine') { await i.reply({ ...panelView(ctx, g, { fav: i.user.id }), flags: 64 }); return; }
    let r;
    if (what === 'random') r = await ctx.actions.invoke('soundboard.random', {}, { member: i.member, guild: i.guild, channel: i.channel, interaction: i });
    else if (what === 'p') { const s = ctx.db.prepare('SELECT * FROM soundboard_sounds WHERE id = ? AND guild_id = ?').get(Number(a), g); r = s ? await playSound(ctx, { member: i.member, guild: i.guild, sound: s }) : NO('الصوت ده اتمسح.', 'That sound was deleted.', 'missing'); }
    else return;
    if (r.ok) await i.deferUpdate(); else await i.reply({ content: i.locale === 'en' ? r.say_en : r.say_ar, flags: 64 });
  },
  async forget(userId, ctx) {
    if (!S(ctx)) return undefined;
    ctx.db.prepare('DELETE FROM soundboard_favs WHERE user_id = ?').run(userId);
    ctx.db.prepare('DELETE FROM soundboard_entrance WHERE user_id = ?').run(userId);
    const n = ctx.db.prepare('UPDATE soundboard_sounds SET added_by = NULL WHERE added_by = ?').run(userId).changes;
    return n ? { kept: { ar: `${n} صوت رفعته للسوندبورد لسه موجود من غير اسمك. قول للأدمن يمسحه لو عايز.`, en: `${n} sounds you added stay on the soundboard without your name. Ask a moderator to delete them.` } } : undefined;
  },
};
