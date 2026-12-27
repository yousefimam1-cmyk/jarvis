import { GatewayIntentBits as G, ChannelType } from 'discord.js';
import { P, S, I, B, U, C, ok, no, DENIED, QUIET, store, settings, setSetting, findMember, findChannel, has, hierarchy, rank, action, command, post } from '../utility/lib.js';
import { badWord, phishing, inviteCode, hasIp, normalize } from './filters.js';

const DEFAULTS = {
  antispam: true, links: true, invites: true, badwords: false, antiraid: true, streamshield: false,
  words: [], blockedDomains: [], appeal: 'لو شايف إن فيه غلط، كلم حد من الإدارة.', alertChannelId: null,
  spamCount: 6, spamWindowSec: 8, spamTimeoutMin: 5, raidJoins: 8, raidWindowSec: 30, raidAction: 'alert', minAccountDays: 0,
};
let st;
const spam = new Map(); // `guild:user` -> [{t, text}]
const joins = new Map(); // guild -> [t]
const raid = new Map(); // guild -> until
const cfgOf = (ctx, gid) => settings(st, ctx, gid, DEFAULTS);

function addCase(ctx, guild, type, userId, modId, reason, extra = {}) {
  const id = st.nextId('case', guild.id);
  st.put('case', guild.id, id, { type, mod: modId, reason: String(reason || '').slice(0, 400), at: Date.now(), ...extra }, userId);
  ctx.bus?.emit('modlog', { guildId: guild.id, userId, text: `#${id} ${type} <@${userId}> بواسطة <@${modId}>: ${String(reason || '—').slice(0, 400)}` });
  return id;
}
const tell = (ctx, member, text, guildId) => member.send?.({ content: `${text}\n${cfgOf(ctx, guildId).appeal}`, allowedMentions: QUIET }).catch(() => {});

/** Resolve a target and apply the role hierarchy. `optional` allows people who already left (ids only). */
function target(member, guild, ref, optional = false) {
  const m = findMember(guild, ref);
  if (m) { const bad = hierarchy(member, m, guild); return bad ? { err: bad } : { m, id: m.id }; }
  const id = /(\d{15,21})/.exec(String(ref))?.[1];
  if (optional && id && id !== member.id && id !== guild.ownerId) return { m: null, id };
  return { err: no('مش لاقي الشخص ده.', 'I cannot find that person.') };
}
const mod = (name, desc, props, required, perms, run, danger) => action(`mod.${name}`, desc, props, required, run, { level: 'mod', perms, danger });
const why = S('السبب');

const textChannels = (guild) => [...guild.channels.cache.values()].filter((c) => c.type === ChannelType.GuildText);
const textOf = (guild, ref, fallback) => (ref ? findChannel(guild, ref) : fallback);
/** Lock or unlock one channel, restoring exactly what @everyone had before. */
async function setLock(guild, ch, locked) {
  if (locked) {
    if (st.get('lock', guild.id, ch.id)) return false;
    const ow = ch.permissionOverwrites.cache.get(guild.id);
    const was = ow?.allow.has(P.SendMessages) ? true : ow?.deny.has(P.SendMessages) ? false : null;
    if (was === false) return false;
    await ch.permissionOverwrites.edit(guild.id, { SendMessages: false });
    st.put('lock', guild.id, ch.id, { was });
  } else {
    const saved = st.get('lock', guild.id, ch.id);
    if (!saved) return false;
    await ch.permissionOverwrites.edit(guild.id, { SendMessages: saved.was });
    st.del('lock', guild.id, ch.id);
  }
  return true;
}
const FILTERS = ['antispam', 'links', 'invites', 'badwords', 'antiraid', 'streamshield'];

