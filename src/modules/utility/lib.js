// Shared helpers for the server modules (rooms, moderation, community, tickets, levels, events, utility, games, logs).
import { SlashCommandBuilder, PermissionFlagsBits as P, MessageFlags } from 'discord.js';

export { P };
export const ok = (say_ar, say_en, extra) => ({ ok: true, say_ar, say_en, ...extra });
export const no = (say_ar, say_en) => ({ ok: false, say_ar, say_en });
export const DENIED = () => no('معندكش صلاحية للحاجة دي.', 'You do not have permission for that.');
/** Text written by people is data: never let it ping anyone. */
export const QUIET = { parse: [] };

/* ---------- storage: one document table per module ---------- */
export function store(ctx, mod) {
  const t = `${mod}_docs`;
  ctx.db.exec(`CREATE TABLE IF NOT EXISTS ${t}(kind TEXT, guild TEXT, id TEXT, user TEXT, ts INTEGER, data TEXT, PRIMARY KEY(kind,guild,id))`);
  const q = (sql) => ctx.db.prepare(sql.replaceAll('$T', t));
  const row = (r) => r && { id: r.id, guild: r.guild, user: r.user, ts: r.ts, data: JSON.parse(r.data) };
  return {
    get: (kind, guild, id) => row(q('SELECT * FROM $T WHERE kind=? AND guild=? AND id=?').get(kind, guild, String(id)))?.data,
    row: (kind, guild, id) => row(q('SELECT * FROM $T WHERE kind=? AND guild=? AND id=?').get(kind, guild, String(id))),
    put(kind, guild, id, data, user = null, ts = Date.now()) {
      q('INSERT OR REPLACE INTO $T VALUES(?,?,?,?,?,?)').run(kind, guild, String(id), user, ts, JSON.stringify(data));
      return data;
    },
    del: (kind, guild, id) => q('DELETE FROM $T WHERE kind=? AND guild=? AND id=?').run(kind, guild, String(id)).changes > 0,
    list: (kind, guild) => (guild
      ? q('SELECT * FROM $T WHERE kind=? AND guild=? ORDER BY ts, rowid').all(kind, guild)
      : q('SELECT * FROM $T WHERE kind=? ORDER BY ts, rowid').all(kind)).map(row),
    forgetUser: (userId) => q('DELETE FROM $T WHERE user=?').run(userId).changes,
    prune: (kind, before) => q('DELETE FROM $T WHERE kind=? AND ts<?').run(kind, before).changes,
    nextId(kind, guild) {
      const n = (this.get('seq', guild, kind) || 0) + 1;
      this.put('seq', guild, kind, n);
      return n;
    },
  };
}

/** Per-guild settings: code defaults < config file < values set from chat. */
export function settings(st, ctx, guildId, defaults) {
  return { ...defaults, ...(ctx.config || {}), ...(st.get('settings', guildId, 'main') || {}) };
}
export function setSetting(st, guildId, patch) {
  st.put('settings', guildId, 'main', { ...(st.get('settings', guildId, 'main') || {}), ...patch });
}

/* ---------- rate limiting ---------- */
export function limiter(max, windowMs) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const a = (hits.get(key) || []).filter((t) => now - t < windowMs);
    const allowed = a.length < max;
    if (allowed) a.push(now);
    hits.set(key, a);
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
    return allowed;
  };
}

/* ---------- Jarvis's own language choice (Discord has no Arabic locale) ---------- */
import { setPrefs, langOf, aliasOf } from '../../core/lang.js';

export { setPrefs, langOf };

