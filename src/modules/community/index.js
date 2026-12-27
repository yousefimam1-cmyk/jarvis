import { GatewayIntentBits as G, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, Partials } from 'discord.js';
import { randomInt } from 'node:crypto';
import { FIRST } from '../memory/index.js';
import { P, S, I, B, U, C, R, ok, no, DENIED, QUIET, store, settings, setSetting, limiter, findMember, findChannel, findRole, safeRole, has, isOwner, action, command, every, post, textChannel } from '../utility/lib.js';

const DEFAULTS = { welcomeChannelId: null, welcomeText: 'نورت يا {user}! 👋', autoRoles: [], starChannelId: null, starThreshold: 3, suggestChannelId: null, birthdayChannelId: null };
let st, stopTick;
let postLimit = limiter(3, 60_000);
const cfgOf = (ctx, gid) => settings(st, ctx, gid, DEFAULTS);
const inviteCache = new Map(); // guild -> Map(code -> uses)

const btn = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label.slice(0, 80)).setStyle(style);
const rows = (buttons) => {
  const out = [];
  for (let i = 0; i < buttons.length && out.length < 5; i += 5) out.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
  return out;
};
const canPost = (member, guild, ch) => Boolean(ch?.send) && has(member, guild, [P.ViewChannel, P.SendMessages], ch);
const send = (ch, content, components = []) => ch.send({ content: content.slice(0, 2000), components, allowedMentions: QUIET });
const tooFast = () => no('استنى شوية.', 'Slow down a bit.');

/* ----- polls ----- */
const pollText = (p) => {
  const counts = p.options.map((_, i) => Object.values(p.votes).filter((v) => v === i).length);
  return `📊 **${p.question}**\n${p.options.map((o, i) => `${i + 1}. ${o} — ${counts[i]}`).join('\n')}`;
};
async function createPoll(guild, channel, userId, question, options) {
  const id = st.nextId('poll', guild.id);
  const poll = { question, options, votes: {} };
  const msg = await send(channel, pollText(poll), rows(options.map((o, i) => btn(`community:poll:${id}:${i}`, o))));
  st.put('poll', guild.id, id, { ...poll, channelId: channel.id, messageId: msg.id }, userId);
  return id;
}

/* ----- giveaways ----- */
export function pickWinners(entrants, n, exclude = []) {
  const pool = [...new Set(entrants)].filter((id) => !exclude.includes(id));
  const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(randomInt(pool.length), 1)[0]);
  return out;
}
/** Only people still in the server, never bots, holding the required role if one was set. */
async function eligible(guild, g) {
  const ids = [];
  for (const id of g.entrants) {
    const m = guild.members.cache.get(id) ?? await guild.members.fetch(id).catch(() => null);
    if (m && !m.user.bot && (!g.roleId || m.roles.cache.has(g.roleId))) ids.push(id);
  }
  return ids;
}
async function draw(ctx, guild, id, reroll = false) {
  const g = st.get('give', guild.id, id);
  if (!g) return no('مفيش جيف أواي بالرقم ده.', 'No such giveaway.');
  if (reroll !== Boolean(g.ended)) return reroll ? no('لسه ماخلصش.', 'Still running.') : no('خلص خلاص.', 'Already ended.');
  const winners = pickWinners(await eligible(guild, g), reroll ? 1 : g.winners, g.won || []);
  st.put('give', guild.id, id, { ...g, ended: true, won: [...(g.won || []), ...winners] }, g.host);
  const text = winners.length ? `🎉 مبروك ${winners.map((w) => `<@${w}>`).join(' ')} كسبت **${g.prize}**` : `مفيش مشاركين مؤهلين لـ **${g.prize}**.`;
  await post(ctx, g.channelId, { content: text, allowedMentions: { users: winners } });
  return ok(text, text);
}

const mod = (name, desc, props, required, run, perms = [P.ManageGuild]) => action(`setup.${name}`, desc, props, required, run, { level: 'mod', perms });
const channelSetting = (name, desc, key, extra = {}, map = () => ({})) => mod(name, desc, { channel: C('القناة'), ...extra }, ['channel'], async (a, { guild }) => {
  const ch = findChannel(guild, a.channel);
  if (!ch?.send) return no('مش لاقي القناة.', 'No such text channel.');
  setSetting(st, guild.id, { [key]: ch.id, ...map(a) });
  return ok('اتحفظ.', 'Saved.');
});