const actions = [
  mod('warn', 'إنذار لعضو', { user: U('مين'), reason: why }, ['user', 'reason'], [P.ModerateMembers], async (a, { member, guild }, ctx) => {
    const { m, id, err } = target(member, guild, a.user);
    if (err) return err;
    const n = addCase(ctx, guild, 'warn', id, member.id, a.reason);
    await tell(ctx, m, `جالك إنذار في ${guild.name}: ${a.reason}`, guild.id);
    return ok(`اتسجل الإنذار (حالة #${n}).`, `Warned (case #${n}).`);
  }),
  mod('timeout', 'اسكت عضو لمدة', { user: U('مين'), minutes: I('دقايق', 1, 40320), reason: why }, ['user', 'minutes'], [P.ModerateMembers], async (a, { member, guild }, ctx) => {
    const { m, id, err } = target(member, guild, a.user);
    if (err) return err;
    await m.timeout(a.minutes * 60_000, `${member.id}: ${a.reason || ''}`);
    const n = addCase(ctx, guild, 'timeout', id, member.id, a.reason, { minutes: a.minutes });
    await tell(ctx, m, `اتعملك تايم أوت ${a.minutes} دقيقة في ${guild.name}.`, guild.id);
    return ok(`تايم أوت ${a.minutes} دقيقة (حالة #${n}).`, `Timed out (case #${n}).`);
  }, 'confirm'),
  mod('untimeout', 'شيل التايم أوت', { user: U('مين') }, ['user'], [P.ModerateMembers], async (a, { member, guild }, ctx) => {
    const { m, id, err } = target(member, guild, a.user);
    if (err) return err;
    await m.timeout(null, `by ${member.id}`);
    addCase(ctx, guild, 'untimeout', id, member.id, '');
    return ok('اتشال.', 'Timeout removed.');
  }),
  mod('kick', 'طرد عضو', { user: U('مين'), reason: why }, ['user'], [P.KickMembers], async (a, { member, guild }, ctx) => {
    const { m, id, err } = target(member, guild, a.user);
    if (err) return err;
    await tell(ctx, m, `اتطردت من ${guild.name}. ${a.reason || ''}`, guild.id);
    await m.kick(`${member.id}: ${a.reason || ''}`);
    const n = addCase(ctx, guild, 'kick', id, member.id, a.reason);
    return ok(`اتطرد (حالة #${n}).`, `Kicked (case #${n}).`);
  }, 'confirm'),
  mod('ban', 'باند', { user: U('مين'), reason: why, delete_days: I('امسح رسايل كام يوم', 0, 7) }, ['user'], [P.BanMembers], async (a, { member, guild }, ctx) => {
    const { m, id, err } = target(member, guild, a.user, true);
    if (err) return err;
    if (m) await tell(ctx, m, `اتعملك باند من ${guild.name}. ${a.reason || ''}`, guild.id);
    await guild.members.ban(id, { reason: `${member.id}: ${a.reason || ''}`, deleteMessageSeconds: (a.delete_days ?? 0) * 86400 });
    const n = addCase(ctx, guild, 'ban', id, member.id, a.reason);
    return ok(`اتعمله باند (حالة #${n}).`, `Banned (case #${n}).`);
  }, 'confirm'),
  mod('unban', 'فك الباند', { user_id: S('ID بتاع الشخص') }, ['user_id'], [P.BanMembers], async (a, { member, guild }, ctx) => {
    await guild.members.unban(a.user_id, `by ${member.id}`);
    addCase(ctx, guild, 'unban', a.user_id, member.id, '');
    return ok('اتفك الباند.', 'Unbanned.');
  }, 'confirm'),
  mod('cases', 'تاريخ عضو', { user: U('مين') }, ['user'], [P.ModerateMembers], async (a, { guild }) => {
    const id = findMember(guild, a.user)?.id ?? /(\d{15,21})/.exec(a.user)?.[1];
    const rows = st.list('case', guild.id).filter((r) => r.user === id).slice(-10);
    if (!rows.length) return ok('مفيش حاجة عليه.', 'Clean record.', { private: true });
    const t = rows.map((r) => `#${r.id} ${r.data.type} <t:${Math.floor(r.data.at / 1000)}:d> ${r.data.reason}`).join('\n');
    return ok(t, t, { private: true });
  }),
  mod('delcase', 'امسح حالة', { id: I('رقم الحالة', 1) }, ['id'], [P.ManageGuild], async (a, { guild }) => (
    st.del('case', guild.id, a.id) ? ok('اتمسحت.', 'Case deleted.') : no('مفيش حالة بالرقم ده.', 'No such case.')), 'confirm'),
  mod('slowmode', 'سلو مود', { seconds: I('ثواني (0 يقفله)', 0, 21600), channel: C('القناة') }, ['seconds'], [P.ManageChannels], async (a, { member, guild, channel }) => {
    const ch = textOf(guild, a.channel, channel);
    if (!ch?.setRateLimitPerUser || !has(member, guild, [P.ManageChannels], ch)) return DENIED();
    await ch.setRateLimitPerUser(a.seconds, `by ${member.id}`);
    return ok('تمام.', 'Slowmode set.');
  }),
  mod('purge', 'امسح آخر رسايل', { count: I('كام رسالة', 1, 100), user: U('من شخص معين') }, ['count'], [P.ManageMessages], async (a, { member, guild, channel }, ctx) => {
    if (!channel?.bulkDelete || !has(member, guild, [P.ManageMessages], channel)) return DENIED();
    let what = a.count;
    if (a.user) {
      const id = findMember(guild, a.user)?.id;
      if (!id) return no('مش لاقيه.', 'Not found.');
      const recent = await channel.messages.fetch({ limit: 100 });
      what = [...recent.values()].filter((m) => m.author.id === id).slice(0, a.count);
    }
    const gone = await channel.bulkDelete(what, true); // Discord refuses anything older than 14 days
    ctx.bus?.emit('modlog', { guildId: guild.id, text: `<@${member.id}> مسح ${gone.size} رسالة في <#${channel.id}>` });
    return ok(`مسحت ${gone.size}.`, `Deleted ${gone.size}.`, { private: true });
  }, 'confirm'),
  mod('lockdown', 'اقفل أو افتح القناة', { locked: B('مقفولة؟'), channel: C('القناة') }, ['locked'], [P.ManageChannels], async (a, { member, guild, channel }) => {
    const ch = textOf(guild, a.channel, channel);
    if (!ch?.permissionOverwrites || !has(member, guild, [P.ManageChannels], ch)) return DENIED();
    return (await setLock(guild, ch, a.locked)) ? ok(a.locked ? 'القناة اتقفلت.' : 'اتفتحت.', 'Done.') : no('مفيش تغيير.', 'Nothing to change.');
  }, 'confirm'),
  mod('panic', 'وضع الطوارئ: اقفل كل الشات أو افتحه', { on: B('شغال؟') }, ['on'], [P.ManageChannels, P.ManageGuild], async (a, { guild }, ctx) => {
    let n = 0;
    for (const ch of textChannels(guild)) if (await setLock(guild, ch, a.on).catch(() => false)) n++;
    ctx.bus?.emit('modlog', { guildId: guild.id, text: `وضع الطوارئ ${a.on ? 'شغال' : 'اتقفل'} (${n} قناة)` });
    return ok(a.on ? `قفلت ${n} قناة.` : `فتحت ${n} قناة.`, `${n} channels changed.`);
  }, 'confirm'),
  mod('filter', 'شغل أو اقفل فلتر', { name: S('الفلتر', { enum: FILTERS }), on: B('شغال؟') }, ['name', 'on'], [P.ManageGuild], async (a, { guild }) => {
    setSetting(st, guild.id, { [a.name]: a.on });
    return ok(`${a.name}: ${a.on ? 'شغال' : 'مقفول'}`, `${a.name} ${a.on ? 'on' : 'off'}`);
  }),
  mod('word', 'ضيف أو شيل كلمة من فلتر الكلمات', { word: S('الكلمة'), remove: B('شيلها؟') }, ['word'], [P.ManageGuild], async (a, { guild }, ctx) => {
    const w = normalize(a.word).trim();
    const words = cfgOf(ctx, guild.id).words.filter((x) => x !== w);
    if (!a.remove && w) words.push(w);
    setSetting(st, guild.id, { words: words.slice(0, 500) });
    return ok('تمام.', 'Word list updated.', { private: true });
  }),
  mod('domain', 'احظر أو فك دومين', { domain: S('example.com'), remove: B('شيله؟') }, ['domain'], [P.ManageGuild], async (a, { guild }, ctx) => {
    const d = a.domain.toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
    const list = cfgOf(ctx, guild.id).blockedDomains.filter((x) => x !== d);
    if (!a.remove) list.push(d);
    setSetting(st, guild.id, { blockedDomains: list });
    return ok('تمام.', 'Domain list updated.');
  }),
  mod('setup', 'إعدادات الإدارة', {
    alerts: C('قناة التنبيهات'), appeal: S('ملاحظة التظلم'), min_account_days: I('أقل عمر حساب بالأيام (0 مقفول)', 0, 365),
    raid_action: S('لما يحصل ريد', { enum: ['alert', 'timeout'] }),
  }, [], [P.ManageGuild], async (a, { guild }) => {
    const patch = {};
    if (a.alerts) { const ch = findChannel(guild, a.alerts); if (!ch) return no('مش لاقي القناة.', 'No such channel.'); patch.alertChannelId = ch.id; }
    if (a.appeal) patch.appeal = a.appeal.slice(0, 300);
    if (a.min_account_days != null) patch.minAccountDays = a.min_account_days;
    if (a.raid_action) patch.raidAction = a.raid_action;
    setSetting(st, guild.id, patch);
    return ok('اتحفظ.', 'Saved.');
  }),
];

