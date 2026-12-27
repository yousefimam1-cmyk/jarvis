// Call recorder: one .ogg per consenting person, all starting at 0, plus call.json. Files stay on this server.
import fs from 'node:fs';
import path from 'node:path';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, GatewayIntentBits, PermissionFlagsBits as P, SlashCommandBuilder } from 'discord.js';
import { CallSession, cleanup, clock, forgetInCalls, listCalls, recover } from './session.js';

const OWNER = 'recorder';
const S = Symbol('recorder state');
const human = (m) => m && !m.user.bot;
const people = (ch) => [...(ch?.members?.values() ?? [])].filter(human);

const strings = {
  ar: {
    started: '🔴 بدأ التسجيل. محدش بيتسجل غير اللي وافق.', stopped: '⏹️ التسجيل وقف. الملفات بتتمسح لوحدها بعد {days} يوم.',
    already: 'التسجيل شغال أصلاً.', none: 'مفيش تسجيل شغال.', need_voice: 'ادخل روم صوتية الأول.', denied: 'التسجيل لصاحب السيرفر واللي هو سامحلهم بس.',
    fail_sign: 'مش هسجل: مش قادر أحط [REC] في اسمي. اديني صلاحية Change Nickname.', fail_notice: 'مش هسجل: مش قادر أكتب رسالة الموافقة في شات الروم.', fail_voice: 'ماعرفتش أدخل الروم.', busy: 'أنا في روم تانية دلوقتي.',
    known: '🔴 {name} دخل والتسجيل شغال، وموافقته محفوظة. يقدر يدوس «لا» في أي وقت.', del: 'امسح تسجيلي', del_ask: 'لو عايز تمسح اللي اتسجلك من المكالمة دي:', deleted: 'اتمسح تسجيلك من المكالمة دي.', nothing: 'مفيش صوت محفوظ ليك.',
    disk: '⏹️ التسجيل وقف: المساحة خلصت.', status: 'بيسجل {n} من {all} · {min} دقيقة', idle: '{calls} تسجيل · {mb} ميجا',
  },
  en: {
    started: '🔴 Recording started. Only people who said yes are recorded.', stopped: '⏹️ Recording stopped. Files are deleted automatically after {days} days.',
    already: 'Already recording.', none: 'Nothing is being recorded.', need_voice: 'Join a voice channel first.', denied: 'Only the server owner and people they allowed can record.',
    fail_sign: 'Not recording: I cannot show [REC] in my name. Give me the Change Nickname permission.', fail_notice: 'Not recording: I cannot post the consent message in the channel chat.', fail_voice: 'I could not join the channel.', busy: 'I am in another channel right now.',
    known: '🔴 {name} joined while recording is on; their yes is remembered. They can press "No" at any time.', del: 'Delete my recording', del_ask: 'To delete what was recorded of you in this call:', deleted: 'Your recording of this call is deleted.', nothing: 'No audio of you is saved.',
    disk: '⏹️ Recording stopped: the disk is full.', status: 'recording {n} of {all} · {min} min', idle: '{calls} recordings · {mb} MB',
  },
};

const both = (ctx, ok, key, vars) => ({ ok, say_ar: ctx.t(key, vars, 'ar'), say_en: ctx.t(key, vars, 'en') });
const mayRecord = (ctx, member) => ctx.can(member, 'owner') || (ctx.config.allow_user_ids ?? []).includes(member?.id);

