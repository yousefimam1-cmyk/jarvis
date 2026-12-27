// Jarvis's brain: @Jarvis, "جارفيس ..." in chat, /ask, and spoken commands from the speech module.
// 1) fast local matcher  2) LLM with a short list of actions. Either way the core's registry checks the person's rights.
import { SlashCommandBuilder, PermissionFlagsBits as P, GatewayIntentBits as G } from 'discord.js';
import { match } from './matcher.js';
import { stripWake, bestName, fold } from './text.js';
import { pickActions, toTools, actionName } from './tools.js';
import { createLlm } from './llm.js';
import { systemPrompt } from './persona.js';
import { speakerLang, glossaryFor } from './prompt.js';
import { RISKY, problems } from './lexicon.js';
import { aliasOf, langOf } from '../../core/lang.js';

/** Local rules that change the server or cannot be undone, but have no danger flag of their own. Reading and everyday things stay instant. */
const READ = new Set(['alerts.list', 'alerts.clips', 'mod.cases', 'recorder.stop', 'music.clear', 'game.give', 'vc.owner', 'mod.untimeout']);
const VOICE_CONFIRM = (a) => !READ.has(a.name) && (a.level !== 'everyone' || RISKY.has(a.name));
const LISTS = { 'rooms.group': ['users'], 'rooms.bring': ['users'], 'rooms.draft': ['captains'] };
const S = new WeakMap();                                             // ctx -> state
const strings = {
  ar: { hi: 'أيوه، تحت أمرك. قول عايز إيه.', no_llm: 'الأمر ده مش فاهمه لسه. جرّب: "انقل ميشو روم 2"، "شغل ..."، "فكرني بعد 10 دقايق ...".', llm_down: 'عقلي الكبير مريّح شوية، بس الأوامر العادية شغالة.', slow: 'واحدة واحدة عليا، استنى دقيقة.', who: 'مش عارف مين "{x}".', who2: 'فيه أكتر من واحد قريب من "{x}". تقصد مين: {list}؟', who1: 'سمعت "{x}". تقصد {list}؟', room: 'مش لاقي الروم "{x}".', refuse: 'الأمر ده مش من ضمن اللي أقدر أعمله هنا.', sure: 'متأكد إنك عايز أعمل: {what}؟', need: 'فاهم إنك عايز: {what}. بس محتاج تفاصيل أكتر، أو استخدم أمر /{cmd}.', cancelled: 'خلاص، ماعملتش حاجة.', nick_ok: 'تمام، "{n}" يبقى {who}.', nick_del: 'اتمسح.', nick_none: 'مفيش دلع بالاسم ده.', nick_list: 'الدلع: {list}', nick_empty: 'لسه مفيش دلع متسجل.', nick_bad: 'الدلع لازم يكون من 2 لـ32 حرف.', nick_taken: 'الدلع ده بتاع حد تاني.', not_voice: 'مش في روم صوت.', owner: 'ده صاحب السيرفر، مقدرش أسكته.', muted: '{who} اتعمله ميوت.', unmuted: 'الميوت اتشال من {who}.' },
  en: { hi: 'At your service. What do you need?', no_llm: 'I do not understand that one yet. Try: "move Mesho to room 2", "play ...", "remind me in 10 minutes to ...".', llm_down: 'The clever part of me is resting; ordinary commands still work.', slow: 'One thing at a time, please. Give me a minute.', who: 'I do not know who "{x}" is.', who2: 'More than one person sounds like "{x}". Whom do you mean: {list}?', who1: 'I heard "{x}". Do you mean {list}?', room: 'I cannot find the room "{x}".', refuse: 'That is not something I can do here.', sure: 'Are you sure you want me to do this: {what}?', need: 'I gather you want this: {what}. I need more details, or use /{cmd}.', cancelled: 'Very well, nothing was done.', nick_ok: 'Done: "{n}" is {who}.', nick_del: 'Removed.', nick_none: 'No such nickname.', nick_list: 'Nicknames: {list}', nick_empty: 'No nicknames yet.', nick_bad: 'A nickname needs 2 to 32 characters.', nick_taken: 'That nickname belongs to somebody else.', not_voice: 'Not in a voice room.', owner: 'That is the server owner; I will not mute them.', muted: '{who} is muted.', unmuted: '{who} is unmuted.' },
};
/** The reply follows the speaker: Egyptian (also Franco or mixed) -> Arabic, English -> English; otherwise their setting. */
export const languageOf = (text, guildId, userId) => speakerLang(text) ?? langOf(guildId, userId);
const safe = (s) => String(s ?? '').replace(/@(?=everyone|here)/g, '@\u200b').slice(0, 1500);