const social = (name, desc, props, required, run, opts) => action(`community.${name}`, desc, props, required, run, opts);
const give = (name, desc, props, required, run) => action(`giveaway.${name}`, desc, props, required, run, { level: 'mod', perms: [P.ManageGuild] });

const actions = [
  social('poll', 'تصويت', { question: S('السؤال'), options: S('الاختيارات مفصولة بـ |') }, ['question', 'options'], async (a, { member, guild, channel }) => {
    const options = a.options.split('|').map((s) => s.trim().slice(0, 60)).filter(Boolean).slice(0, 10);
    if (options.length < 2) return no('محتاج اختيارين على الأقل.', 'Need two options.');
    if (!canPost(member, guild, channel)) return DENIED();
    if (!postLimit(member.id)) return tooFast();
    const id = await createPoll(guild, channel, member.id, a.question.slice(0, 200), options);
    return ok(`التصويت #${id} نزل.`, `Poll #${id} posted.`, { private: true });
  }),
  social('suggest', 'اقتراح', { text: S('اقتراحك') }, ['text'], async (a, { member, guild, channel }, ctx) => {
    const ch = (await textChannel(ctx, cfgOf(ctx, guild.id).suggestChannelId)) || channel;
    if (!canPost(member, guild, ch)) return DENIED();
    if (!postLimit(member.id)) return tooFast();
    const id = st.nextId('sugg', guild.id);
    const msg = await send(ch, `💡 اقتراح #${id} من <@${member.id}>\n${a.text.slice(0, 1500)}`, rows([btn(`community:vote:${id}:up`, '👍 0'), btn(`community:vote:${id}:down`, '👎 0')]));
    st.put('sugg', guild.id, id, { channelId: ch.id, messageId: msg.id, votes: {} }, member.id);
    return ok('اقتراحك وصل.', 'Suggestion posted.', { private: true });
  }),
  social('birthday', 'سجل عيد ميلادك (يوم وشهر بس)', { day: I('اليوم', 1, 31), month: I('الشهر', 1, 12) }, ['day', 'month'], async (a, { member, guild }) => {
    if (new Date(Date.UTC(2024, a.month - 1, a.day)).getUTCDate() !== a.day) return no('التاريخ ده مش موجود.', 'No such date.');
    st.put('bday', guild.id, member.id, { day: a.day, month: a.month }, member.id);
    return ok('سجلته 🎂 (/community nobirthday يمسحه).', 'Saved.', { private: true });
  }),
  social('nobirthday', 'امسح عيد ميلادي', {}, [], async (_a, { member, guild }) => {
    st.del('bday', guild.id, member.id);
    return ok('اتمسح.', 'Removed.', { private: true });
  }),
  social('lfg', 'مين يلعب؟', { game: S('اللعبة'), slots: I('العدد المطلوب', 2, 20) }, ['game', 'slots'], async (a, { member, guild, channel }) => {
    if (!canPost(member, guild, channel)) return DENIED();
    if (!postLimit(member.id)) return tooFast();
    const id = st.nextId('lfg', guild.id);
    const l = { game: a.game.slice(0, 80), slots: a.slots, joined: [member.id] };
    await send(channel, lfgText(l), rows([btn(`community:lfg:${id}:join`, 'أنا معاك', ButtonStyle.Success), btn(`community:lfg:${id}:leave`, 'خروج')]));
    st.put('lfg', guild.id, id, l, member.id);
    return ok('نزلتها.', 'Posted.', { private: true });
  }),
  social('invites', 'مين جاب ناس أكتر', {}, [], async (_a, { guild }) => {
    const top = st.list('invite', guild.id).sort((x, y) => y.data.count - x.data.count).slice(0, 10);
    const t = top.map((r, i) => `${i + 1}. <@${r.user}> — ${r.data.count}`).join('\n') || 'لسه مفيش.';
    return ok(t, t);
  }),
  social('remember', 'احفظ جملة للذكرى', { quote: S('الجملة'), who: U('مين قالها') }, ['quote'], async (a, { member, guild, channel, source }, ctx) => {
    // "remember that my main is Jinx" is about the speaker: private memory, not the public quotes
    if (source !== 'slash' && !a.who && FIRST.test(a.quote) && ctx.actions?.has('memory.remember')) return ctx.actions.invoke('memory.remember', { text: a.quote }, { member, guild, channel, source });
    const id = st.nextId('quote', guild.id);
    const who = a.who ? findMember(guild, a.who)?.id : null;
    st.put('quote', guild.id, id, { quote: a.quote.slice(0, 500), by: member.id, who }, who ?? member.id);
    return ok(`حفظتها (#${id}).`, `Saved (#${id}).`);
  }),
  social('quote', 'هات ذكرى', { number: I('رقم معين', 1) }, [], async (a, { guild }) => {
    const all = st.list('quote', guild.id);
    const r = a.number ? all.find((x) => x.id === String(a.number)) : all[all.length ? randomInt(all.length) : 0];
    if (!r) return no('مفيش حاجة محفوظة.', 'Nothing saved.');
    const t = `"${r.data.quote}"${r.data.who ? ` — <@${r.data.who}>` : ''} (#${r.id})`;
    return ok(t, t);
  }),
  social('unquote', 'امسح ذكرى بتاعتك', { number: I('رقمها', 1) }, ['number'], async (a, { member, guild }) => {
    const r = st.row('quote', guild.id, a.number);
    if (!r) return no('مش موجودة.', 'Not found.');
    if (![r.user, r.data.by].includes(member.id) && !has(member, guild, [P.ManageMessages])) return DENIED();
    st.del('quote', guild.id, a.number);
    return ok('اتمسحت.', 'Deleted.');
  }),
  social('badges', 'الأوسمة', { user: U('مين') }, [], async (a, { member, guild }) => {
    const id = a.user ? findMember(guild, a.user)?.id : member.id;
    const list = st.get('badge', guild.id, id) || [];
    const t = list.length ? `<@${id}>: ${list.join(' · ')}` : 'لسه مفيش أوسمة.';
    return ok(t, t);
  }),

  mod('badge', 'ادي أو شيل وسام', { user: U('مين'), name: S('اسم الوسام'), remove: B('شيله؟') }, ['user', 'name'], async (a, { guild }) => {
    const m = findMember(guild, a.user);
    if (!m) return no('مش لاقيه.', 'Not found.');
    const name = a.name.slice(0, 40);
    const list = (st.get('badge', guild.id, m.id) || []).filter((x) => x !== name);
    if (!a.remove) list.push(name);
    st.put('badge', guild.id, m.id, list.slice(-20), m.id);
    return ok('تمام.', 'Done.');
  }),
  channelSetting('welcome', 'قناة ورسالة الترحيب', 'welcomeChannelId', { message: S('الرسالة، {user} مكان الاسم') }, (a) => (a.message ? { welcomeText: a.message.slice(0, 500) } : {})),
  channelSetting('starboard', 'قناة النجوم', 'starChannelId', { stars: I('كام ⭐', 1, 50) }, (a) => (a.stars ? { starThreshold: a.stars } : {})),
  channelSetting('suggestions', 'قناة الاقتراحات', 'suggestChannelId'),
  channelSetting('birthdays', 'قناة أعياد الميلاد', 'birthdayChannelId'),
  mod('autorole', 'رتبة تتضاف لكل عضو جديد', { role: R('الرتبة'), remove: B('شيلها؟') }, ['role'], async (a, { member, guild }, ctx) => {
    const role = findRole(guild, a.role);
    if (!role) return no('مش لاقي الرتبة.', 'No such role.');
    if (!a.remove && !safeRole(role, member, guild)) return no('مينفعش أوزع الرتبة دي.', 'I will not hand out that role.');
    const list = cfgOf(ctx, guild.id).autoRoles.filter((x) => x !== role.id);
    if (!a.remove) list.push(role.id);
    setSetting(st, guild.id, { autoRoles: list });
    return ok('تمام.', 'Done.');
  }, [P.ManageRoles]),
  mod('rolepanel', 'لوحة أزرار للرتب', { roles: S('الرتب مفصولة بفاصلة'), title: S('العنوان') }, ['roles'], async (a, { member, guild, channel }) => {
    const roles = (a.roles.match(/<@&\d+>|[^,،<]+/g) || []).filter((x) => x.trim()).map((x) => findRole(guild, x.trim()));
    if (!roles.length || roles.length > 25 || roles.some((r) => !safeRole(r, member, guild))) return no('فيه رتبة مش موجودة أو مينفعش أوزعها.', 'A role is missing or unsafe.');
    if (!canPost(member, guild, channel)) return DENIED();
    await send(channel, a.title || 'اختار رتبك 👇', rows(roles.map((r) => btn(`community:role:${r.id}`, r.name))));
    for (const r of roles) st.put('panelrole', guild.id, r.id, { by: member.id });
    return ok('اللوحة نزلت.', 'Panel posted.', { private: true });
  }, [P.ManageRoles]),
  mod('suggestion', 'اقبل أو ارفض اقتراح', { number: I('رقمه', 1), approve: B('مقبول؟') }, ['number', 'approve'], async (a, { guild }, ctx) => {
    const s = st.get('sugg', guild.id, a.number);
    if (!s) return no('مش موجود.', 'Not found.');
    await post(ctx, s.channelId, { content: `اقتراح #${a.number}: ${a.approve ? '✅ مقبول' : '❌ مرفوض'}` });
    return ok('تمام.', 'Done.');
  }),

  give('start', 'ابدأ جيف أواي', { prize: S('الجايزة'), minutes: I('المدة بالدقايق', 1, 20160), winners: I('عدد الفايزين', 1, 20), role: R('لازم تكون معاه الرتبة') }, ['prize', 'minutes'], async (a, { member, guild, channel }) => {
    if (!canPost(member, guild, channel)) return DENIED();
    const role = a.role ? findRole(guild, a.role) : null;
    if (a.role && !role) return no('مش لاقي الرتبة.', 'No such role.');
    const id = st.nextId('give', guild.id);
    const g = { prize: a.prize.slice(0, 200), winners: a.winners ?? 1, roleId: role?.id ?? null, ends: Date.now() + a.minutes * 60_000, entrants: [], channelId: channel.id, host: member.id };
    await send(channel, `🎁 **${g.prize}** — جيف أواي #${id}\nبيخلص <t:${Math.floor(g.ends / 1000)}:R> · الفايزين: ${g.winners}\nمن غير أي رسوم.`, rows([btn(`community:give:${id}`, '🎉 دخلني', ButtonStyle.Success)]));
    st.put('give', guild.id, id, g, member.id);
    return ok(`الجيف أواي #${id} بدأ.`, `Giveaway #${id} started.`, { private: true });
  }),
  give('end', 'خلّص الجيف أواي دلوقتي', { number: I('رقمه', 1) }, ['number'], async (a, { guild }, ctx) => draw(ctx, guild, a.number)),
  give('reroll', 'اسحب فايز تاني', { number: I('رقمه', 1) }, ['number'], async (a, { guild }, ctx) => draw(ctx, guild, a.number, true)),
];