export async function onMessage(ctx, msg, { edit = false } = {}) {
  if (!msg.guild || msg.author?.bot || !msg.member || msg.webhookId) return;
  if (has(msg.member, msg.guild, [P.ManageMessages], msg.channel)) return; // staff are exempt
  const c = cfgOf(ctx, msg.guild.id);
  const text = msg.content || '';
  let reason = null;
  if (c.links && phishing(text, c.blockedDomains)) reason = 'لينك مشبوه';
  else if ((c.invites || c.streamshield) && inviteCode(text) && !msg.guild.invites?.cache.has(inviteCode(text))) reason = 'دعوة لسيرفر تاني';
  else if (c.streamshield && hasIp(text)) reason = 'IP وإحنا لايف';
  else if (c.badwords && badWord(text, c.words)) reason = 'كلمة ممنوعة';
  let flood = false;
  if (c.antispam && !edit) {
    const key = `${msg.guild.id}:${msg.author.id}`;
    const now = msg.createdTimestamp ?? Date.now();
    const recent = (spam.get(key) || []).filter((x) => now - x.t < c.spamWindowSec * 1000);
    recent.push({ t: now, text });
    spam.set(key, recent);
    if (spam.size > 2000) spam.delete(spam.keys().next().value);
    const same = text && recent.filter((x) => x.text === text).length >= 4;
    const mentions = (msg.mentions?.users?.size ?? 0) + (msg.mentions?.roles?.size ?? 0);
    if (recent.length >= c.spamCount || same || mentions > 6) { flood = true; reason ??= 'سبام'; spam.delete(key); }
  }
  if (!reason) return;
  await msg.delete().catch(() => {});
  if (flood && !hierarchyBlocksBot(msg.member, msg.guild)) await msg.member.timeout(c.spamTimeoutMin * 60_000, reason).catch(() => {});
  addCase(ctx, msg.guild, 'auto', msg.author.id, ctx.client.user.id, reason);
  await post(ctx, c.alertChannelId, { content: `🛡️ ${reason}: <@${msg.author.id}> في <#${msg.channel.id}>` });
}
const hierarchyBlocksBot = (m, guild) => m.id === guild.ownerId || Boolean(guild.members.me && rank(guild.members.me.roles.highest, m.roles.highest) <= 0);

