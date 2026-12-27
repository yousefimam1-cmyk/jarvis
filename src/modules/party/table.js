// One running game per server: speaks, listens to answers (voice and chat), keeps the score, and stops cleanly at any moment.
import { plain } from './judge.js';
import { startsOrder } from '../assistant/lexicon.js';

const tables = new Map();                                    // guildId -> table
export const tableOf = (guildId) => tables.get(guildId) ?? null;
export class Over extends Error {}

const STOP = /^(?:please )?(?:stop|end|quit|cancel|finish|وقف|اقفل|كفايه|بطل|خلص) (?:the |this |ال)?(?:game|quiz|trivia|round|لعبه|اللعبه|لعب|كويز)(?: please)?$/;
const STOP_NAMED = /^(?:please )?(?:stop|stop it|enough|quit|end it|stop everything|stop playing|shut up|وقف|كفايه|خلاص|بس|اسكت)(?: please)?$/;      // only after "Jarvis"
const PASS = /^(?:skip|pass|next|next question|next one|skip (?:it|this|this one|this question|the question)|i give up|we give up|عدي|عديها|اللي بعده|اللي بعدها)$/;
const AGAIN = /^(?:repeat|repeat (?:it|that|the question)|say (?:it|that) again|again|what was the question|what|what did you say|عيد|تاني|قول تاني|عيد السؤال)$/;
export const humans = (guild, channelId) => [...guild.members.cache.values()].filter((m) => m.voice?.channelId === channelId && !m.user?.bot);
const clean = (s) => String(s ?? '').replace(/([*_~`|\\<>@])/g, '').slice(0, 32);
export const nameOf = (m) => clean(m?.displayName) || 'Somebody';

/**
 * open(ctx, {member, guild, channel, title}) -> table, or {error:[ar,en]}
 * In a voice room Jarvis speaks and hears; without one the game runs in the chat.
 */
export async function open(ctx, { member, guild, channel, title }) {
  if (tables.has(guild.id)) return { error: ['فيه لعبة شغالة. قول "stop the game" الأول.', `${tables.get(guild.id).title} is still running. Say "stop the game" first.`] };
  const room = member.voice?.channel ?? null;
  if (!room && !channel?.send) return { error: ['ادخل روم صوت أو اكتبها في شات.', 'Join a voice room or use a text channel.'] };
  const t = { ctx, guild, guildId: guild.id, channel, title, starter: member.id, roomId: room?.id ?? null, scores: new Map(), over: null, window: null, joined: false, pace: ctx.config.pace ?? 1, timers: new Set() };
  tables.set(guild.id, t);
  t.ended = new Promise((r) => { t.finish = r; });
  if (room) {
    try { await ctx.voice.join(room, 'party'); t.joined = true; } catch (e) {
      if (tables.get(guild.id) === t) tables.delete(guild.id);
      return { error: e.code === 'BUSY' ? ['أنا في روم تانية دلوقتي.', 'I am busy in another room.'] : ['مش عارف أدخل الروم.', 'I could not join the room.'] };
    }
    if (t.over) { ctx.voice.leave(guild.id, 'party'); return { error: ['اتلغت.', 'Cancelled.'] }; }
  }
  t.life = setTimeout(() => end(t), (ctx.config.max_minutes ?? 15) * 60_000); t.life.unref?.();
  return t;
}
/** Ends it at once: the speech, the question, the clip. */
export function stop(t, why = 'stopped') {
  if (!t || t.over) return false;
  t.over = why; clearTimeout(t.life); for (const x of t.timers) clearTimeout(x);
  if (t.joined && why !== 'done') t.ctx.bus.emit('speech:hush', { guildId: t.guildId });
  t.clip?.(); disarm(t); t.window?.close(); t.finish(why);
  if (tables.get(t.guildId) === t) tables.delete(t.guildId);
  if (t.joined) t.ctx.voice.leave(t.guildId, 'party');
  return true;
}
const check = (t) => { if (t.over) throw new Over(t.over); };
export async function pause(t, ms) {
  check(t);
  await Promise.race([t.ended, new Promise((r) => { const x = setTimeout(() => { t.timers.delete(x); r(); }, ms * t.pace); t.timers.add(x); })]);
  check(t);
}
export async function write(t, text) {
  check(t); await Promise.resolve(t.channel?.send?.({ content: String(text).slice(0, 1900), allowedMentions: { parse: [] } })).catch((e) => t.ctx.log.debug(`party: ${e.message}`)); check(t);
}
/** Says a line and waits until it was heard. No voice (or none left today) = the chat text is enough, the game goes on. */
export async function say(t, spoken, written = null) {
  check(t);
  if (written) await write(t, written);
  if (!t.joined || !spoken) return false;
  const said = await Promise.race([t.ended, new Promise((done) => {
    const x = setTimeout(() => { t.timers.delete(x); done(false); }, 25_000); x.unref?.(); t.timers.add(x);
    const fin = (r) => { clearTimeout(x); t.timers.delete(x); done(r); };
    if (!t.ctx.bus.emit('speech:say', { guildId: t.guildId, text: String(spoken).replace(/[_*]/g, ' '), lang: 'en', done: fin })) fin(false);
  })]);
  check(t); return said;
}
export const players = (t) => (t.roomId ? humans(t.guild, t.roomId).map((m) => m.id) : []);
const arm = (t, ids, ms) => { if (t.joined && ids.length) t.ctx.bus.emit('speech:arm', { guildId: t.guildId, userIds: ids, ms }); };
function disarm(t) { if (t.armed) { t.armed = false; arm(t, players(t), 0); } }

/**
 * Opens the ears for `ms`. judge(text, member) -> anything but null/false = an accepted answer.
 *   first: true  the first accepted answer ends it. Two at nearly the same moment: the one who finished speaking first; within 150 ms both.
 *   first: false everybody may answer once, until the time is over (or everybody in the room did).
 *   only: [ids]  whose turn it is.   tries: wrong answers per person.
 * -> {hits:[{member, value}], passed}
 */
export async function ask(t, { judge, ms = 12_000, first = true, only = null, tries = 2, repeat = null }) {
  check(t);
  const w = { hits: [], wrong: new Map(), passed: false, repeated: false };
  await new Promise((done) => {
    let limit; let beat; const until = Date.now() + ms * t.pace;
    const may = (id) => (!only || only.includes(id)) && (w.wrong.get(id) ?? 0) < tries && !w.hits.some((h) => h.member.id === id);
    const listen = () => { const left = until - Date.now(); if (left > 0) { t.armed = true; arm(t, players(t).filter(may), left); } };
    w.close = () => { clearTimeout(limit); clearInterval(beat); clearTimeout(w.settle); if (t.window === w) t.window = null; done(); };
    const settle = () => {                                    // somebody else may have been quicker, but is still being written down
      if (w.settle) return; clearTimeout(limit);
      w.settle = setTimeout(w.close, (t.ctx.config.settle_ms ?? 900) * t.pace);
    };
    w.take = (member, text, at, { spoken, woke }) => {
      if (spoken && member.voice?.channelId !== t.roomId) return false;
      const p = plain(text);
      if (!w.settle && PASS.test(p) && (!only || only.includes(member.id))) { w.passed = true; w.close(); return true; }
      if (spoken && AGAIN.test(p) && repeat) { if (!w.repeated) { w.repeated = true; void say(t, repeat).catch(() => {}); } return true; }
      if (!may(member.id)) return !woke;
      const value = judge(text, member);
      if (value !== null && value !== undefined && value !== false) {
        w.hits.push({ member, value, at });
        if (first) settle(); else { const all = players(t); if (all.length && all.every((id) => w.hits.some((h) => h.member.id === id))) w.close(); }
        return true;
      }
      if (woke && (startsOrder(p) || p.split(' ').length > 4)) return false;                // "Jarvis, turn the music down": not an answer
      w.wrong.set(member.id, (w.wrong.get(member.id) ?? 0) + 1);
      return true;
    };
    t.window = w; limit = setTimeout(w.close, ms * t.pace); beat = setInterval(listen, 2500 * t.pace); listen();
  });
  disarm(t); check(t);
  w.hits.sort((a, b) => a.at - b.at);
  if (first && w.hits.length) { const [a] = w.hits; w.hits = w.hits.filter((h) => h.at - a.at <= 150); }
  return w;
}

/** A sentence from the microphones. Sets e.taken when it belongs to the game. */
export function heard(ctx, e) {
  const t = tables.get(e.guildId); if (!t || t.over) return;
  const member = t.guild.members.cache.get(e.userId); const p = plain(e.text); if (!member) return;
  if (STOP.test(p) || (e.woke !== false && STOP_NAMED.test(p))) { e.taken = true; end(t, member); return; }
  if (t.window?.take(member, e.text, e.t?.end ?? Date.now(), { spoken: true, woke: e.woke !== false })) { e.taken = true; return; }
  if (e.woke === false) e.taken = true;                      // it was heard only because of the game: never pass it on
}
export function typed(msg) {
  const t = tables.get(msg.guild?.id); if (!t || t.over || msg.author?.bot || !msg.content || msg.channel.id !== t.channel?.id) return;
  const member = msg.member ?? t.guild.members.cache.get(msg.author.id); const p = plain(msg.content.replace(/<@!?\d+>/g, ' ')).replace(/^(?:hey |يا )?(?:jarvis|جارفيس) /, ''); if (!member) return;
  if (STOP.test(p)) { end(t, member); return; }
  if (/^[!/<]/.test(msg.content) || msg.content.length > 80 || /^(?:hey |يا )?(?:jarvis|جارفيس)/i.test(msg.content)) return;
  t.window?.take(member, msg.content, Date.now(), { spoken: false, woke: false });
}
/** Stopped by a person, the clock or an empty room: says so in the chat, with the score so far. */
export function end(t, member = null, aloud = true) {
  if (!t || t.over) return false;
  const board = scoreLine(t); const { channel, ctx, guildId, joined } = t;
  stop(t, 'stopped');
  void Promise.resolve(channel?.send?.({ content: `⏹️ ${t.title} stopped${member ? ` by ${nameOf(member)}` : ''}.${board ? `\n${board}` : ''}`, allowedMentions: { parse: [] } })).catch(() => {});
  if (aloud && joined && ctx.voice.current(guildId)) ctx.bus.emit('speech:say', { guildId, text: 'Game stopped.', lang: 'en' });
  return true;
}

export const point = (t, member, n = 1) => { const s = t.scores.get(member.id) ?? { member, n: 0 }; s.n += n; t.scores.set(member.id, s); return s.n; };
export const ranking = (t) => [...t.scores.values()].filter((s) => s.n > 0).sort((a, b) => b.n - a.n);
export const scoreLine = (t) => ranking(t).map((s, i) => `${['🥇', '🥈', '🥉'][i] ?? '▫️'} ${nameOf(s.member)}: ${s.n}`).join('\n');
