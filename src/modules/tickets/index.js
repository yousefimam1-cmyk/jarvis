import { GatewayIntentBits as G, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags } from 'discord.js';
import { P, S, U, C, R, ok, no, DENIED, QUIET, store, settings, setSetting, limiter, findMember, findChannel, findRole, has, action, command, textChannel } from '../utility/lib.js';

const DEFAULTS = { categoryId: null, staffRoleId: null, transcriptChannelId: null, maxMessages: 1000 };
let st;
let openLimit = limiter(2, 600_000);
const cfgOf = (ctx, gid) => settings(st, ctx, gid, DEFAULTS);
const isStaff = (ctx, m, guild) => has(m, guild, [P.ManageChannels]) || Boolean(cfgOf(ctx, guild.id).staffRoleId && m.roles.cache.has(cfgOf(ctx, guild.id).staffRoleId));
const current = (guild, channel) => channel && st.row('ticket', guild.id, channel.id);
const none = () => no('ده مش تيكت.', 'This is not a ticket.');

async function open(ctx, member, guild, reason) {
  if (st.list('ticket', guild.id).some((r) => r.user === member.id && guild.channels.cache.has(r.id))) return no('عندك تيكت مفتوح خلاص.', 'You already have an open ticket.');
  if (!openLimit(member.id)) return no('استنى شوية.', 'Too many tickets; wait.');
  const c = cfgOf(ctx, guild.id);
  const n = st.nextId('ticket', guild.id);
  const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles];
  const overwrites = [{ id: guild.id, deny: [P.ViewChannel] }, { id: member.id, allow }, { id: ctx.client.user.id, allow }];
  if (c.staffRoleId && guild.roles.cache.has(c.staffRoleId)) overwrites.push({ id: c.staffRoleId, allow });
  const ch = await guild.channels.create({ name: `ticket-${n}`, type: ChannelType.GuildText, parent: c.categoryId ?? undefined, permissionOverwrites: overwrites });
  st.put('ticket', guild.id, ch.id, { n, reason: String(reason || '').slice(0, 300), claimed: null }, member.id);
  await ch.send({
    content: `أهلاً <@${member.id}>، اكتب مشكلتك هنا.${reason ? `\nالسبب: ${String(reason).slice(0, 300)}` : ''}`,
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tickets:close').setLabel('اقفل التيكت').setStyle(ButtonStyle.Danger))],
    allowedMentions: { users: [member.id] },
  });
  return ok(`فتحتلك <#${ch.id}>.`, `Opened <#${ch.id}>.`, { private: true });
}

/** Plain-text transcript built on the fly; nothing of it is kept in the database. */
export async function transcript(channel, max = 1000) {
  const all = [];
  let before;
  while (all.length < max) {
    const page = await channel.messages.fetch({ limit: 100, before });
    if (!page.size) break;
    const list = [...page.values()];
    all.push(...list);
    before = list.at(-1).id;
    if (page.size < 100) break;
  }
  return all.slice(0, max).reverse().map((m) => {
    const files = [...(m.attachments?.values() ?? [])].map((a) => ` [${a.name}]`).join('');
    return `[${new Date(m.createdTimestamp).toISOString()}] ${m.author.username}: ${m.content}${files}`;
  }).join('\n');
}

async function close(ctx, member, guild, channel) {
  const t = current(guild, channel);
  if (!t) return none();
  if (t.user !== member.id && !isStaff(ctx, member, guild)) return DENIED();
  const c = cfgOf(ctx, guild.id);
  const file = { attachment: Buffer.from(`ticket-${t.data.n}\n${await transcript(channel, c.maxMessages)}`, 'utf8'), name: `ticket-${t.data.n}.txt` };
  const logCh = await textChannel(ctx, c.transcriptChannelId);
  await logCh?.send({ content: `تيكت #${t.data.n} اتقفل بواسطة <@${member.id}>`, files: [file], allowedMentions: QUIET }).catch(() => {});
  const opener = guild.members.cache.get(t.user);
  await opener?.send?.({ content: `التيكت #${t.data.n} اتقفل، ودي نسخة منه.`, files: [file] }).catch(() => {});
  st.del('ticket', guild.id, channel.id);
  await channel.delete(`ticket closed by ${member.id}`);
  return ok('اتقفل.', 'Closed.', { private: true });
}

