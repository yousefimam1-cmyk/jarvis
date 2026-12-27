// Party games led by Jarvis: he asks out loud, people shout the answer. By voice ("play trivia"), /party, and in the chat without a voice room.
import { GatewayIntentBits as G } from 'discord.js';
import { P, S, I, ok, no, QUIET, store, action, command } from '../utility/lib.js';
import * as games from './games.js';
import { TOPICS } from './questions.js';
import { open, stop, end, heard, typed, tableOf, humans, nameOf, Over } from './table.js';
import { libraryOf, playerOf } from '../music/index.js';

let st; const running = new Set(); const offs = [];
const TITLES = { trivia: 'Trivia', whoami: 'Who am I', rather: 'Would you rather', chain: 'Word chain', song: 'Guess the song' };

/** Starts a game and answers at once; the game goes on by itself. */
async function begin(ctx, who, kind, args = {}) {
  const t = await open(ctx, { ...who, title: TITLES[kind] });
  if (t.error) return no(...t.error);
  const job = (async () => {
    let win = null; let why = 'done';
    try { win = await games[kind](t, args); } catch (e) { if (e instanceof Over) why = null; else { why = 'error'; ctx.log.error(`${kind}:`, e); void t.channel?.send?.({ content: '⚠️ The game broke, sorry.', allowedMentions: QUIET })?.catch?.(() => {}); } } finally {
      if (why) stop(t, why);
      if (args.after) await Promise.resolve(args.after()).catch((e) => ctx.log.warn(`party: ${e.message}`));
    }
    for (const m of win ?? []) if (new Set([...t.scores.keys(), ...(args.ids ?? [])]).size > 1 || kind === 'chain') addWin(who.guild.id, m.id);
  })();
  running.add(job); void job.finally(() => running.delete(job));
  // asked by voice: the game speaks for itself, a second "started" would only be in its way
  return who.source === 'voice' ? { ok: true, say_ar: '', say_en: '' } : ok(`🎮 يلا: ${TITLES[kind]}. قول "stop the game" عشان توقف.`, `🎮 ${TITLES[kind]} is starting. Say "stop the game" to end it.`);
}
function addWin(guildId, userId) { const w = st.get('win', guildId, userId) ?? { n: 0 }; st.put('win', guildId, userId, { n: w.n + 1 }, userId); }