const lfgText = (l) => `🎮 **${l.game}** (${l.joined.length}/${l.slots})\n${l.joined.map((x) => `<@${x}>`).join(' ')}${l.joined.length >= l.slots ? '\nالعدد اكتمل، يلا!' : ''}`;

export async function onComponent(i, ctx) {
  if (!i.isButton?.() || !i.guild) return;
  const [, kind, id, arg] = i.customId.split(':');
  const gid = i.guild.id; const uid = i.user.id;
  const say = (content) => i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: QUIET });
  if (kind === 'role') {
    const role = i.guild.roles.cache.get(id);
    if (!st.get('panelrole', gid, id) || !safeRole(role, null, i.guild)) return say('الرتبة دي مبقتش متاحة.');
    const had = i.member.roles.cache.has(id);
    await (had ? i.member.roles.remove(id) : i.member.roles.add(id));
    return say(had ? `شلت ${role.name}.` : `ضفت ${role.name}.`);
  }
  if (kind === 'poll') {
    const p = st.row('poll', gid, id);
    if (!p || !p.data.options[Number(arg)]) return say('التصويت ده خلص.');
    p.data.votes[uid] = Number(arg);
    st.put('poll', gid, id, p.data, p.user, p.ts);
    return i.update({ content: pollText(p.data), allowedMentions: QUIET });
  }
  if (kind === 'vote') {
    const s = st.row('sugg', gid, id);
    if (!s) return say('الاقتراح ده اتمسح.');
    s.data.votes[uid] = arg;
    st.put('sugg', gid, id, s.data, s.user, s.ts);
    const n = (v) => Object.values(s.data.votes).filter((x) => x === v).length;
    return i.update({ components: rows([btn(`community:vote:${id}:up`, `👍 ${n('up')}`), btn(`community:vote:${id}:down`, `👎 ${n('down')}`)]) });
  }
  if (kind === 'lfg') {
    const l = st.row('lfg', gid, id);
    if (!l) return say('خلصت.');
    const d = l.data;
    if (arg === 'leave') d.joined = d.joined.filter((x) => x !== uid);
    else if (!d.joined.includes(uid)) { if (d.joined.length >= d.slots) return say('العدد اكتمل.'); d.joined.push(uid); }
    st.put('lfg', gid, id, d, l.user, l.ts);
    return i.update({ content: lfgText(d), allowedMentions: QUIET });
  }
  if (kind === 'give') {
    const g = st.row('give', gid, id);
    if (!g || g.data.ended || Date.now() > g.data.ends) return say('الجيف أواي خلص.');
    if (i.user.bot) return say('لا.');
    if (g.data.roleId && !i.member.roles.cache.has(g.data.roleId)) return say('محتاج الرتبة المطلوبة.');
    if (!g.data.entrants.includes(uid)) g.data.entrants.push(uid);
    st.put('give', gid, id, g.data, g.user, g.ts);
    return say(`دخلت ✅ (${g.data.entrants.length} مشارك)`);
  }
}