/* ---------- people and rooms ---------- */
export function directory(ctx, guild, speakerId) {
  const st = S.get(ctx); const nick = new Map();
  for (const r of st.q.nicks.all(guild.id)) nick.set(r.user_id, [...(nick.get(r.user_id) ?? []), r.name]);
  const all = [...guild.members.cache.values()].filter((m) => !m.user?.bot);
  const pool = all.length <= 200 ? all : all.filter((m) => m.voice?.channelId || nick.has(m.id) || m.id === speakerId);
  const members = pool.map((m) => ({ id: m.id, label: m.displayName, names: [m.displayName, m.user?.globalName, m.user?.username, ...(nick.get(m.id) ?? [])].filter(Boolean) }));
  const channels = [...guild.channels.cache.values()].filter((c) => c.type === 2).sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0)).map((c) => ({ id: c.id, label: c.name, names: [c.name] }));
  return { members, channels, speaker: speakerId };
}
/** Nicknames set with /admin alias (utility module) are used as well: exact ones are replaced by the id first. */
function person(guild, dir, name) {
  const id = aliasOf(guild.id, 'member', fold(name));
  return id && guild.members.cache.has(id) ? { id } : bestName(name, dir.members);
}
/** Names in LLM arguments -> ids. -> {args} or {ask} */
function resolveArgs(ctx, action, args, guild, dir, lang) {
  const t = (k, v) => ctx.t(k, v, lang); const out = { ...args };
  const one = (name) => {
    if (/^(?:me|انا|أنا|myself)$/i.test(String(name).trim())) return { id: dir.speaker };
    const r = person(guild, dir, name);
    if (r?.id) return r;
    return { ask: r?.ambiguous ? t('who2', { x: safe(name), list: labels(dir, r.ambiguous) }) : t('who', { x: safe(name) }), people: r?.ambiguous };
  };
  for (const [k, p] of Object.entries(action.args?.properties ?? {})) {
    if (typeof out[k] !== 'string' || !out[k]) continue;
    if (p.format === 'user') { const r = one(out[k]); if (r.ask) return { ask: r.ask }; out[k] = r.id; }
    if (LISTS[action.name]?.includes(k)) {
      const ids = [];
      for (const n of out[k].split(/\s*[,،|]\s*/).filter(Boolean)) { const r = one(n); if (r.ask) return { ask: r.ask }; ids.push(r.id); }
      out[k] = ids.join(',');
    }
    if (p.format === 'channel' && action.name.startsWith('rooms.')) {
      const n = /\d+/.exec(out[k])?.[0]; const byNo = n ? dir.channels.filter((c) => new RegExp(`(?:^|\\D)${n}(?:\\D|$)`).test(c.label)) : [];
      const r = byNo.length === 1 ? byNo[0] : bestName(out[k], dir.channels);
      if (!r?.id) return { ask: t('room', { x: safe(out[k]) }) };
      out[k] = r.id;
    }
  }
  return { args: out };
}
const labels = (dir, ids) => ids.map((i) => dir.members.find((m) => m.id === i)?.label).filter(Boolean).join('، ');

/* ---------- one request ---------- */
/**
 * handle({text, member, guild, channel, interaction, source:'text'|'voice'|'slash'}) -> {text, lang, ok, via:'local'|'llm'|'ask'|'none', actions:[names]}
 */