async function start(ctx, channel, { auto = false } = {}) {
  const st = ctx[S];
  const { guild } = channel;
  if (st.recs.has(guild.id) || st.starting.has(guild.id)) return both(ctx, false, 'already');
  st.starting.add(guild.id);
  let joined = false; let signed = false;
  const undo = async (key) => {
    if (signed) await ctx.voice.sign(guild.id, 'REC', false).catch(() => {});
    if (joined) ctx.voice.leave(guild.id, OWNER);
    return both(ctx, false, key);
  };
  try {
    tidy(ctx);
    try { await ctx.voice.join(channel, OWNER); joined = true; } catch (e) { ctx.log.warn('join:', e); return await undo(e.code === 'BUSY' ? 'busy' : 'fail_voice'); }
    // No visible sign or no visible question: no recording.
    try { await ctx.voice.sign(guild.id, 'REC', true); signed = true; } catch (e) { ctx.log.warn('sign:', e); return await undo('fail_sign'); }
    const here = people(channel);
    try { await ctx.consent.ask(channel, here.filter((m) => !ctx.consent.has(m.id, 'record')).map((m) => m.id), 'record'); } catch (e) { ctx.log.warn('notice:', e); return await undo('fail_notice'); }
    if (!ctx.voice.current(guild.id)) return await undo('fail_voice');       // removed while we were asking

    const rec = { guild, channelId: channel.id, auto, informed: new Set(here.map((m) => m.id)), asking: new Set(), ticks: 0, emptySince: null, ownerGone: null };
    rec.session = new CallSession({ root: st.root, guild: guild.name, channel: channel.name, time: st.time, onError: (e) => { if (!rec.broken) { rec.broken = true; ctx.log.error('writing the recording failed:', e); setImmediate(() => void stop(ctx, guild.id, 'disk')); } } });
    st.recs.set(guild.id, rec);
    reconcile(ctx, rec);
    rec.unsubscribe = ctx.voice.onUserOpus(guild.id, (userId, packet, t, meta) => rec.session.packet(userId, packet, t, meta), { kind: 'record' });
    rec.timer = setInterval(() => tick(ctx, rec), 1000);
    ctx.log.info(`recording started (${rec.session.people.size} people)`);
    return both(ctx, true, 'started');
  } catch (e) { ctx.log.error('start:', e); st.recs.delete(guild.id); return await undo('fail_voice'); } finally { st.starting.delete(guild.id); }
}

async function stop(ctx, guildId, key = 'stopped') {
  const st = ctx[S];
  const rec = st.recs.get(guildId);
  if (!rec) return both(ctx, false, 'none');
  st.recs.delete(guildId);
  clearInterval(rec.timer);
  rec.unsubscribe?.();
  try { rec.session.stop(); } catch (e) { ctx.log.error('closing the recording:', e); }
  ctx.log.info('recording stopped');
  await ctx.voice.sign(guildId, 'REC', false).catch((e) => ctx.log.warn('sign:', e));
  ctx.voice.leave(guildId, OWNER);
  const vars = { days: ctx.config.keep_days };
  await rec.guild.channels.cache.get(rec.channelId)?.send({ content: ctx.both(key, vars), allowedMentions: { parse: [] } }).catch(() => {});
  return both(ctx, true, key, vars);
}