export async function onJoin(ctx, member) {
  const c = cfgOf(ctx, member.guild.id);
  if (!member.user.bot) {
    for (const id of c.autoRoles) {
      const role = member.guild.roles.cache.get(id);
      if (safeRole(role, null, member.guild)) await member.roles.add(role).catch(() => {});
    }
  }
  if (c.welcomeChannelId && !member.user.bot) {
    await post(ctx, c.welcomeChannelId, {
      content: c.welcomeText.replaceAll('{user}', `<@${member.id}>`),
      embeds: [{ title: `أهلاً ${member.displayName}`, description: `إنت العضو رقم ${member.guild.memberCount} في ${member.guild.name}`, color: 0xff7a00, thumbnail: { url: member.user.displayAvatarURL() } }],
      allowedMentions: { users: [member.id] },
    });
  }
  const before = inviteCache.get(member.guild.id);
  const now = await readInvites(member.guild);
  if (!before || !now) return;
  const used = [...now].find(([code, v]) => v.uses > (before.get(code)?.uses ?? 0))?.[1];
  if (used?.inviter && !member.user.bot) {
    const cur = st.get('invite', member.guild.id, used.inviter)?.count ?? 0;
    st.put('invite', member.guild.id, used.inviter, { count: cur + 1 }, used.inviter);
  }
}
async function readInvites(guild) {
  const list = await guild.invites?.fetch().catch(() => null);
  if (!list) return null;
  const map = new Map([...list.values()].map((i) => [i.code, { uses: i.uses, inviter: i.inviterId }]));
  inviteCache.set(guild.id, map);
  return map;
}

