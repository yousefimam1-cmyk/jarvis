import { GatewayIntentBits as G } from 'discord.js';
import { P, I, C, ok, no, QUIET, store, settings, setSetting, findChannel, action, command, every, textChannel } from '../utility/lib.js';

const DEFAULTS = { channelId: null, retentionDays: 14 };
let st, stopTick;
const cfgOf = (ctx, gid) => settings(st, ctx, gid, DEFAULTS);
const clip = (s) => (s ? String(s).slice(0, 900) : '(مش متاح)');

/**
 * Entries live only as messages in the log channel; the database keeps just their ids
 * (with whom they are about) so they can be deleted after the retention period or on /forgetme.
 */
export async function write(ctx, guildId, userId, content) {
  const id = cfgOf(ctx, guildId).channelId;
  const ch = await textChannel(ctx, id);
  if (!ch?.send) return;
  const msg = await ch.send({ content: content.slice(0, 2000), allowedMentions: QUIET }).catch(() => null);
  if (msg) st.put('entry', guildId, msg.id, { channelId: id }, userId ?? null);
}
async function remove(ctx, row) {
  const ch = await textChannel(ctx, row.data.channelId);
  try { await ch?.messages.delete(row.id); } catch (e) { if (e.code !== 10008) return false; } // 10008 = already gone
  st.del('entry', row.guild, row.id);
  return true;
}
export async function tick(ctx, now = Date.now()) {
  let budget = 30; // gentle with the API
  for (const r of st.list('entry')) {
    if (!budget) break;
    if (now - r.ts > cfgOf(ctx, r.guild).retentionDays * 86_400_000) { await remove(ctx, r); budget--; }
  }
}

const actions = [
  action('log.channel', 'قناة السجل ومدة الحفظ', { channel: C('القناة'), days: I('أيام الحفظ', 1, 90) }, ['channel'], async (a, { guild }) => {
    const ch = findChannel(guild, a.channel);
    if (!ch?.send) return no('مش لاقي القناة.', 'No such channel.');
    setSetting(st, guild.id, { channelId: ch.id, ...(a.days ? { retentionDays: a.days } : {}) });
    return ok('السجل شغال.', 'Logging on.');
  }, { level: 'mod', perms: [P.ManageGuild] }),
  action('log.off', 'اقفل السجل', {}, [], async (_a, { guild }) => {
    setSetting(st, guild.id, { channelId: null });
    return ok('اتقفل.', 'Logging off.');
  }, { level: 'mod', perms: [P.ManageGuild], danger: 'confirm' }),
];

const events = {
  messageDelete: (ctx, m) => {
    if (!m.guild || m.author?.bot || m.channel.id === cfgOf(ctx, m.guild.id).channelId) return;
    return write(ctx, m.guild.id, m.author?.id, `🗑️ رسالة اتمسحت في <#${m.channel.id}>${m.author ? ` من <@${m.author.id}>` : ''}\n${clip(m.content)}`);
  },
  messageUpdate: (ctx, a, b) => {
    if (!b.guild || b.author?.bot || a.content === b.content || (a.partial && !b.editedTimestamp)) return;
    return write(ctx, b.guild.id, b.author?.id, `✏️ <@${b.author?.id}> عدّل في <#${b.channel.id}>\nقبل: ${clip(a.content)}\nبعد: ${clip(b.content)}`);
  },
  guildMemberAdd: (ctx, m) => write(ctx, m.guild.id, m.id, `📥 دخل <@${m.id}> (${m.user.username})`),
  guildMemberRemove: (ctx, m) => write(ctx, m.guild.id, m.id, `📤 خرج <@${m.id}> (${m.user.username})`),
  voiceStateUpdate: (ctx, a, b) => {
    if (a.channelId === b.channelId || b.member?.user.bot) return;
    const what = !a.channelId ? `دخل <#${b.channelId}>` : !b.channelId ? `خرج من <#${a.channelId}>` : `اتنقل من <#${a.channelId}> لـ <#${b.channelId}>`;
    return write(ctx, b.guild.id, b.id, `🔊 <@${b.id}> ${what}`);
  },
};

export default {
  name: 'logs',
  intents: [G.Guilds, G.GuildMembers, G.GuildMessages, G.MessageContent, G.GuildVoiceStates],
  permissions: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory],
  commands: [command('log', 'السجل', 'mod', actions)],
  actions,
  events,
  async init(ctx) {
    st = store(ctx, 'logs');
    ctx.bus?.on('modlog', ({ guildId, userId, text }) => write(ctx, guildId, userId, `🛡️ ${text}`).catch(() => {}));
    stopTick = every(60_000, (now) => tick(ctx, now), ctx.log);
    this.ctx = ctx;
  },
  async stop() { stopTick?.(); },
  async forget(userId, ctx) {
    for (const r of st.list('entry')) if (r.user === userId) { if (!(await remove(ctx ?? this.ctx, r))) st.del('entry', r.guild, r.id); }
  },
};
