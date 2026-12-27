// Test helpers: the real core (db in memory, actions, consent, confirm, i18n) with fake Discord objects and fake voice.
//
//   import { createTestBot } from '../../core/testkit.js';
//   import mod from './index.js';
//   const bot = await createTestBot({ modules: [mod], config: { modules: { rooms: { x: 1 } } }, env: { GROQ_API_KEY: 'test' } });
//   const { ctx, guild, owner, member, channel } = bot;          // ctx = the ctx of the first module
//   const i = await bot.slash('move', { user: member }, owner);   // runs a slash command; see i.replies
//   const r = await bot.act('rooms.move', { user_id: '...' }, owner); // runs an action; bot.autoConfirm = true|false|null presses the button
//   await bot.button('rooms:claim:1', member);
//   await bot.event('voiceStateUpdate', oldState, newState);
//   bot.voice.calls / bot.voice.speak(userId, opusPacket)          // what was played / simulate sound
//   await bot.stop();
import { Collection, PermissionsBitField } from 'discord.js';
import { EventEmitter } from 'node:events';
import { DEFAULTS, merge } from './config.js';
import { createLogger } from './log.js';
import { openDb } from './db.js';
import { createCore } from './loader.js';

let n = 0;
export const fakeId = () => String(100000000000000000n + BigInt(++n));

export function fakeMessage(channel, payload, author) {
  const p = typeof payload === 'string' ? { content: payload } : payload ?? {};
  const m = {
    id: fakeId(), channel, channelId: channel?.id, guild: channel?.guild, guildId: channel?.guild?.id, author: author?.user ?? author, member: author?.user ? author : undefined,
    content: '', embeds: [], components: [], attachments: new Collection(), createdTimestamp: Date.now(), deleted: false, edits: [], reactionsAdded: [], ...p,
    async edit(x) { m.edits.push(x); Object.assign(m, typeof x === 'string' ? { content: x } : x); return m; },
    async delete() { m.deleted = true; channel?.messages.cache.delete(m.id); return m; },
    async react(e) { m.reactionsAdded.push(e); },
    async reply(x) { return channel.send(x); },
  };
  m.mentions = { users: new Collection(), members: new Collection(), roles: new Collection(), everyone: false, ...p.mentions };
  return m;
}

export function fakeChannel(guild, { name = 'general', type = 0, id = fakeId(), ...rest } = {}) {
  const c = {
    id, name, type, guild, guildId: guild?.id, sent: [], deleted: false, parentId: null, userLimit: 0,
    messages: { cache: new Collection(), async fetch(x) { return typeof x === 'string' ? c.messages.cache.get(x) : c.messages.cache; } },
    isTextBased: () => true, isVoiceBased: () => type === 2 || type === 13, isThread: () => type >= 10 && type <= 12,
    permissionsFor: () => new PermissionsBitField(PermissionsBitField.All),
    permissionOverwrites: { cache: new Collection(), calls: [], async edit(who, perms) { this.calls.push(['edit', who?.id ?? who, perms]); }, async delete(who) { this.calls.push(['delete', who?.id ?? who]); }, async set(list) { this.calls.push(['set', list]); } },
    get members() { return new Collection([...guild.members.cache].filter(([, m]) => m.voice.channelId === c.id)); },
    async send(p) { if (c.failSend) throw new Error('Missing Access'); const m = fakeMessage(c, p, guild?.members.me); c.sent.push(m); c.messages.cache.set(m.id, m); c.onSend?.(m); return m; },
    async bulkDelete(x) { const k = typeof x === 'number' ? [...c.messages.cache.keys()].slice(-x) : [...x].map((y) => y?.id ?? y?.[0] ?? y); for (const i of k) c.messages.cache.delete(i); return new Collection(k.map((i) => [i, {}])); },
    async delete() { c.deleted = true; guild.channels.cache.delete(c.id); return c; },
    async edit(x) { Object.assign(c, x); return c; },
    async setName(x) { c.name = x; return c; }, async setUserLimit(x) { c.userLimit = x; return c; },
    ...rest,
  };
  guild?.channels.cache.set(id, c);
  return c;
}