export async function onReaction(ctx, reaction, user) {
  if (user.bot || reaction.emoji.name !== '⭐') return;
  if (reaction.partial) await reaction.fetch().catch(() => null);
  const msg = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
  if (!msg?.guild) return;
  const c = cfgOf(ctx, msg.guild.id);
  if (!c.starChannelId || msg.channel.id === c.starChannelId || msg.author.bot || st.get('star', msg.guild.id, msg.id)) return;
  // never copy a message out of a channel everyone cannot read
  if (!msg.channel.permissionsFor?.(msg.guild.id)?.has(P.ViewChannel)) return;
  const voters = await reaction.users.fetch();
  if ([...voters.values()].filter((u) => !u.bot && u.id !== msg.author.id).length < c.starThreshold) return;
  st.put('star', msg.guild.id, msg.id, {}, msg.author.id);
  const out = await post(ctx, c.starChannelId, { embeds: [{ author: { name: msg.member?.displayName ?? msg.author.username }, description: `${(msg.content || '').slice(0, 1500)}\n\n[الرسالة](${msg.url})`, image: msg.attachments?.first?.() ? { url: msg.attachments.first().url } : undefined, color: 0xffcc00 }] });
  if (out) st.put('star', msg.guild.id, msg.id, { post: out.id, channelId: c.starChannelId }, msg.author.id);
}