export async function handle(ctx, req) {
  const st = S.get(ctx); const { member, guild, channel, interaction, source = 'text' } = req;
  const raw = String(req.text ?? '').slice(0, 1000); const lang = req.source === 'voice' ? 'en' : languageOf(raw, guild.id, member.id);
  const t = (k, v) => ctx.t(k, v, lang);
  const out = (text, extra) => ({ text: safe(text), lang, ok: true, via: 'local', actions: [], ...extra });
  let { text } = stripWake(raw, { heard: source === 'voice' });
  if (!text) return out(t('hi'), { via: 'none' });
  const dir = directory(ctx, guild, member.id);
  const invoke = (c) => ctx.actions.invoke(c.name, c.args, { member, guild, channel, interaction, source });
  const say = (r) => (lang === 'en' ? r.say_en || r.say_ar : r.say_ar || r.say_en);

  // "which one do you mean?" -> just a name: run the first request again with that person
  const key = `${channel?.id}:${member.id}`; const wait = st.pending.get(key); st.pending.delete(key);
  if (wait && Date.now() - wait.t < 30_000 && text.split(' ').length <= 3) { const r = wait.people.length === 1 && /^(?:ايوه|ايوا|اه|اها|نعم|صح|تمام|yes|yeah|yep|yup|aywa|ah|right)(?:\s|$)/.test(fold(text)) ? { id: wait.people[0] } : person(guild, dir, text); if (r?.id && wait.people.includes(r.id)) text = wait.text.replace(wait.x, `<@${r.id}>`); }

  // utility's exact nicknames
  text = text.split(' ').map((w) => { const id = w.length > 1 && !w.startsWith('<') ? aliasOf(guild.id, 'member', w) : null; return id && guild.members.cache.has(id) ? `<@${id}>` : w; }).join(' ');
  const m = match(text, { ...dir, spoken: source === 'voice' });
  if (m?.ask) {
    if (m.people) { const x = /"(.+)"/.exec(m.say_ar)?.[1] ?? ''; st.pending.set(key, { t: Date.now(), text: m.text, x, people: m.people }); return out(t(m.people.length > 1 ? 'who2' : 'who1', { x, list: labels(dir, m.people) }), { ok: false, via: 'ask' }); }
    return out(say(m), { ok: false, via: 'ask' });
  }
  if (m?.calls && m.calls.every((c) => ctx.actions.has(c.name))) {
    const res = [];
    for (const c of m.calls) {
      const act = ctx.actions.get(c.name);
      // Heard, not typed: changes that are hard to undo get a button too, even if the action itself does not ask. Rights are checked first, by the core.
      if (act.danger !== 'confirm' && (c.name === 'level.optout' || (source === 'voice' && VOICE_CONFIRM(act))) && ctx.can(member, act.level)) {
        const yes = await ctx.confirm(interaction ?? channel, t('sure', { what: `${act.description} ${JSON.stringify(c.args)}`.slice(0, 500) }), member);
        if (yes !== true) return out(t('cancelled'), { ok: false, actions: m.calls.slice(0, res.length).map((x) => x.name) });
      }
      const r = await invoke(c); res.push(r); if (!r.ok) break; }
    return out(res.map(say).filter(Boolean).join(' '), { ok: res.every((r) => r.ok), actions: m.calls.slice(0, res.length).map((c) => c.name) });
  }

  const hint = m?.hint && ctx.actions.has(m.hint) && ctx.can(member, ctx.actions.get(m.hint).level) ? ctx.actions.get(m.hint) : null;      // the wish is clear, a detail is missing
  if (!st.llm.ready().length && hint) return out(t('need', { what: String(hint.description).slice(0, 100), cmd: hint.name.split('.')[0] }), { ok: false, via: 'ask' });
  if (!st.llm.ready().length) return out(t('no_llm'), { ok: false, via: 'none' });
  if (!st.limit(member.id)) return out(t('slow'), { ok: false, via: 'none' });
  const mayUse = ctx.actions.list(member); let offered = pickActions(text, mayUse, { max: ctx.config.max_tools ?? 10 });
  if (hint && !offered.some((a) => a.name === hint.name)) offered = [mayUse.find((a) => a.name === hint.name), ...offered].slice(0, ctx.config.max_tools ?? 10);
  const earlier = st.memory.read(channel?.id);
  const messages = [
    { role: 'system', content: systemPrompt({ lang, isSlade: ctx.can(member, 'owner'), name: member.displayName.slice(0, 32), now: st.clock(), spoken: source === 'voice', words: glossaryFor(raw) }) },
    ...(earlier.length ? [{ role: 'user', content: `<earlier>\n${JSON.stringify(earlier.map((x) => ({ who: x.jarvis ? 'jarvis' : x.user === member.id ? 'this user' : 'someone else', text: x.text })))}\n</earlier>` }] : []),
    { role: 'user', content: raw },
  ];
  let a;
  try { a = await st.llm.chat({ messages, tools: toTools(offered), ...(source === 'voice' ? { order: voiceOrder(ctx.config), hedgeMs: ctx.config.voice_hedge_ms } : {}) }); } catch (e) { ctx.log.warn(`LLM: ${e.message}`); return out(t('llm_down'), { ok: false, via: 'none' }); }
  st.memory.add(channel?.id, member.id, raw);
  if (!a.calls.length) { st.memory.add(channel?.id, member.id, a.text, true); return out(a.text, { via: 'llm' }); }

  const said = []; const done = []; let ok = true;
  for (const c of a.calls) {
    const act = offered.find((x) => x.name === actionName(c.name));     // only what was offered for THIS request; the core checks rights again
    if (!act) { ok = false; said.push(t('refuse')); break; }
    const r = resolveArgs(ctx, act, c.args, guild, dir, lang);
    if (r.ask) { ok = false; said.push(r.ask); break; }
    if (act.level !== 'everyone' && act.danger !== 'confirm') {          // a guess by the LLM never changes server settings without a button
      const yes = await ctx.confirm(interaction ?? channel, t('sure', { what: `${act.description} ${JSON.stringify(r.args)}`.slice(0, 500) }), member);
      if (yes !== true) { ok = false; said.push(t('cancelled')); break; }
    }
    const res = await invoke({ name: act.name, args: r.args });
    done.push(act.name); said.push(say(res));
    if (!res.ok) { ok = false; break; }
  }
  const text2 = said.filter(Boolean).join(' ');
  st.memory.add(channel?.id, member.id, text2, true);
  return out(text2, { ok, via: 'llm', actions: done });
}