const actions = [
  action('ticket.open', 'افتح تيكت للإدارة', { reason: S('السبب') }, [], async (a, { member, guild }, ctx) => open(ctx, member, guild, a.reason)),
  action('ticket.close', 'اقفل التيكت ده', {}, [], async (_a, { member, guild, channel }, ctx) => close(ctx, member, guild, channel), { danger: 'confirm' }),
  action('ticket.claim', 'استلم التيكت', {}, [], async (_a, { member, guild, channel }, ctx) => {
    const t = current(guild, channel);
    if (!t) return none();
    if (!isStaff(ctx, member, guild)) return DENIED();
    st.put('ticket', guild.id, channel.id, { ...t.data, claimed: member.id }, t.user, t.ts);
    return ok(`<@${member.id}> معاك في التيكت.`, 'Claimed.');
  }),
  action('ticket.add', 'ضيف حد للتيكت', { user: U('مين') }, ['user'], async (a, { member, guild, channel }, ctx) => {
    if (!current(guild, channel)) return none();
    if (!isStaff(ctx, member, guild)) return DENIED();
    const m = findMember(guild, a.user);
    if (!m) return no('مش لاقيه.', 'Not found.');
    await channel.permissionOverwrites.edit(m.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
    return ok('اتضاف.', 'Added.');
  }),
  action('ticket.panel', 'لوحة "افتح تيكت"', { channel: C('القناة'), staff: R('رتبة الدعم'), transcripts: C('قناة النسخ') }, ['channel'], async (a, { guild }) => {
    const ch = findChannel(guild, a.channel);
    if (!ch?.send) return no('مش لاقي القناة.', 'No such channel.');
    const patch = { categoryId: ch.parentId ?? null };
    if (a.staff) patch.staffRoleId = findRole(guild, a.staff)?.id ?? null;
    if (a.transcripts) patch.transcriptChannelId = findChannel(guild, a.transcripts)?.id ?? null;
    setSetting(st, guild.id, patch);
    await ch.send({ content: 'محتاج حاجة من الإدارة؟ دوس تحت. (المحادثة بتتحفظ كنسخة لما التيكت يتقفل)', components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tickets:open').setLabel('🎫 افتح تيكت').setStyle(ButtonStyle.Primary))] });
    return ok('اللوحة نزلت.', 'Panel posted.');
  }, { level: 'mod', perms: [P.ManageChannels] }),
];

export async function onComponent(i, ctx) {
  if (!i.isButton?.() || !i.guild) return;
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  let res;
  if (i.customId === 'tickets:open') res = await open(ctx, i.member, i.guild);
  else if ((await ctx.confirm(i, 'تقفل التيكت وتمسح القناة؟', i.member)) === true) res = await close(ctx, i.member, i.guild, i.channel);
  else res = no('اتلغى.', 'Cancelled.');
  await i.editReply({ content: res.say_ar, components: [], allowedMentions: QUIET }).catch(() => {}); // channel may be gone
}

export default {
  name: 'tickets',
  intents: [G.Guilds, G.GuildMessages, G.MessageContent],
  permissions: [P.ManageChannels, P.ManageRoles, P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles],
  commands: [command('ticket', 'التيكتات', 'everyone', actions)],
  actions,
  events: { channelDelete: (ctx, ch) => { if (ch.guild) st.del('ticket', ch.guild.id, ch.id); } },
  async init(ctx) { st = store(ctx, 'tickets'); openLimit = limiter(2, 600_000); },
  async stop() {},
  async forget(userId) {
    st.forgetUser(userId);
    for (const r of st.list('ticket')) if (r.data.claimed === userId) st.put('ticket', r.guild, r.id, { ...r.data, claimed: null }, r.user, r.ts);
  },
};
