import { GatewayIntentBits as G, ChannelType } from 'discord.js';
import { P, S, I, U, C, B, ok, no, DENIED, QUIET, store, settings, setSetting, setPrefs, fold, findMember, findChannel, has, action, command, every, post, limiter } from './lib.js';
import { getJson, mcPing } from './net.js';

const DEFAULTS = { lang: 'ar', mcHost: null, mcPort: 25565, counterChannelId: null };
let st, stopTick, env = {}, mine = null;
const due = new Set();            // exact alarms; the 15 s tick is the safety net (and picks up what a restart left)
let translateLimit = limiter(10, 60_000);
let embedLimit = limiter(5, 60_000);
let cmdLimit = limiter(5, 30_000);
const counterAt = new Map();
const cfgOf = (ctx, gid) => settings(st, ctx, gid, DEFAULTS);

/** "90" (minutes), "2h30m", "1d", "ساعتين" is not parsed: the assistant passes minutes. */
export function parseDuration(s) {
  const t = String(s).trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t) * 60_000;
  const m = /^(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/.exec(t);
  if (!m || !m.slice(1).some(Boolean)) return null;
  return ((+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 60_000;
}

function addReminder(guild, userId, channelId, ms, text, extra = {}) {
  if (st.list('remind', guild.id).filter((r) => r.user === userId).length >= 20) return null;
  const id = st.nextId('remind', guild.id);
  const at = Date.now() + ms;
  st.put('remind', guild.id, id, { at, text: text.slice(0, 500), channelId, ...extra }, userId);
  if (mine && ms <= 86_400_000) { const x = setTimeout(() => { due.delete(x); void tick(mine).catch((e) => mine?.log.warn(e.message)); }, ms + 20); x.unref?.(); due.add(x); }
  return { id, at };
}
const remindFrom = (guild, member, channel, when, text, extra) => {
  const ms = parseDuration(when);
  if (!ms || ms > 366 * 86_400_000) return no('اكتب المدة كده: 30 أو 2h30m أو 1d', 'Use 30, 2h30m or 1d.');
  const r = addReminder(guild, member.id, channel?.id ?? null, ms, text, extra);
  if (!r) return no('عندك تذكيرات كتير.', 'Too many reminders.');
  return ok(`هفكرك <t:${Math.floor(r.at / 1000)}:R> (#${r.id}).`, `Reminder #${r.id} set.`, { private: true });
};

export function backupOf(guild) {
  const roles = [...guild.roles.cache.values()].filter((r) => r.id !== guild.id && !r.managed)
    .map((r) => ({ name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, position: r.position, permissions: String(r.permissions?.bitfield ?? 0) }));
  const roleName = (id) => (id === guild.id ? '@everyone' : guild.roles.cache.get(id)?.name);
  const channels = [...guild.channels.cache.values()].map((c) => ({
    name: c.name, type: c.type, parent: guild.channels.cache.get(c.parentId)?.name ?? null, position: c.position, topic: c.topic ?? null,
    // role overwrites only: member overwrites would store people's ids
    overwrites: [...(c.permissionOverwrites?.cache.values() ?? [])].filter((o) => roleName(o.id))
      .map((o) => ({ role: roleName(o.id), allow: String(o.allow.bitfield), deny: String(o.deny.bitfield) })),
  }));
  return { version: 1, taken: new Date().toISOString(), guild: guild.name, roles, channels };
}

const util = (name, desc, props, required, run, opts) => action(`util.${name}`, desc, props, required, run, opts);
const admin = (name, desc, props, required, run, perms = [P.ManageGuild], extra = {}) => action(`admin.${name}`, desc, props, required, run, { level: 'mod', perms, ...extra });

const actions = [
  util('remind', 'فكرني', { when: S('30 أو 2h30m أو 1d'), text: S('بإيه') }, ['when', 'text'], async (a, { member, guild, channel, source }) => remindFrom(guild, member, channel, a.when, a.text, { aloud: source === 'voice' })),
  util('timer', 'تايمر بالدقايق', { minutes: I('دقايق', 1, 1440) }, ['minutes'], async (a, { member, guild, channel }) => {
    const r = remindFrom(guild, member, channel, String(a.minutes), 'التايمر خلص ⏲️', { timer: a.minutes });
    return r.ok ? { ...r, say_en: `Timer set for ${a.minutes} minute${a.minutes === 1 ? '' : 's'}.` } : r;
  }),
  util('reminders', 'تذكيراتي', {}, [], async (_a, { member, guild }) => {
    const t = st.list('remind', guild.id).filter((r) => r.user === member.id).map((r) => `#${r.id} <t:${Math.floor(r.data.at / 1000)}:R> ${r.data.text}`).join('\n') || 'مفيش.';
    return ok(t, t, { private: true });
  }),
  util('unremind', 'امسح تذكير', { number: I('رقمه', 1) }, ['number'], async (a, { member, guild }) => {
    if (st.row('remind', guild.id, a.number)?.user !== member.id) return no('مش لاقيه.', 'Not found.');
    st.del('remind', guild.id, a.number);
    return ok('اتمسح.', 'Deleted.', { private: true });
  }),
  util('translate', 'ترجمة', { text: S('الكلام'), to: S('للغة', { enum: ['ar', 'en'] }) }, ['text'], async (a, { member }) => {
    if (!env.TRANSLATE_URL) return no('الترجمة مقفولة: مفيش خدمة متظبطة.', 'Translation is off: TRANSLATE_URL is not set.');
    if (!translateLimit(member.id)) return no('استنى شوية.', 'Slow down.');
    const r = await getJson(env.TRANSLATE_URL, { body: { q: a.text.slice(0, 1000), source: 'auto', target: a.to ?? 'ar', ...(env.TRANSLATE_KEY ? { api_key: env.TRANSLATE_KEY } : {}) } });
    const t = String(r.translatedText ?? '').slice(0, 1900);
    return ok(t, t);
  }),
  util('server', 'معلومات السيرفر', {}, [], async (_a, { guild }) => {
    const t = `**${guild.name}**\nالأعضاء: ${guild.memberCount}\nالقنوات: ${guild.channels.cache.size}\nالرتب: ${guild.roles.cache.size}`;
    return ok(t, t);
  }),
  util('user', 'معلومات عضو', { user: U('مين') }, [], async (a, { member, guild }) => {
    const m = a.user ? findMember(guild, a.user) : member;
    if (!m) return no('مش لاقيه.', 'Not found.');
    const sec = (x) => (x ? `<t:${Math.floor(x / 1000)}:D>` : '—');
    const t = `**${m.displayName}**\nالحساب من: ${sec(m.user.createdTimestamp)}\nدخل السيرفر: ${sec(m.joinedTimestamp)}`;
    return ok(t, t);
  }),
  util('run', 'شغل أمر مخصص', { name: S('اسم الأمر') }, ['name'], async (a, { guild }) => {
    const c = st.get('cmd', guild.id, fold(a.name));
    return c ? ok(c.reply, c.reply) : no('مفيش أمر بالاسم ده.', 'No such command.');
  }),
  util('language', 'لغة Jarvis معاك', { lang: S('اللغة', { enum: ['ar', 'en'] }) }, ['lang'], async (a, { member, guild }) => {
    st.put('lang', guild.id, member.id, a.lang, member.id);
    return ok('تمام، هكلمك عربي.', 'OK, English from now on.', { private: true });
  }),
  util('mcstatus', 'سيرفر ماينكرافت شغال؟', {}, [], async (_a, { guild }, ctx) => {
    const c = cfgOf(ctx, guild.id);
    if (!c.mcHost) return no('مفيش سيرفر متظبط (/admin mcserver).', 'No server set.');
    try {
      const r = await mcPing(c.mcHost, c.mcPort);
      return ok(`🟢 شغال: ${r.online}/${r.max} (${r.version})`, `Online ${r.online}/${r.max}`);
    } catch { return ok('🔴 السيرفر مقفول أو مش بيرد.', 'Offline.'); }
  }),

  admin('serverlang', 'لغة Jarvis في السيرفر', { lang: S('اللغة', { enum: ['ar', 'en'] }) }, ['lang'], async (a, { guild }) => {
    setSetting(st, guild.id, { lang: a.lang });
    return ok('تمام.', 'Saved.');
  }),
  admin('embed', 'ابعت رسالة منسقة', { channel: C('القناة'), title: S('العنوان'), text: S('الكلام'), color: S('hex زي ff7a00', { pattern: '^[0-9a-fA-F]{6}$' }) }, ['channel', 'title', 'text'], async (a, { member, guild }) => {
    const ch = findChannel(guild, a.channel);
    if (!ch?.send || !has(member, guild, [P.ViewChannel, P.SendMessages], ch)) return DENIED();
    if (!embedLimit(member.id)) return no('استنى شوية.', 'Slow down.');
    await ch.send({ embeds: [{ title: a.title.slice(0, 250), description: a.text.slice(0, 3500).replaceAll('\\n', '\n'), color: parseInt(a.color ?? 'ff7a00', 16) }], allowedMentions: QUIET });
    return ok('اتبعت.', 'Sent.');
  }, [P.ManageMessages]),
  admin('addcmd', 'ضيف أمر مخصص (!اسم)', { name: S('الاسم'), reply: S('الرد') }, ['name', 'reply'], async (a, { guild }) => {
    const name = fold(a.name).replace(/^!/, '').replace(/\s+/g, '-').slice(0, 30);
    if (!name || (!st.get('cmd', guild.id, name) && st.list('cmd', guild.id).length >= 200)) return no('مينفعش.', 'Not possible.');
    st.put('cmd', guild.id, name, { reply: a.reply.slice(0, 1500) });
    return ok(`اكتب !${name}`, `Type !${name}`);
  }),
  admin('delcmd', 'امسح أمر مخصص', { name: S('الاسم') }, ['name'], async (a, { guild }) => (
    st.del('cmd', guild.id, fold(a.name).replace(/^!/, '')) ? ok('اتمسح.', 'Deleted.') : no('مش موجود.', 'Not found.'))),
  admin('alias', 'دلع لشخص أو روم (للأوامر الصوتية)', { nickname: S('الدلع'), user: U('الشخص'), channel: C('أو الروم') }, ['nickname'], async (a, { guild }) => {
    const hit = a.user ? findMember(guild, a.user) : a.channel ? findChannel(guild, a.channel) : null;
    if (!hit) return no('حدد شخص أو روم.', 'Name a person or a room.');
    const kind = a.user ? 'member' : 'channel';
    st.put('alias', guild.id, `${kind}:${fold(a.nickname)}`, { target: hit.id }, a.user ? hit.id : null);
    return ok('حفظته.', 'Saved.');
  }),
  admin('unalias', 'امسح دلع', { nickname: S('الدلع') }, ['nickname'], async (a, { guild }) => {
    const n = ['member', 'channel'].filter((k) => st.del('alias', guild.id, `${k}:${fold(a.nickname)}`)).length;
    return n ? ok('اتمسح.', 'Deleted.') : no('مش موجود.', 'Not found.');
  }),
  admin('schedule', 'رسالة في ميعاد أو متكررة', { channel: C('القناة'), when: S('بعد قد إيه: 30 أو 2h'), text: S('الرسالة'), repeat_minutes: I('كرر كل كام دقيقة', 60, 43200) }, ['channel', 'when', 'text'], async (a, { member, guild }) => {
    const ch = findChannel(guild, a.channel); const ms = parseDuration(a.when);
    if (!ch?.send || !has(member, guild, [P.SendMessages], ch)) return DENIED();
    if (!ms || ms > 366 * 86_400_000 || st.list('sched', guild.id).length >= 25) return no('المدة غلط أو فيه رسايل مجدولة كتير.', 'Bad delay or too many.');
    const id = st.nextId('sched', guild.id);
    st.put('sched', guild.id, id, { at: Date.now() + ms, every: a.repeat_minutes ?? 0, text: a.text.slice(0, 1500), channelId: ch.id }, member.id);
    return ok(`اتجدولت (#${id}).`, `Scheduled #${id}.`);
  }),
  admin('unschedule', 'الغي رسالة مجدولة', { number: I('رقمها', 1) }, ['number'], async (a, { guild }) => (
    st.del('sched', guild.id, a.number) ? ok('اتلغت.', 'Cancelled.') : no('مش موجودة.', 'Not found.'))),
  admin('mcserver', 'عنوان سيرفر ماينكرافت', { host: S('play.example.com'), port: I('البورت', 1, 65535) }, ['host'], async (a, { guild }) => {
    if (!/^[a-z0-9.-]{1,100}$/i.test(a.host)) return no('عنوان غلط.', 'Bad host.');
    setSetting(st, guild.id, { mcHost: a.host, mcPort: a.port ?? 25565 });
    return ok('تمام.', 'Saved.');
  }, [P.Administrator]),
  admin('counter', 'قناة بتعرض عدد الأعضاء', { channel: C('القناة'), off: B('اقفلها') }, [], async (a, { guild }) => {
    const ch = a.off ? null : findChannel(guild, a.channel);
    if (!a.off && !ch) return no('مش لاقي القناة.', 'No such channel.');
    setSetting(st, guild.id, { counterChannelId: ch?.id ?? null });
    return ok('تمام.', 'Saved.');
  }, [P.ManageChannels]),
  admin('backup', 'نسخة من شكل السيرفر (رتب وقنوات بس)', {}, [], async (_a, { guild }) => {
    const file = { attachment: Buffer.from(JSON.stringify(backupOf(guild), null, 2)), name: 'server-structure.json' };
    return ok('دي النسخة. من غير رسايل ولا أعضاء.', 'Structure only; no messages or members.', { files: [file], private: true });
  }, [P.Administrator]),
];

export async function onMessage(ctx, msg) {
  if (!msg.guild || msg.author.bot || !msg.content?.startsWith('!')) return;
  const c = st.get('cmd', msg.guild.id, fold(msg.content.slice(1).split(/\s+/)[0]));
  if (c && cmdLimit(msg.channel.id)) await msg.channel.send({ content: c.reply, allowedMentions: QUIET }).catch(() => {});
}

/** A timer, or a reminder that was asked for by voice, is also said in the call when its owner is there with Jarvis. */
function alarm(ctx, r) {
  const m = ctx.client.guilds.cache.get(r.guild)?.members.cache.get(r.user); const at = ctx.voice?.current(r.guild);
  if (!(r.data.timer || r.data.aloud) || !at || m?.voice?.channelId !== at.channelId) return;
  const text = r.data.timer ? `your ${r.data.timer} minute timer is done.` : /[\u0600-\u06FF]/.test(r.data.text) ? 'your reminder is due. I wrote it in the chat.' : `a reminder: ${r.data.text.slice(0, 140)}`;
  ctx.bus.emit('speech:say', { guildId: r.guild, text: `${m.displayName}, ${text}`, lang: 'en' });
}
export async function tick(ctx, now = Date.now()) {
  for (const r of st.list('remind')) {
    if (r.data.at > now) continue;
    st.del('remind', r.guild, r.id); // first, so a failure can never repeat forever
    alarm(ctx, r);
    const content = `⏰ <@${r.user}> ${r.data.text}`;
    const sent = await post(ctx, r.data.channelId, { content, allowedMentions: { users: [r.user] } });
    if (!sent) await ctx.client.users.fetch(r.user).then((u) => u.send({ content, allowedMentions: QUIET })).catch(() => {});
  }
  for (const r of st.list('sched')) {
    const d = r.data;
    if (d.at > now) continue;
    if (d.every) st.put('sched', r.guild, r.id, { ...d, at: now + d.every * 60_000 }, r.user, r.ts);
    else st.del('sched', r.guild, r.id);
    await post(ctx, d.channelId, { content: d.text });
  }
  for (const guild of ctx.client.guilds.cache.values()) {
    const ch = guild.channels.cache.get(cfgOf(ctx, guild.id).counterChannelId);
    if (!ch) continue;
    const name = ch.type === ChannelType.GuildText ? `أعضاء-${guild.memberCount}` : `الأعضاء: ${guild.memberCount}`;
    // Discord allows very few renames: at most one every 10 minutes
    if (ch.name !== name && now - (counterAt.get(ch.id) ?? 0) >= 600_000) { counterAt.set(ch.id, now); await ch.setName(name).catch(() => {}); }
  }
}

export default {
  name: 'utility',
  env: ['TRANSLATE_URL', 'TRANSLATE_KEY'],
  intents: [G.Guilds, G.GuildMembers, G.GuildMessages, G.MessageContent],
  permissions: [P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ManageChannels],
  commands: [command('util', 'تذكير وترجمة ومعلومات', 'everyone', actions.filter((a) => a.name.startsWith('util.'))),
    command('admin', 'أدوات للإدارة', 'mod', actions.filter((a) => a.name.startsWith('admin.')))],
  actions,
  events: { messageCreate: onMessage },
  status: (ctx) => (ctx.env?.TRANSLATE_URL ? '' : 'الترجمة مقفولة (TRANSLATE_URL مش متظبط)'),
  async init(ctx) {
    st = store(ctx, 'utility'); env = ctx.env ?? {}; mine = ctx;
    translateLimit = limiter(10, 60_000); embedLimit = limiter(5, 60_000); cmdLimit = limiter(5, 30_000); counterAt.clear();
    setPrefs({
      lang: (gid, uid) => (gid && st.get('lang', gid, uid)) || (gid && cfgOf(ctx, gid).lang) || 'ar',
      alias: (gid, kind, name) => st.get('alias', gid, `${kind}:${name}`)?.target ?? null,
    });
    // name lookups need the whole member list
    const warm = () => Promise.all([...(ctx.client.guilds?.cache.values() ?? [])].map((g) => g.members.fetch().catch(() => {})));
    if (ctx.client.isReady?.()) warm(); else ctx.client.once?.('clientReady', warm);
    stopTick = every(15_000, (now) => tick(ctx, now), ctx.log);
  },
  async stop() { stopTick?.(); mine = null; for (const x of due) clearTimeout(x); due.clear(); },
  async forget(userId) { st.forgetUser(userId); },
};