/** Spoken requests: voice_order first, then the usual order. Only providers that `order` allows. */
export const voiceOrder = (c) => [...new Set([...(c.voice_order ?? []).filter((n) => c.order?.includes(n)), ...(c.order ?? [])])];

function createMemory({ turns = 8, minutes = 30 } = {}) {                 // in RAM only: a restart forgets it
  const map = new Map();
  const live = (id) => (map.get(id) ?? []).filter((x) => Date.now() - x.t < minutes * 60_000);
  return {
    read: live,
    add(id, user, text, jarvis = false) { if (!id) return; map.set(id, [...live(id), { user, text: String(text).slice(0, 400), jarvis, t: Date.now() }].slice(-turns)); if (map.size > 200) map.delete(map.keys().next().value); },
    forget(user) { for (const [id, l] of map) { const k = l.filter((x) => x.user !== user); if (k.length) map.set(id, k); else map.delete(id); } },
  };
}
function limiter(max, ms) { const h = new Map(); return (k) => { const a = (h.get(k) ?? []).filter((x) => Date.now() - x < ms); const ok = a.length < max; if (ok) a.push(Date.now()); h.set(k, a); if (h.size > 1000) h.delete(h.keys().next().value); return ok; }; }

/* ---------- actions ---------- */
const user = { type: 'object', properties: { user: { type: 'string', description: 'مين', format: 'user' } }, required: ['user'], additionalProperties: false };
const setMute = (on) => async (a, { member, guild }, ctx) => {
  const m = guild.members.cache.get(String(a.user).replace(/\D/g, ''));
  const both = (k, v) => ({ say_ar: ctx.t(k, v, 'ar'), say_en: ctx.t(k, v, 'en') });
  if (!m) return { ok: false, ...both('who', { x: '?' }) };
  if (!m.voice?.channelId) return { ok: false, ...both('not_voice') };
  if (on && m.id === guild.ownerId && member.id !== m.id) return { ok: false, ...both('owner') };
  await m.voice.setMute(on, `by ${member.id}`);
  return { ok: true, ...both(on ? 'muted' : 'unmuted', { who: safe(m.displayName) }) };
};
const actions = [
  { name: 'assistant.mute', description: 'ميوت لعضو في الفويس (server mute)', args: user, level: 'everyone', permissions: [P.MuteMembers], danger: 'none', run: setMute(true) },
  { name: 'assistant.unmute', description: 'شيل الميوت من عضو (server unmute)', args: user, level: 'everyone', permissions: [P.MuteMembers], danger: 'none', run: setMute(false) },
];