export async function onJoin(ctx, member, now = Date.now()) {
  const gid = member.guild.id;
  const c = cfgOf(ctx, gid);
  const quarantine = (why_) => member.timeout?.(60 * 60_000, why_).catch(() => {});
  if (c.minAccountDays && now - member.user.createdTimestamp < c.minAccountDays * 86_400_000) {
    await quarantine('new account');
    await post(ctx, c.alertChannelId, { content: `🛡️ حساب جديد: <@${member.id}> (تايم أوت ساعة)` });
  }
  if (!c.antiraid) return;
  const list = (joins.get(gid) || []).filter((t) => now - t < c.raidWindowSec * 1000);
  list.push(now);
  joins.set(gid, list);
  if (list.length >= c.raidJoins && !(raid.get(gid) > now)) {
    await post(ctx, c.alertChannelId, { content: `🚨 ${list.length} دخلوا في ${c.raidWindowSec} ثانية. ممكن ريد. /mod panic لو محتاج.` });
    raid.set(gid, now + 600_000);
  }
  if (raid.get(gid) > now && c.raidAction === 'timeout') await quarantine('raid protection');
}

const keepDays = (ctx) => { const d = Number(ctx.config?.keep_case_days ?? 180); return Number.isFinite(d) && d >= 0 ? d : 180; };
/** Erases the cases that outlived /forgetme once they are old enough. */
function expireKept(ctx) {
  const before = Date.now() - keepDays(ctx) * 86_400_000;
  for (const r of st.list('case')) if (r.data.kept && r.ts <= before) st.del('case', r.guild, r.id);
}
let expiry;