/** Somebody is in the channel: into the list at once, but audio only after a visible message AND their own yes. */
function arrive(ctx, rec, member) {
  rec.session.join(member.id, { name: member.displayName, username: member.user.username });
  if (rec.informed.has(member.id)) { apply(ctx, rec, member.id); return; }
  void inform(ctx, rec, member);
}
async function inform(ctx, rec, member) {
  if (rec.asking.has(member.id)) return;
  rec.asking.add(member.id);
  try {
    const known = ctx.consent.has(member.id, 'record');
    await ctx.consent.ask(rec.guild.channels.cache.get(rec.channelId), known ? [] : [member.id], 'record', known ? { intro: ctx.both('known', { name: member.displayName.replace(/[*_`~|<>@\\]/g, '') }) } : {});
    rec.informed.add(member.id);
    apply(ctx, rec, member.id);
  } catch (e) { ctx.log.warn('notice for a newcomer (will retry):', e); } finally { rec.asking.delete(member.id); }
}
function apply(ctx, rec, userId) {
  const state = ctx.consent.state(userId, 'record');
  if (state) rec.session.setConsent(userId, state);
}
/** Compare the list with who is really there (after a start, a move or a network drop). */
function reconcile(ctx, rec, type = 'leave') {
  const now = new Map(people(rec.guild.channels.cache.get(rec.channelId)).map((m) => [m.id, m]));
  for (const [id, p] of rec.session.people) if (p.present && !now.has(id)) rec.session.leave(id, type);
  for (const m of now.values()) if (!rec.session.people.get(m.id)?.present) arrive(ctx, rec, m);
}

function tick(ctx, rec) {
  const { session } = rec;
  const { config, [S]: st } = ctx;
  rec.ticks++;
  session.tick(rec.ticks % 5 === 0);
  const now = st.time.now();
  if (rec.ticks % 15 === 0) for (const [id, p] of session.people) if (p.present && !rec.informed.has(id)) { const m = rec.guild.members.cache.get(id); if (m) void inform(ctx, rec, m); }
  if (rec.ticks % 60 === 0) {
    const f = fs.statfsSync(st.root);
    const mine = listCalls(st.root).find((c) => c.dir === session.dir)?.bytes ?? 0;
    if (f.bavail * f.bsize < 300e6 || mine > config.max_gb * 1e9) { void stop(ctx, rec.guild.id, 'disk'); return; }
  }
  const someone = [...session.people.values()].some((p) => p.present);
  rec.emptySince = someone ? null : rec.emptySince ?? now;
  const empty = rec.emptySince !== null && now - rec.emptySince >= (rec.auto ? config.auto.grace_s * 1000 : config.stop_when_empty_min * 60_000);
  const gone = rec.ownerGone !== null && now - rec.ownerGone >= config.auto.grace_s * 1000;
  if (empty || gone) void stop(ctx, rec.guild.id);
}

function tidy(ctx) {
  const { root, recs } = ctx[S];
  const removed = cleanup(root, { keepDays: ctx.config.keep_days, maxBytes: ctx.config.max_gb * 1e9, skip: [...recs.values()].map((r) => r.session.dir) });
  if (removed.length) ctx.log.info(`deleted ${removed.length} old recording(s)`);
}

const autoOwner = (ctx, guild) => ctx.config.auto.owner_id || guild.ownerId;
async function maybeAuto(ctx, guild) {
  const { auto } = ctx.config;
  if (!auto.enabled || !auto.channel_id || ctx[S].recs.has(guild.id)) return;
  const channel = guild.channels.cache.get(auto.channel_id);
  if (!channel?.members?.has(autoOwner(ctx, guild))) return;
  const r = await start(ctx, channel, { auto: true });
  if (!r.ok) ctx.log.warn('auto start:', r.say_en);
}

function status(ctx, guildId) {
  const rec = ctx[S].recs.get(guildId);
  if (rec) {
    const all = [...rec.session.people.values()].filter((p) => p.present);
    return ['status', { n: all.filter((p) => p.ok).length, all: all.length, min: Math.floor(rec.session.ms() / 60_000) }];
  }
  const calls = listCalls(ctx[S].root);
  return ['idle', { calls: calls.length, mb: Math.round(calls.reduce((a, c) => a + c.bytes, 0) / 1e6) }];
}

export default {
  name: 'recorder',
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  permissions: [P.ViewChannel, P.SendMessages, P.Connect, P.ChangeNickname],
  defaults: { allow_user_ids: [], auto: { enabled: false, owner_id: '', channel_id: '', grace_s: 20 }, stop_when_empty_min: 5, max_gb: 10, keep_days: 14 },
  strings,
  commands: [
    { data: new SlashCommandBuilder().setName('record').setDescription('سجّل الروم اللي انت فيها · Record your voice channel'), level: 'everyone', run: (i, ctx) => ctx.actions.slash(i, 'recorder.start', {}) },
    { data: new SlashCommandBuilder().setName('stoprec').setDescription('وقّف التسجيل · Stop recording'), level: 'everyone', run: (i, ctx) => ctx.actions.slash(i, 'recorder.stop', {}) },
  ],
  actions: [
    { name: 'recorder.start', description: 'Start recording the voice channel the member is in (asks everybody for consent)', level: 'everyone', danger: 'none', args: { type: 'object', properties: {} },
      async run(_a, { member }, ctx) {
        if (!mayRecord(ctx, member)) return both(ctx, false, 'denied');
        return member.voice?.channel ? start(ctx, member.voice.channel) : both(ctx, false, 'need_voice');
      } },
    { name: 'recorder.stop', description: 'Stop the running recording', level: 'everyone', danger: 'none', args: { type: 'object', properties: {} },
      run: (_a, { member, guild }, ctx) => (mayRecord(ctx, member) ? stop(ctx, guild.id) : both(ctx, false, 'denied')) },
    { name: 'recorder.status', description: 'Is a recording running, how long, how many people', level: 'everyone', danger: 'none', args: { type: 'object', properties: {} },
      run: (_a, { guild }, ctx) => both(ctx, true, ...status(ctx, guild.id)) },
  ],

  async init(ctx) {
    const root = path.join(ctx.appConfig.data_dir, 'calls');
    fs.mkdirSync(root, { recursive: true });
    ctx[S] = { root, recs: new Map(), starting: new Set(), time: ctx.config._time ?? clock };
    const fixed = recover(root);
    if (fixed.length) ctx.log.info(`repaired ${fixed.length} recording(s) after a crash`);
    tidy(ctx);
    ctx[S].timer = setInterval(() => { try { tidy(ctx); } catch (e) { ctx.log.warn('cleanup:', e); } }, 3_600_000);
    ctx[S].timer.unref();
    const on = (ev, fn) => ctx.bus.on(ev, (x) => { const rec = ctx[S].recs.get(x.guildId); if (rec) { try { fn(rec, x); } catch (e) { ctx.log.error(`${ev}:`, e); } } });
    const botId = () => ctx.client.user.id;
    on('voice:down', (rec) => rec.session.gap(botId()));
    on('voice:up', (rec) => { rec.session.back(botId()); reconcile(ctx, rec); });
    on('voice:moved', (rec, { to }) => { rec.channelId = to; rec.session.event('move', botId()); reconcile(ctx, rec, 'move'); });
    on('voice:left', (rec, { reason }) => { if (reason !== 'left') void stop(ctx, rec.guild.id); });
    on('voice:sign-lost', (rec) => { void stop(ctx, rec.guild.id, 'fail_sign'); });
    ctx.bus.on('consent', ({ userId, kind, yes }) => {
      if (kind !== 'record') return;
      for (const rec of ctx[S].recs.values()) {
        if (!rec.session.people.has(userId)) continue;
        if (yes) rec.informed.add(userId);
        rec.session.setConsent(userId, yes ? 'yes' : 'no');
      }
    });
    ctx.consent.onAnswer('record', ({ userId, yes, interaction }) => {
      if (yes) return {};
      const live = ctx[S].recs.get(interaction.guildId)?.session;
      const id = live ? (live.hasAudio(userId) ? live.id : null)
        : listCalls(ctx[S].root).reverse().map((c) => [c, c.meta?.tracks.find((t) => t.user_id === userId)]).filter(([c, t]) => t && fs.existsSync(path.join(c.dir, path.basename(t.file)))).map(([c]) => String(c.meta.started_utc_ms))[0];
      if (!id) return {};
      return { content: ctx.t('del_ask', {}, interaction.locale), components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`recorder:del:${id}`).setLabel(ctx.t('del', {}, interaction.locale)).setStyle(ButtonStyle.Danger))] };
    });
  },

  async onComponent(i, ctx, [what, id]) {
    if (what !== 'del') return;
    const live = [...ctx[S].recs.values()].find((r) => r.session.id === id)?.session;
    const had = live ? live.deleteTrack(i.user.id) : forgetInCalls(ctx[S].root, i.user.id, { onlyId: id, keepName: true }) > 0; // only ever the presser's own track
    await i.reply({ content: ctx.t(had ? 'deleted' : 'nothing', {}, i.locale), flags: 64 });
  },

  events: {
    async clientReady(ctx) { for (const g of ctx.client.guilds.cache.values()) await maybeAuto(ctx, g); },
    async voiceStateUpdate(ctx, before, now) {
      const { guild } = now;
      const member = now.member ?? before.member ?? await guild.members.fetch(now.id).catch(() => null);
      if (!human(member)) return;
      const rec = ctx[S].recs.get(guild.id);
      if (!rec) { if (before.channelId !== now.channelId) await maybeAuto(ctx, guild); return; }
      if (before.channelId === now.channelId) return;
      const present = rec.session.people.get(member.id)?.present;
      if (now.channelId === rec.channelId && !present) arrive(ctx, rec, member);
      else if (now.channelId !== rec.channelId && present) rec.session.leave(member.id, now.channelId ? 'move' : 'leave');
      if (rec.auto && member.id === autoOwner(ctx, guild)) rec.ownerGone = now.channelId === rec.channelId ? null : ctx[S].time.now();
    },
  },

  status: (ctx, i) => ctx.t(...status(ctx, i.guild.id), i.locale),
  async forget(userId, ctx) {
    if (!ctx[S]) return;
    for (const rec of ctx[S].recs.values()) rec.session.forget(userId);
    forgetInCalls(ctx[S].root, userId, { skip: [...ctx[S].recs.values()].map((r) => r.session.dir) });
  },
  async stop(ctx) {
    clearInterval(ctx[S]?.timer);
    for (const id of [...(ctx[S]?.recs.keys() ?? [])]) await stop(ctx, id);
  },
};
export const internals = { S, start, stop, tick };