const QUIET = { parse: [] };
const commands = [
  {
    data: new SlashCommandBuilder().setName('ask').setDescription('اطلب من Jarvis أو اسأله · Ask Jarvis').addStringOption((o) => o.setName('text').setDescription('عايز إيه؟').setRequired(true).setMaxLength(500)), level: 'everyone',
    async run(i, ctx) {
      await i.deferReply();
      const r = await handle(ctx, { text: i.options.getString('text'), member: i.member, guild: i.guild, channel: i.channel, interaction: i, source: 'slash' });
      await i.editReply({ content: r.text || '…', components: [], allowedMentions: QUIET });
      ctx.bus.emit('assistant:reply', { guildId: i.guildId, userId: i.user.id, channelId: i.channelId, source: 'slash', ...r });
    },
  },
  {
    data: new SlashCommandBuilder().setName('nickname').setDescription('الدلع اللي Jarvis يفهمه (ميشو، بوب..) · Names Jarvis understands')
      .addSubcommand((s) => s.setName('add').setDescription('ضيف دلع').addUserOption((o) => o.setName('user').setDescription('مين').setRequired(true)).addStringOption((o) => o.setName('name').setDescription('الدلع').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('remove').setDescription('امسح دلع').addStringOption((o) => o.setName('name').setDescription('الدلع').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('list').setDescription('كل الدلع')), level: 'mod',
    async run(i, ctx) {
      const { q } = S.get(ctx); const t = (k, v) => ctx.t(k, v, i.locale); const sub = i.options.getSubcommand(); let text;
      if (sub === 'list') { const l = q.nicks.all(i.guildId); text = l.length ? t('nick_list', { list: l.map((r) => `${r.name} = <@${r.user_id}>`).join('، ') }) : t('nick_empty'); } else {
        const name = fold(i.options.getString('name')).replace(/[^\p{L}\p{N} ]/gu, '').trim();
        if (sub === 'remove') text = q.del.run(i.guildId, name).changes ? t('nick_del') : t('nick_none');
        else if (name.length < 2 || name.length > 32) text = t('nick_bad');
        else { const u = i.options.getUser('user'); const has = q.one.get(i.guildId, name); if (has && has.user_id !== u.id) text = t('nick_taken'); else { q.add.run(i.guildId, name, u.id); text = t('nick_ok', { n: name, who: `<@${u.id}>` }); } }
      }
      await i.reply({ content: text.slice(0, 1900), flags: 64, allowedMentions: QUIET });
    },
  },
];

async function onMessage(ctx, msg) {
  if (!msg.guild || msg.author?.bot || msg.webhookId || msg.system || !msg.content) return;
  const me = ctx.client.user?.id; const tagged = new RegExp(`<@!?${me}>`).test(msg.content);
  if (!tagged && !(ctx.config.text_wake && stripWake(msg.content.slice(0, 60)).woke)) return;
  const member = msg.member ?? await msg.guild.members.fetch(msg.author.id).catch(() => null);
  if (!member || !S.get(ctx).chat(msg.author.id)) return;
  await msg.channel.sendTyping?.().catch(() => {});
  const r = await handle(ctx, { text: msg.content.replace(new RegExp(`<@!?${me}>`, 'g'), ' ').trim(), member, guild: msg.guild, channel: msg.channel, source: 'text' });
  if (r.text) await msg.reply({ content: r.text, allowedMentions: { parse: [], repliedUser: false } });
  ctx.bus.emit('assistant:reply', { guildId: msg.guild.id, userId: member.id, channelId: msg.channel.id, source: 'text', ...r });
}

export default {
  name: 'assistant',
  intents: [G.Guilds, G.GuildMembers, G.GuildMessages, G.MessageContent, G.GuildVoiceStates],
  permissions: [P.SendMessages, P.ReadMessageHistory, P.MuteMembers],
  env: ['ANTHROPIC_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY'],
  defaults: { text_wake: true, voice_order: ['claude', 'claude_fast'], voice_hedge_ms: 1500, order: ['claude', 'claude_fast', 'groq', 'openrouter', 'ollama', 'gemini'], allow_training_providers: false, providers: {}, max_tools: 10, memory_turns: 8, memory_minutes: 30, llm_per_user_per_minute: 4, timezone: 'Asia/Riyadh' },
  strings, actions, commands,
  events: { messageCreate: onMessage },
  async init(ctx) {
    ctx.db.migrate('assistant', ['CREATE TABLE assistant_nick (guild TEXT NOT NULL, name TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (guild, name))']);
    const c = ctx.config;
    S.set(ctx, {
      q: { nicks: ctx.db.prepare('SELECT name, user_id FROM assistant_nick WHERE guild = ? ORDER BY name'), one: ctx.db.prepare('SELECT user_id FROM assistant_nick WHERE guild = ? AND name = ?'), add: ctx.db.prepare('INSERT OR REPLACE INTO assistant_nick VALUES (?, ?, ?)'), del: ctx.db.prepare('DELETE FROM assistant_nick WHERE guild = ? AND name = ?'), forget: ctx.db.prepare('DELETE FROM assistant_nick WHERE user_id = ?') },
      memory: createMemory({ turns: c.memory_turns, minutes: c.memory_minutes }), pending: new Map(), limit: limiter(c.llm_per_user_per_minute, 60_000), chat: limiter(12, 60_000),
      llm: createLlm({ config: c, env: ctx.env ?? {}, log: ctx.log, kv: ctx.db.kv('assistant'), fetchFn: c.fetchFn ?? fetch }),
      clock: () => new Date().toLocaleString('en-GB', { timeZone: c.timezone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ` (${c.timezone})`,
    });
    for (const p of problems) ctx.log.warn(`lexicon: ${p}`);
    // spoken commands: speech module -> here -> speech module
    ctx.bus.on('speech:command', async (e) => {
      const guild = ctx.client.guilds.cache.get(e.guildId); const member = guild?.members.cache.get(e.userId); const channel = guild?.channels.cache.get(e.channelId);
      if (!member || !channel || !ctx.consent.has(e.userId, 'listen')) return;
      const t0 = Date.now(); if (ctx.can(member, 'owner')) ctx.log.info(`owner said: ${String(e.text).slice(0, 120)}`);
      try { const r = await handle(ctx, { text: e.text, member, guild, channel, source: 'voice' }); ctx.log.info(`voice answer ready in ${Date.now() - t0} ms via ${r.via}, ${String(r.text ?? '').length} letters`); ctx.bus.emit('assistant:reply', { guildId: guild.id, userId: member.id, channelId: channel.id, source: 'voice', ...r, t: { ...e.t, llm: Date.now() - t0 } }); } catch (x) { ctx.log.error('spoken command:', x); }
    });
  },
  status(ctx) { const st = S.get(ctx); const r = st?.llm.ready() ?? []; return r.length ? `LLM: ${r.join(' > ')}` : `الأوامر المحلية بس (${(ctx.config.order ?? []).map((n) => `${n}: ${st?.llm.why(n)}`).join('; ')})`; },
  async forget(userId, ctx) { const st = S.get(ctx); st.memory.forget(userId); st.q.forget.run(userId); for (const [k, v] of st.pending) if (k.endsWith(`:${userId}`) || v.people.includes(userId)) st.pending.delete(k); },
};