export async function tick(ctx, now = Date.now()) {
  for (const g of st.list('give')) {
    const guild = ctx.client.guilds.cache.get(g.guild);
    if (guild && !g.data.ended && now >= g.data.ends) await draw(ctx, guild, g.id);
  }
  // birthdays: once a day, after 10:00 Riyadh time
  const local = new Date(now + 3 * 3600_000);
  if (local.getUTCHours() < 10) return;
  const today = local.toISOString().slice(0, 10);
  for (const guild of ctx.client.guilds.cache.values()) {
    const c = cfgOf(ctx, guild.id);
    if (!c.birthdayChannelId || st.get('bdaysent', guild.id, today)) continue;
    const who = st.list('bday', guild.id).filter((r) => r.data.day === local.getUTCDate() && r.data.month === local.getUTCMonth() + 1).map((r) => r.user);
    st.put('bdaysent', guild.id, today, true);
    if (who.length) await post(ctx, c.birthdayChannelId, { content: `🎂 كل سنة وانتوا طيبين ${who.map((w) => `<@${w}>`).join(' ')}`, allowedMentions: { users: who } });
  }
}

export default {
  name: 'community',
  intents: [G.Guilds, G.GuildMembers, G.GuildInvites, G.GuildMessages, G.GuildMessageReactions, G.MessageContent],
  partials: [Partials.Message, Partials.Reaction, Partials.Channel],
  permissions: [P.ManageRoles, P.ManageGuild, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory],
  commands: [command('community', 'تصويت واقتراحات وذكريات', 'everyone', actions.filter((a) => a.name.startsWith('community.'))),
    command('setup', 'إعدادات المجتمع', 'mod', actions.filter((a) => a.name.startsWith('setup.'))),
    command('giveaway', 'جيف أواي', 'mod', actions.filter((a) => a.name.startsWith('giveaway.')))],
  actions,
  onComponent,
  events: { guildMemberAdd: onJoin, messageReactionAdd: onReaction },
  async init(ctx) {
    st = store(ctx, 'community'); postLimit = limiter(3, 60_000); inviteCache.clear();
    ctx.bus?.on('match.ended', async ({ guildId, channelId, players }) => {
      const guild = ctx.client.guilds.cache.get(guildId);
      const ch = await textChannel(ctx, channelId);
      const names = (players || []).map((id) => guild?.members.cache.get(id)?.displayName).filter(Boolean).slice(0, 10);
      if (ch?.send && names.length > 1) await createPoll(guild, ch, null, 'مين MVP الماتش؟ 🏆', names).catch(() => {});
    });
    const warm = () => Promise.all([...(ctx.client.guilds?.cache.values() ?? [])].map(readInvites));
    if (ctx.client.isReady?.()) warm().catch(() => {}); else ctx.client.once?.('clientReady', () => warm().catch(() => {}));
    stopTick = every(30_000, (now) => tick(ctx, now), ctx.log);
  },
  async stop() { stopTick?.(); },
  async forget(userId) {
    st.forgetUser(userId);
    for (const kind of ['poll', 'sugg', 'give', 'lfg', 'quote', 'panelrole']) {
      for (const r of st.list(kind)) {
        const d = r.data;
        delete d.votes?.[userId];
        for (const k of ['entrants', 'won', 'joined']) if (d[k]) d[k] = d[k].filter((x) => x !== userId);
        for (const k of ['by', 'host', 'who']) if (d[k] === userId) d[k] = null;
        st.put(kind, r.guild, r.id, d, r.user, r.ts);
      }
    }
  },
};