const party = (name, desc, props, required, run) => action(`party.${name}`, desc, props, required, run);
const rounds = (max) => ({ rounds: I('كام جولة · rounds', 1, max) });
const actions = [
  party('trivia', 'Spoken trivia game: Jarvis asks, first right answer wins · أسئلة بالصوت', { ...rounds(15), topic: S('الموضوع · topic', { enum: TOPICS }) }, [], (a, who, ctx) => begin(ctx, who, 'trivia', a)),
  party('whoami', 'Guessing game with clues: a champion, an animal, a game · أنا مين؟', rounds(8), [], (a, who, ctx) => begin(ctx, who, 'whoami', a)),
  party('rather', 'Would you rather: everybody picks one of two · تختار إيه', rounds(10), [], (a, who, ctx) => begin(ctx, who, 'rather', a)),
  party('chain', 'Word chain, everybody in the room in turn · سلسلة كلمات', {}, [], (_a, who, ctx) => {
    const ids = who.member.voice?.channelId ? humans(who.guild, who.member.voice.channelId).map((m) => m.id) : [who.member.id];
    return begin(ctx, who, 'chain', { ids });
  }),
  party('song', 'Guess the song from the server\'s own library · خمن الأغنية', rounds(15), [], async (a, who, ctx) => {
    const { member, guild, channel } = who; const library = ctx.isEnabled('music') ? libraryOf(ctx) : null; const songs = library ? games.songsFor(library, guild.id) : [];
    if (!member.voice?.channelId) return no('ادخل روم صوت الأول.', 'Join a voice room first.');
    if (songs.length < 4) return no('محتاج 4 أغاني على الأقل في المكتبة (/library upload).', 'I need at least 4 songs in the library. Add some with /library upload.');
    if (tableOf(guild.id)) return no('فيه لعبة شغالة.', 'A game is already running. Say "stop the game" first.');
    const p = playerOf(ctx, guild.id); let after;
    if (p.current && !p.paused) {                              // the music of the bot would give two songs at once
      const by = { member, guild, channel, source: 'party' }; const r = await ctx.actions.invoke('music.pause', {}, by); if (!r.ok) return r;
      const was = p.current; after = () => (p.current === was && p.paused ? ctx.actions.invoke('music.resume', {}, by) : null);
    }
    const r = await begin(ctx, who, 'song', { ...a, songs, after }); if (!r.ok) await after?.();
    return r;
  }),
  party('stop', 'Stop the running party game · وقف اللعبة', {}, [], (_a, { member, guild, source }, ctx) => {
    const t = tableOf(guild.id); if (!t) return no('مفيش لعبة شغالة.', 'No game is running.');
    if (t.roomId && member.voice?.channelId !== t.roomId && member.id !== t.starter && !ctx.can(member, 'mod')) return no('لازم تكون في الروم.', 'You are not in that room.');
    end(t, member, source !== 'voice'); return ok('وقفتها.', 'Game stopped.');
  }),
  party('scores', 'Who has won the most party games · مين كسب أكتر', {}, [], (_a, { guild }) => {
    const l = st.list('win', guild.id).filter((r) => guild.members.cache.has(r.user)).sort((a, b) => b.data.n - a.data.n).slice(0, 10).map((r, i) => `${i + 1}. ${nameOf(guild.members.cache.get(r.user))}: ${r.data.n}`);
    return l.length ? ok(`🏆\n${l.join('\n')}`, `🏆 Game wins\n${l.join('\n')}`) : ok('لسه محدش كسب.', 'Nobody has won yet.');
  }),
];

const HALT = new Set(['music.stop', 'music.leave', 'soundboard.stop']);
export default {
  name: 'party',
  intents: [G.Guilds, G.GuildMessages, G.MessageContent, G.GuildVoiceStates],
  permissions: [P.SendMessages, P.Connect, P.Speak],
  defaults: { max_minutes: 15, settle_ms: 900, clip_volume: 0.5, pace: 1 },
  actions,
  commands: [command('party', 'ألعاب في الروم مع Jarvis · Party games in the call', 'everyone', actions)],
  events: {
    messageCreate: (_ctx, msg) => typed(msg),
    voiceStateUpdate(_ctx, old, now) {
      const t = tableOf((now ?? old).guild?.id); if (t?.roomId && old?.channelId === t.roomId && now?.channelId !== t.roomId && !humans(t.guild, t.roomId).length) end(t, null, false);
    },
  },
  status: (ctx) => { const n = [...ctx.client.guilds.cache.keys()].filter(tableOf).length; return n ? `${n} running` : ''; },
  async init(ctx) {
    st = store(ctx, 'party');
    const on = (ev, fn) => { ctx.bus.on(ev, fn); offs.push(() => ctx.bus.off(ev, fn)); };
    on('speech:heard', (e) => heard(ctx, e));
    on('voice:left', ({ guildId }) => { const t = tableOf(guildId); if (t?.joined) end(t, null, false); });
    on('voice:moved', ({ guildId, to }) => { const t = tableOf(guildId); if (t?.joined && t.roomId !== to) end(t, null, false); });
    // /stop stops everything that makes noise. "pause" with nothing else playing means the game as well.
    on('action', ({ name, ok: done, guildId, userId, source }) => {
      const t = tableOf(guildId); if (!t || source === 'party') return;
      if (HALT.has(name) || (name === 'music.pause' && !done)) end(t, t.guild.members.cache.get(userId), source !== 'voice');
    });
  },
  async stop(ctx) {
    for (const g of ctx.client.guilds.cache.keys()) stop(tableOf(g), 'shutdown');
    await Promise.allSettled([...running]); offs.splice(0).forEach((f) => f());
  },
  async forget(userId) { st.forgetUser(userId); },
};
