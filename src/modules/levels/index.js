import { GatewayIntentBits as G, ChannelType } from 'discord.js';
import { randomInt } from 'node:crypto';
import { P, I, B, U, R, C, ok, no, store, settings, setSetting, findChannel, findMember, findRole, safeRole, action, command, every, post } from '../utility/lib.js';

const DEFAULTS = { textMin: 15, textMax: 25, textCooldownSec: 60, voicePerMin: 10, announceChannelId: null };
let st, stopTick;
const lastText = new Map();
const cfgOf = (ctx, gid) => settings(st, ctx, gid, DEFAULTS);

export const xpFor = (level) => { let t = 0; for (let l = 0; l < level; l++) t += 5 * l * l + 50 * l + 100; return t; };
export const levelOf = (xp) => { let l = 0; while (xp >= xpFor(l + 1)) l++; return l; };
const blank = () => ({ text: 0, voice: 0, minutes: 0, out: false });
const read = (gid, uid) => st.get('xp', gid, uid) || blank();
const total = (d) => d.text + d.voice;

async function add(ctx, member, field, amount, minutes = 0) {
  const gid = member.guild.id;
  const d = read(gid, member.id);
  if (d.out) return;
  const before = levelOf(total(d));
  d[field] += amount; d.minutes += minutes;
  st.put('xp', gid, member.id, d, member.id);
  const after = levelOf(total(d));
  if (after <= before) return;
  for (const r of st.list('reward', gid)) {
    if (Number(r.id) > after) continue;
    const role = member.guild.roles.cache.get(r.data.roleId);
    if (safeRole(role, null, member.guild) && !member.roles.cache.has(role.id)) await member.roles.add(role).catch(() => {});
  }
  await post(ctx, cfgOf(ctx, gid).announceChannelId, { content: `🆙 <@${member.id}> بقى ليفل ${after}!` });
}

export async function onMessage(ctx, msg, now = Date.now()) {
  if (!msg.guild || msg.author.bot || !msg.member) return;
  const c = cfgOf(ctx, msg.guild.id);
  const key = `${msg.guild.id}:${msg.author.id}`;
  if (now - (lastText.get(key) ?? -Infinity) < c.textCooldownSec * 1000) return;
  lastText.set(key, now);
  if (lastText.size > 5000) lastText.delete(lastText.keys().next().value);
  await add(ctx, msg.member, 'text', randomInt(c.textMin, c.textMax + 1));
}

/** Once a minute: XP only for people who are really there (not muted, not deaf, not alone, not AFK). */
export async function tick(ctx) {
  for (const guild of ctx.client.guilds.cache.values()) {
    const c = cfgOf(ctx, guild.id);
    for (const ch of guild.channels.cache.values()) {
      if (ch.type !== ChannelType.GuildVoice || ch.id === guild.afkChannelId) continue;
      const humans = [...ch.members.values()].filter((m) => !m.user.bot);
      if (humans.length < 2) continue;
      for (const m of humans) if (!m.voice.deaf && !m.voice.mute) await add(ctx, m, 'voice', c.voicePerMin, 1);
    }
  }
}

function card(member, gid) {
  const d = read(gid, member.id);
  const xp = total(d); const lvl = levelOf(xp);
  const need = xpFor(lvl + 1) - xpFor(lvl); const got = xp - xpFor(lvl);
  const filled = Math.floor((got / need) * 12);
  const rank = st.list('xp', gid).filter((r) => total(r.data) > xp).length + 1;
  return { title: `🏅 ${member.displayName}`, color: 0xff7a00, thumbnail: { url: member.user.displayAvatarURL?.() },
    description: `الترتيب: #${rank}\nالليفل: ${lvl}\n${'🟧'.repeat(filled)}${'⬛'.repeat(12 - filled)}\n${got} / ${need} XP\nشات: ${d.text} · فويس: ${d.voice} (${Math.floor(d.minutes / 60)} ساعة)` };
}

const actions = [
  action('level.rank', 'كارت الليفل', { user: U('مين') }, [], async (a, { member, guild }) => {
    const m = a.user ? findMember(guild, a.user) : member;
    if (!m) return no('مش لاقيه.', 'Not found.');
    const e = card(m, guild.id);
    return ok(`${m.displayName}: ليفل ${levelOf(total(read(guild.id, m.id)))}`, `${m.displayName}: level ${levelOf(total(read(guild.id, m.id)))}`, { embeds: [e] });
  }),
  action('level.top', 'الترتيب', {}, [], async (_a, { guild }) => {
    const top = st.list('xp', guild.id).sort((x, y) => total(y.data) - total(x.data)).slice(0, 10);
    const t = top.map((r, i) => `${i + 1}. <@${r.user}> — ليفل ${levelOf(total(r.data))} (${total(r.data)})`).join('\n') || 'لسه مفيش.';
    return ok(t, t);
  }),
  action('level.optout', 'متحسبليش XP (بيمسح اللي فات)', { off: B('وقّف الحساب؟') }, ['off'], async (a, { member, guild }) => {
    st.put('xp', guild.id, member.id, { ...blank(), out: a.off }, member.id);
    return ok(a.off ? 'خلاص، مش هحسب.' : 'رجعت أحسب.', 'Done.', { private: true });
  }),
  action('level.reward', 'رتبة مكافأة عند ليفل', { level: I('الليفل', 1, 200), role: R('الرتبة'), remove: B('شيلها؟') }, ['level'], async (a, { member, guild }) => {
    if (a.remove) { st.del('reward', guild.id, a.level); return ok('اتشالت.', 'Removed.'); }
    const role = findRole(guild, a.role);
    if (!safeRole(role, member, guild)) return no('مينفعش أوزع الرتبة دي.', 'I will not hand out that role.');
    st.put('reward', guild.id, a.level, { roleId: role.id });
    return ok('تمام.', 'Reward set.');
  }, { level: 'mod', perms: [P.ManageRoles] }),
  action('level.reset', 'صفّر XP عضو', { user: U('مين') }, ['user'], async (a, { guild }) => {
    const m = findMember(guild, a.user);
    if (!m) return no('مش لاقيه.', 'Not found.');
    st.del('xp', guild.id, m.id);
    return ok('اتصفر.', 'Reset.');
  }, { level: 'mod', perms: [P.ManageGuild], danger: 'confirm' }),
  action('level.announce', 'قناة إعلان الليفل', { channel: C('القناة') }, ['channel'], async (a, { guild }) => {
    const ch = findChannel(guild, a.channel);
    if (!ch?.send) return no('مش لاقي القناة.', 'No such channel.');
    setSetting(st, guild.id, { announceChannelId: ch.id });
    return ok('تمام.', 'Saved.');
  }, { level: 'mod', perms: [P.ManageGuild] }),
];

export default {
  name: 'levels',
  intents: [G.Guilds, G.GuildMembers, G.GuildMessages, G.GuildVoiceStates],
  permissions: [P.ManageRoles, P.SendMessages, P.EmbedLinks],
  commands: [command('level', 'الليفلات', 'everyone', actions)],
  actions,
  events: { messageCreate: onMessage },
  async init(ctx) { st = store(ctx, 'levels'); lastText.clear(); stopTick = every(60_000, () => tick(ctx), ctx.log); },
  async stop() { stopTick?.(); },
  async forget(userId) { st.forgetUser(userId); },
};