/* ---------- finding people, rooms, roles from ids, mentions, nicknames or spoken names ---------- */
const idOf = (s) => /^(?:<[@#][!&]?)?(\d{3,})>?$/.exec(String(s ?? '').trim())?.[1];
export const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').trim();
function find(guild, kind, cache, ref, names) {
  if (ref == null || ref === '') return null;
  const id = idOf(ref);
  if (id && cache.get(id)) return cache.get(id);
  const want = fold(ref).replace(/^[@#]/, '');
  const aliased = aliasOf(guild.id, kind, want);
  if (aliased && cache.get(aliased)) return cache.get(aliased);
  const all = [...cache.values()];
  const exact = all.filter((x) => names(x).some((n) => fold(n) === want));
  if (exact.length) return exact.length === 1 ? exact[0] : null; // ambiguous = nobody
  const part = want.length > 1 ? all.filter((x) => names(x).some((n) => fold(n).includes(want))) : [];
  return part.length === 1 ? part[0] : null;
}
export const findMember = (guild, ref) => find(guild, 'member', guild.members.cache, ref, (m) => [m.displayName, m.user?.username].filter(Boolean));
export const findChannel = (guild, ref) => find(guild, 'channel', guild.channels.cache, ref, (c) => [c.name]);
export const findRole = (guild, ref) => find(guild, 'role', guild.roles.cache, ref, (r) => [r.name]);

/* ---------- permissions ---------- */
export const isOwner = (member, guild) => member.id === guild.ownerId;
export function has(member, guild, perms, channel) {
  if (isOwner(member, guild)) return true;
  const held = channel?.permissionsFor ? channel.permissionsFor(member) : member.permissions;
  return perms.every((p) => held?.has(p));
}
export const rank = (a, b) => (a.comparePositionTo ? a.comparePositionTo(b) : a.position - b.position);
/** Role hierarchy: may `actor` moderate `target`, and can the bot do it? Returns a refusal or null. */
export function hierarchy(actor, target, guild) {
  if (target.id === actor.id) return no('مينفعش تعمل كده في نفسك.', 'You cannot do that to yourself.');
  if (isOwner(target, guild)) return no('ده صاحب السيرفر.', 'That is the server owner.');
  if (!isOwner(actor, guild) && rank(actor.roles.highest, target.roles.highest) <= 0) {
    return no('رتبته زيك أو أعلى منك.', 'Their role is equal to or above yours.');
  }
  const me = guild.members.me;
  if (me && (target.id === me.id || rank(me.roles.highest, target.roles.highest) <= 0)) {
    return no('رتبتي مش أعلى منه، ارفع رتبة Jarvis.', 'My role is not above theirs.');
  }
  return null;
}
const RISKY = [P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.BanMembers, P.KickMembers,
  P.ManageMessages, P.ModerateMembers, P.ManageWebhooks, P.MentionEveryone, P.MoveMembers, P.ManageNicknames];
/** Roles the bot may hand out automatically: below the bot and the setter, with no staff powers. */
export function safeRole(role, actor, guild) {
  if (!role || role.managed || role.id === guild.id) return false;
  if (RISKY.some((p) => role.permissions.has(p))) return false;
  const me = guild.members.me;
  if (me && rank(me.roles.highest, role) <= 0) return false;
  return !actor || isOwner(actor, guild) || rank(actor.roles.highest, role) > 0;
}

/* ---------- actions and the slash commands generated from them ---------- */
export const S = (description, extra) => ({ type: 'string', description, ...extra });
export const I = (description, minimum, maximum) => ({ type: 'integer', description, minimum, maximum });
export const B = (description) => ({ type: 'boolean', description });
export const U = (description) => S(description, { format: 'user' });
export const C = (description) => S(description, { format: 'channel' });
export const R = (description) => S(description, { format: 'role' });

/**
 * action(name, description, props, required, run, {level, perms, danger})
 * run(args, {member, guild, channel}, ctx). Permissions are checked here as well as in the registry.
 */
export function action(name, description, props, required, run, { level = 'everyone', perms = [], danger = 'none' } = {}) {
  return {
    name, description, level, danger, permissions: perms,
    args: { type: 'object', properties: props, required, additionalProperties: false },
    async run(args = {}, ictx, ctx) {
      const { member, guild } = ictx;
      if (!member || !guild) return no('لازم من جوه السيرفر.', 'Server only.');
      if (level !== 'everyone' && ctx.can && !ctx.can(member, level)) return DENIED();
      if (perms.length && !has(member, guild, perms)) return DENIED();
      for (const k of required) if (args[k] == null || args[k] === '') return no(`ناقص: ${k}`, `Missing: ${k}`);
      for (const [k, p] of Object.entries(props)) {
        const v = args[k];
        if (v == null) continue;
        if (p.type === 'integer' && (!Number.isInteger(v) || v < (p.minimum ?? -Infinity) || v > (p.maximum ?? Infinity))) {
          return no(`قيمة غلط: ${k}`, `Bad value: ${k}`);
        }
        if (p.enum && !p.enum.includes(v)) return no(`قيمة غلط: ${k}`, `Bad value: ${k}`);
      }
      try {
        return await run(args, ictx, ctx);
      } catch (e) {
        ctx.log?.warn?.(`${name} failed: ${e.message}`);
        return no('حصلت مشكلة، اتأكد من صلاحياتي.', 'That failed; check my permissions.');
      }
    },
  };
}

function addOption(sub, key, p, required) {
  const set = (o) => o.setName(key.toLowerCase()).setDescription(p.description.slice(0, 100)).setRequired(required);
  if (p.format === 'user') return sub.addUserOption(set);
  if (p.format === 'channel') return sub.addChannelOption(set);
  if (p.format === 'role') return sub.addRoleOption(set);
  if (p.type === 'boolean') return sub.addBooleanOption(set);
  if (p.type === 'integer' || p.type === 'number') {
    return sub[p.type === 'integer' ? 'addIntegerOption' : 'addNumberOption']((o) => {
      set(o);
      if (p.minimum != null) o.setMinValue(p.minimum);
      if (p.maximum != null) o.setMaxValue(p.maximum);
      return o;
    });
  }
  return sub.addStringOption((o) => (p.enum ? set(o).addChoices(...p.enum.map((v) => ({ name: v, value: v }))) : set(o)));
}

function readOption(o, key, p) {
  if (p.format === 'user') return o.getUser(key)?.id;
  if (p.format === 'channel') return o.getChannel(key)?.id;
  if (p.format === 'role') return o.getRole(key)?.id;
  if (p.type === 'boolean') return o.getBoolean(key);
  if (p.type === 'integer') return o.getInteger(key);
  if (p.type === 'number') return o.getNumber(key);
  return o.getString(key);
}

/** Through the core registry when present (it re-checks level, permissions and asks to confirm). */
export async function invoke(ctx, act, args, ictx) {
  if (ctx.actions?.invoke) return ctx.actions.invoke(act.name, args, ictx);
  if (act.danger === 'confirm') {
    const yes = await ctx.confirm?.(ictx.interaction || ictx.channel, `متأكد؟ (${act.name})`, ictx.member);
    if (yes !== true) return no('اتلغى.', 'Cancelled.');
  }
  return act.run(args, ictx, ctx);
}

/** One slash command per group of actions; `mod.verb` becomes `/name verb`. */
export function command(name, description, level, actions) {
  const data = new SlashCommandBuilder().setName(name).setDescription(description.slice(0, 100));
  const byVerb = new Map();
  for (const a of actions) {
    const verb = a.name.split('.')[1];
    byVerb.set(verb, a);
    data.addSubcommand((sub) => {
      sub.setName(verb).setDescription(a.description.slice(0, 100));
      const entries = Object.entries(a.args.properties);
      // Discord wants required options first.
      entries.sort(([x], [y]) => a.args.required.includes(y) - a.args.required.includes(x));
      for (const [k, p] of entries) addOption(sub, k, p, a.args.required.includes(k));
      return sub;
    });
  }
  return {
    data, level,
    async run(interaction, ctx) {
      const a = byVerb.get(interaction.options.getSubcommand());
      const args = {};
      for (const [k, p] of Object.entries(a.args.properties)) {
        const v = readOption(interaction.options, k.toLowerCase(), p);
        if (v != null) args[k] = v;
      }
      const ictx = { member: interaction.member, guild: interaction.guild, channel: interaction.channel, interaction, source: 'slash' };
      if (interaction.deferReply && !interaction.deferred && !interaction.replied) {
        await interaction.deferReply(a.level === 'everyone' ? {} : { flags: MessageFlags.Ephemeral });
      }
      await reply(interaction, await invoke(ctx, a, args, ictx));
    },
  };
}

export async function reply(interaction, res) {
  if (!res) return;
  const en = langOf(interaction.guildId ?? interaction.guild?.id, interaction.user?.id ?? interaction.member?.id) === 'en';
  const msg = {
    content: String((en ? res.say_en : res.say_ar) || res.say_ar || res.say_en || (res.ok ? 'تم' : 'معلش، منفعش')).slice(0, 2000),
    embeds: res.embeds ?? [], files: res.files ?? [], components: res.components ?? [], allowedMentions: QUIET,
  };
  try {
    if (interaction.deferred && interaction.editReply) await interaction.editReply(msg);
    else {
      const flags = !res.ok || res.private ? MessageFlags.Ephemeral : undefined;
      if (interaction.replied) await interaction.followUp({ ...msg, flags });
      else await interaction.reply({ ...msg, flags });
    }
  } catch { /* interaction expired */ }
}

/** Interval that never keeps the process alive and never overlaps itself. */
export function every(ms, fn, log) {
  let busy = false;
  const h = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await fn(Date.now()); } catch (e) { log?.warn?.(e.message); } finally { busy = false; }
  }, ms);
  h.unref?.();
  return () => clearInterval(h);
}
export const textChannel = async (ctx, id) => (id ? ctx.client.channels.cache.get(id) || ctx.client.channels.fetch(id).catch(() => null) : null);
export async function post(ctx, channelId, message) {
  const ch = await textChannel(ctx, channelId);
  return ch?.send ? ch.send({ allowedMentions: QUIET, ...message }).catch(() => null) : null;
}