export default {
  name: 'moderation',
  intents: [G.Guilds, G.GuildMembers, G.GuildMessages, G.MessageContent],
  permissions: [P.ModerateMembers, P.KickMembers, P.BanMembers, P.ManageMessages, P.ManageChannels, P.ManageRoles, P.ReadMessageHistory],
  commands: [command('mod', 'أدوات الإدارة', 'mod', actions)],
  actions,
  events: { messageCreate: (ctx, m) => onMessage(ctx, m), messageUpdate: (ctx, old, m) => (old.content !== m.content ? onMessage(ctx, m, { edit: true }) : null), guildMemberAdd: (ctx, m) => onJoin(ctx, m) },
  async init(ctx) {
    st = store(ctx, 'moderation'); spam.clear(); joins.clear(); raid.clear();
    expireKept(ctx);
    clearInterval(expiry);
    expiry = setInterval(() => expireKept(ctx), 6 * 3_600_000);
    expiry.unref?.();
    ctx.bus?.on('stream.live', ({ guildId, live = true } = {}) => { if (guildId) setSetting(st, guildId, { streamshield: live }); });
  },
  async stop() { clearInterval(expiry); },
  /** Active cases stay after /forgetme (user id, action, reason, date only) and are erased when they are `keep_case_days` old. */
  async forget(userId, ctx) {
    const days = keepDays(ctx);
    const active = st.list('case').filter((r) => r.user === userId && Date.now() - r.ts < days * 86_400_000);
    st.forgetUser(userId);
    for (const r of active) st.put('case', r.guild, r.id, { type: r.data.type, mod: '0', reason: r.data.reason, at: r.data.at, kept: true }, userId, r.ts);
    for (const r of st.list('case')) if (r.data.mod === userId) st.put('case', r.guild, r.id, { ...r.data, mod: '0' }, r.user, r.ts);
    for (const k of spam.keys()) if (k.endsWith(`:${userId}`)) spam.delete(k);
    if (!active.length) return {};
    return { kept: {
      ar: `فضل ${active.length} من قرارات الإدارة عليك (رقم حسابك، القرار، السبب، والتاريخ بس) عشان أمان السيرفر، وهتتمسح لوحدها بعد ${days} يوم من تاريخها.`,
      en: `${active.length} moderation case(s) about you stay (only your user ID, the action, the reason and the date) to keep the server safe. Each is deleted ${days} days after its date.`,
    } };
  },
};