export function fakeMember(guild, { id = fakeId(), name = `user${n}`, bot = false, permissions = [], roles = [], voiceChannel = null } = {}) {
  const calls = [];
  const user = { id, username: name, globalName: name, displayName: name, bot, tag: name, createdTimestamp: Date.now() - 9e10, displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png', toString: () => `<@${id}>`, dms: [], async send(p) { user.dms.push(p); return fakeMessage(null, p, m); } };
  const m = {
    id, guild, user, calls, nickname: null, joinedTimestamp: Date.now() - 8e10, communicationDisabledUntil: null, kickable: true, bannable: true, moderatable: true, manageable: true,
    get displayName() { return m.nickname ?? name; },
    permissions: new PermissionsBitField(permissions),
    roles: { cache: new Collection(roles.map((r) => [r.id ?? r, r])), highest: { position: 1 }, async add(r) { calls.push(['role+', r?.id ?? r]); m.roles.cache.set(r?.id ?? r, r); return m; }, async remove(r) { calls.push(['role-', r?.id ?? r]); m.roles.cache.delete(r?.id ?? r); return m; } },
    voice: {
      channelId: voiceChannel?.id ?? null, selfMute: false, selfDeaf: false, serverMute: false, serverDeaf: false,
      get channel() { return guild.channels.cache.get(m.voice.channelId) ?? null; }, get member() { return m; }, id, guild,
      async setChannel(c) { calls.push(['move', c?.id ?? c]); m.voice.channelId = c?.id ?? c ?? null; return m; },
      async disconnect() { calls.push(['disconnect']); m.voice.channelId = null; return m; },
      async setMute(v) { calls.push(['mute', v]); m.voice.serverMute = v; return m; }, async setDeaf(v) { calls.push(['deaf', v]); m.voice.serverDeaf = v; return m; },
    },
    async setNickname(x) { if (m.failNickname) throw new Error('Missing Permissions'); calls.push(['nick', x]); m.nickname = x; return m; },
    async kick(r) { calls.push(['kick', r]); guild.members.cache.delete(id); return m; },
    async ban(o) { calls.push(['ban', o]); guild.members.cache.delete(id); return m; },
    async timeout(ms, r) { calls.push(['timeout', ms, r]); return m; },
    async send(p) { return user.send(p); }, toString: () => `<@${id}>`,
  };
  guild.members.cache.set(id, m);
  return m;
}

export function fakeGuild({ id = fakeId(), name = 'Test server' } = {}) {
  const g = { id, name, available: true, calls: [], memberCount: 5 };
  g.members = { cache: new Collection(), async fetch(x) { if (x === undefined) return g.members.cache; const uid = typeof x === 'string' ? x : x.user; if (Array.isArray(uid)) return new Collection(uid.map((u) => [u, g.members.cache.get(u)])); const m = g.members.cache.get(uid); if (!m) { const e = new Error('Unknown Member'); e.code = 10007; throw e; } return m; }, async unban(u, r) { g.calls.push(['unban', u, r]); }, async ban(u, o) { g.calls.push(['ban', u?.id ?? u, o]); } };
  g.channels = { cache: new Collection(), async fetch(c) { return c ? g.channels.cache.get(c) ?? null : g.channels.cache; }, async create(o) { const c = fakeChannel(g, o); g.calls.push(['channel+', o]); return c; } };
  g.roles = { cache: new Collection(), everyone: { id, name: '@everyone' }, async create(o) { const r = { id: fakeId(), position: 1, ...o, async delete() { g.roles.cache.delete(r.id); } }; g.roles.cache.set(r.id, r); return r; }, async fetch(r) { return r ? g.roles.cache.get(r) ?? null : g.roles.cache; } };
  g.bans = { cache: new Collection(), async fetch(u) { return u ? g.bans.cache.get(u) : g.bans.cache; } };
  g.scheduledEvents = { cache: new Collection(), async create(o) { const e = { id: fakeId(), ...o }; g.scheduledEvents.cache.set(e.id, e); return e; } };
  g.emojis = { cache: new Collection() };
  g.commands = { async set(x) { g.registered = x; } };
  g.voiceAdapterCreator = () => ({ sendPayload: () => true, destroy() {} });
  return g;
}

export function fakeInteraction({ guild, member, channel, kind = 'command', commandName, options = {}, customId, values = [], fields = {}, locale = 'ar' }) {
  const { _sub = null, _group = null, ...opt } = options;
  const get = (k) => (opt[k] === undefined ? null : opt[k]);
  const i = {
    id: fakeId(), guild, guildId: guild?.id, member, user: member?.user, channel, channelId: channel?.id, commandName, customId, values, locale, guildLocale: 'en-US', client: guild?.client,
    deferred: false, replied: false, ephemeral: false, createdTimestamp: Date.now(), replies: [], modal: null, responded: null, message: { id: fakeId(), async edit(x) { i.replies.push(x); }, async delete() {} },
    isChatInputCommand: () => kind === 'command', isContextMenuCommand: () => false, isAutocomplete: () => kind === 'autocomplete', isRepliable: () => true,
    isButton: () => kind === 'button', isStringSelectMenu: () => kind === 'select', isAnySelectMenu: () => kind === 'select', isModalSubmit: () => kind === 'modal', isMessageComponent: () => kind === 'button' || kind === 'select',
    options: { getString: get, getInteger: get, getNumber: get, getBoolean: get, getRole: get, getChannel: get, getAttachment: get, getUser: (k) => get(k)?.user ?? get(k), getMember: get, getSubcommand: () => _sub, getSubcommandGroup: () => _group, getFocused: (full) => (full ? { name: opt._focused, value: opt._value ?? '' } : opt._value ?? '') },
    fields: { getTextInputValue: (k) => fields[k] ?? '' },
    async reply(p) { if (i.replied || i.deferred) throw new Error('InteractionAlreadyReplied'); i.replied = true; return add(p); },
    async deferReply(p) { if (i.replied || i.deferred) throw new Error('InteractionAlreadyReplied'); i.deferred = true; i.ephemeral = Boolean(p?.flags); },
    async deferUpdate() { i.deferred = true; }, async update(p) { i.replied = true; return add(p); },
    async editReply(p) { return add(p); }, async followUp(p) { return add(p); }, async showModal(m) { i.modal = m; }, async respond(x) { i.responded = x; }, async deleteReply() {}, async fetchReply() { return fakeMessage(channel, i.replies.at(-1)); },
    /** Text of the last answer. */
    get text() { return i.replies.map((r) => r.content).filter(Boolean).at(-1); },
  };
  const add = (p) => { const x = typeof p === 'string' ? { content: p } : p; i.replies.push(x); i.onReply?.(x); return fakeMessage(channel, x); };
  return i;
}

function fakeVoice({ consent, bus }) {
  const at = new Map();
  const subs = new Set();
  const v = {
    calls: [], signs: new Set(), failJoin: false, failSign: false,
    async join(channel, owner) { if (v.failJoin) throw Object.assign(new Error('no voice'), { code: 'NOT_READY' }); v.calls.push(['join', channel.id, owner]); const s = at.get(channel.guild.id) ?? { guildId: channel.guild.id, owners: [] }; s.channelId = channel.id; s.ready = true; s.playing = false; if (!s.owners.includes(owner)) s.owners.push(owner); at.set(channel.guild.id, s); return { ...s }; },
    kick(g) { v.calls.push(['kick', g]); const s = at.get(g); if (!s) return false; at.delete(g); bus.emit('voice:left', { guildId: g, channelId: s.channelId, reason: 'kicked' }); return true; },
    leave(g, owner) { v.calls.push(['leave', g, owner]); const s = at.get(g); if (!s) return false; s.owners = s.owners.filter((o) => o !== owner); if (s.owners.length) return false; at.delete(g); bus.emit('voice:left', { guildId: g, channelId: s.channelId, reason: 'left' }); return true; },
    current: (g) => (at.has(g) ? { ...at.get(g) } : null),
    /** The fake does not read the stream. End it yourself: handle.finish(). */
    play(g, stream, o = {}) {
      if (!at.has(g)) throw Object.assign(new Error('join a channel first'), { code: 'NOT_IN_VOICE' });
      const e = new EventEmitter();
      const h = { kind: o.kind ?? 'music', type: o.type ?? 'raw', stream, volume: o.volume ?? 1, paused: false, ended: false, positionMs: 0, on: (a, b) => { e.on(a, b); }, once: (a, b) => { e.once(a, b); }, off: (a, b) => { e.off(a, b); }, pause() { h.paused = true; }, resume() { h.paused = false; }, setVolume(x) { h.volume = x; }, finish(r = 'finished') { if (h.ended) return; h.ended = true; e.emit('end', r); }, stop() { h.finish('stopped'); } };
      stream?.on?.('error', () => {});
      if (h.kind === 'music') { v.music?.finish('replaced'); v.music = h; }
      v.calls.push(['play', g, h]);
      return h;
    },
    onUserOpus(g, cb, { kind = 'listen' } = {}) { const l = { g, cb, kind }; subs.add(l); return () => subs.delete(l); },
    /** Simulate a packet from Discord. Like the real one: only people with consent get through. */
    speak(userId, packet, t = performance.now(), meta = {}) { for (const l of subs) if (consent.has(userId, l.kind)) l.cb(userId, packet, t, meta); },
    async sign(g, tag, on) { if (on && v.failSign) throw new Error('Missing Permissions'); if (on) v.signs.add(tag); else v.signs.delete(tag); },
    async clearSigns() {}, stats: () => ({ users: {}, unknownSsrc: 0, recoveries: 0 }), stop() {},
  };
  return v;
}

/** init: false skips module.init(), so a test can call it itself. */
export async function createTestBot({ modules = [], config = {}, env = {}, init = true, quiet = true, confirmTimeoutMs = 1000, db = openDb(':memory:') } = {}) {
  const guild = fakeGuild();
  const owner = fakeMember(guild, { name: 'Slade' });
  guild.ownerId = owner.id;
  const me = fakeMember(guild, { name: 'Jarvis', bot: true, permissions: PermissionsBitField.All });
  guild.members.me = me;
  const channel = fakeChannel(guild, { name: 'general' });
  const room = fakeChannel(guild, { name: 'Room 1', type: 2 });
  const member = fakeMember(guild, { name: 'Mesho' });
  const mod = fakeMember(guild, { name: 'Moderator', permissions: ['ModerateMembers', 'KickMembers', 'BanMembers', 'ManageMessages', 'MoveMembers', 'MuteMembers'] });
  const client = Object.assign(new EventEmitter(), {
    user: me.user, application: { id: fakeId() }, guilds: { cache: new Collection([[guild.id, guild]]), async fetch() { return guild; } },
    channels: { cache: guild.channels.cache, async fetch(id) { return guild.channels.cache.get(id) ?? null; } },
    users: { cache: new Collection(), async fetch(id) { return guild.members.cache.get(id)?.user ?? { id, username: 'unknown' }; } }, ws: { ping: 40 }, isReady: () => true,
  });
  guild.client = client;
  const log = quiet ? silent() : createLogger('test');
  const core = createCore({
    client, config: merge({ ...DEFAULTS, data_dir: '/tmp/jarvis-test' }, config), db, log, voice: fakeVoice, confirmTimeoutMs,
    getEnv: (names) => Object.fromEntries(names.filter((k) => env[k]).map((k) => [k, env[k]])),
  });
  for (const def of modules) {
    const m = core.add({ name: def.name, def });
    if (m.state === 'failed') throw new Error(`${def.name}: ${m.reason}`);
  }
  if (init) {
    await core.init();
    for (const m of core.mods.values()) if (m.state === 'failed') throw new Error(`${m.name}: ${m.reason}`);
  }
  const bot = {
    core, client, guild, owner, member, mod, me, channel, room, db, bus: core.bus, voice: core.voice, consent: core.consent, actions: core.actions,
    ctx: core.mods.get(modules[0]?.name ?? 'core').ctx, ctxOf: (name) => core.mods.get(name).ctx, log,
    autoConfirm: true,
    async slash(commandName, options = {}, by = owner, extra = {}) {
      const i = fakeInteraction({ guild, member: by, channel, commandName, options, ...extra });
      i.onReply = (p) => press(p, by);
      await core.handleInteraction(i);
      return i;
    },
    async button(customId, by = owner, extra = {}) { const i = fakeInteraction({ guild, member: by, channel, kind: 'button', customId, ...extra }); await core.handleInteraction(i); return i; },
    act: (name, args = {}, by = owner, extra = {}) => core.actions.invoke(name, args, { member: by, guild, channel, source: 'text', ...extra }),
    event: (name, ...args) => core.dispatchEvent(name, ...args),
    async stop() { await core.stop(); if (db.open) db.close(); },
  };
  function press(p, by) { // answers "are you sure?" the way autoConfirm says
    const id = p?.components?.[0]?.components?.[0]?.data?.custom_id;
    if (bot.autoConfirm === null || !id?.startsWith('core:confirm:')) return;
    setImmediate(() => void bot.button(bot.autoConfirm ? id : id.replace(/:yes$/, ':no'), by));
  }
  const watch = (c) => { c.onSend = (m) => { const who = m.allowedMentions?.users?.[0]; if (who) press(m, guild.members.cache.get(who)); }; };
  watch(channel); watch(room);
  return bot;
}
/** Logger that prints nothing and keeps the lines in log.lines. */
export function silent(lines = []) {
  const f = (l) => (...a) => { lines.push([l, a.map((x) => (x instanceof Error ? x.message : String(x))).join(' ')]); };
  return { lines, debug: f('debug'), info: f('info'), warn: f('warn'), error: f('error'), child: () => silent(lines) };
}
