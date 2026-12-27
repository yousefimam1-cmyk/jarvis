// The announcer: roast, hype, match intro, countdown, coin, dice, "who goes first", random champion, challenges, and (only when switched on) greetings.
import { GatewayIntentBits as G } from 'discord.js';
import { randomInt } from 'node:crypto';
import { P, S, I, U, B, ok, no, store, settings, setSetting, findMember, action, command, limiter } from '../utility/lib.js';
import { getJson } from '../utility/net.js';
import { ROASTS, HYPES, TITLES, LOL, TFT, CHAMPIONS } from './lines.js';

const DEFAULTS = { greet: false, greet_hours: 4 };
let st; let limit; const last = new Map(); const greeted = new Map(); const waiting = new Set();
/** A line that was not used just before. */
function pick(guildId, kind, all) { const k = `${guildId}:${kind}`; const old = last.get(k) ?? []; const pool = all.filter((x) => !old.includes(x)); const v = pool[randomInt(pool.length)]; last.set(k, [...old, v].slice(-Math.floor(all.length / 2))); return v; }
const mix = (a) => { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = randomInt(i + 1); [x[i], x[j]] = [x[j], x[i]]; } return x; };
const nameOf = (m) => String(m.displayName).replace(/[*_~`|\\<>@]/g, '').slice(0, 32) || 'Somebody';
const here = (m) => { const id = m.voice?.channelId; return id ? [...m.guild.members.cache.values()].filter((x) => x.voice?.channelId === id && !x.user?.bot) : []; };
const both = (s) => ok(s, s);
const isOut = (guildId, userId) => Boolean(st.get('out', guildId, userId));
/** The bot is in a voice room and this person is there too: say it. A spoken order is answered aloud anyway. */
function aloud(ctx, { member, guild, source }, r) {
  const at = ctx.voice.current(guild.id);
  if (r.ok && source !== 'voice' && at && member.voice?.channelId === at.channelId) ctx.bus.emit('speech:say', { guildId: guild.id, text: r.say_en, lang: 'en' });
  return r;
}

/* ---------- champions: Riot's public Data Dragon, no key ---------- */
let champs = null; let asked = 0;
export async function champions(ctx, now = Date.now()) {
  if (champs && now - asked < 24 * 3600_000) return champs;
  if (now - asked < 600_000 && asked) return champs ?? CHAMPIONS;                           // it failed a moment ago
  asked = now;
  try {
    const o = { fetchFn: ctx.config.fetchFn ?? fetch, timeout: 2000 };
    const [v] = await getJson('https://ddragon.leagueoflegends.com/api/versions.json', o); if (!/^[\d.]+$/.test(v)) throw new Error('odd version');
    const d = (await getJson(`https://ddragon.leagueoflegends.com/cdn/${v}/data/en_US/champion.json`, o)).data;
    const all = Object.fromEntries(Object.values(d).map((c) => [String(c.name), c.tags ?? []])); if (Object.keys(all).length > 50) champs = all;
  } catch (e) { ctx.log.info(`champion list: ${e.message}, using the short one`); }
  return champs ?? CHAMPIONS;
}
const CLASS = { fighter: 'Fighter', tank: 'Tank', mage: 'Mage', assassin: 'Assassin', marksman: 'Marksman', support: 'Support' };

const hype = (name, desc, props, required, run, opts) => action(`hype.${name}`, desc, props, required, run, opts);
const about = (kind, lines) => (a, who, ctx) => {
  const { member, guild } = who; const m = a.user ? findMember(guild, a.user) : member;
  if (!m) return no('مش لاقيه.', 'I cannot find that person.');
  if (m.id === ctx.client.user?.id) return both(kind === 'roast' ? 'Roast me? I run on two processors and I still carry this server.' : 'Me? I never sleep, I never tilt, and I still play your songs.');
  if (m.user?.bot) return no('ده بوت.', 'That one is a bot. It has suffered enough.');
  if (isOut(guild.id, m.id)) return no(`${nameOf(m)} مش عايز.`, m.id === member.id ? 'You opted out. Say "you can roast me" to come back.' : `${nameOf(m)} has opted out. I keep my word.`);
  if (!limit(member.id)) return no('واحدة واحدة.', 'Easy. Let the last one burn first.');
  return aloud(ctx, who, both(pick(guild.id, kind, lines).replaceAll('{n}', nameOf(m))));
};

const actions = [
  hype('roast', 'Friendly gaming roast of somebody · هزار على حد', { user: U('مين · who') }, [], about('roast', ROASTS)),
  hype('hype', 'Hype somebody up · شجع حد', { user: U('مين · who') }, [], about('hype', HYPES)),
  hype('optout', 'No roasts, hype or greetings about you (off = allow again) · محدش يهزر معايا', { off: B('false = ارجع تاني') }, [], (a, { member, guild }) => {
    if (a.off === false) { st.del('out', guild.id, member.id); return ok('رجعت معانا.', 'Welcome back to the danger zone.'); }
    st.put('out', guild.id, member.id, 1, member.id); return ok('تمام، مش هجيب سيرتك.', 'Understood. I will not joke about you or greet you.');
  }),
  hype('intro', 'Announce the players, or the two teams of the last split, like a big match · قدم اللاعيبة', {}, [], (_a, who, ctx) => {
    const { member, guild } = who; const people = here(member).filter((m) => !isOut(guild.id, m.id)).slice(0, 10);
    if (!people.length) return no('ادخل روم صوت الأول.', 'Join a voice room first.');
    if (!limit(member.id)) return no('واحدة واحدة.', 'One show at a time.');
    const titles = mix(TITLES); const call = (m) => `${nameOf(m)}, ${titles.pop() ?? 'the legend'}`;
    // teams made by "split us in two teams" (rooms module) in the last 6 hours
    let teams = [];
    if (ctx.isEnabled('rooms')) { const r = ctx.db.prepare("SELECT data, ts FROM rooms_docs WHERE kind = 'teams' AND guild = ? AND id = 'current'").get(guild.id); if (r && Date.now() - r.ts < 6 * 3600_000) teams = JSON.parse(r.data).teams.map((t) => t.map((id) => guild.members.cache.get(id)).filter((m) => m?.voice?.channelId && !isOut(guild.id, m.id))).filter((t) => t.length); }
    const text = teams.length === 2 && teams.flat().length <= 10
      ? `Tonight, on one side: ${teams[0].map(call).join('. ')}. On the other side: ${teams[1].map(call).join('. ')}. Let us get ready!`
      : `Ladies and gentlemen, your players tonight. ${people.map(call).join('. ')}. Good luck to everyone else!`;
    return aloud(ctx, who, both(text));
  }),
  hype('countdown', 'Spoken countdown · عد تنازلي', { from: I('من كام · from', 3, 10) }, [], (a, who, ctx) => {
    const n = a.from ?? 3; const w = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'].slice(0, n).reverse();
    return aloud(ctx, who, both(`${w.map((x) => `${x[0].toUpperCase()}${x.slice(1)}.`).join(' ')} Go!`));
  }),
  hype('coin', 'Flip a coin · ملك ولا كتابة', {}, [], (_a, who, ctx) => { const h = randomInt(2); return aloud(ctx, who, ok(`🪙 ${h ? 'ملك' : 'كتابة'}`, h ? 'Heads.' : 'Tails.')); }),
  hype('dice', 'Roll dice · ارمي الزهر', { count: I('كام زهر · dice', 1, 6), sides: I('كام وش · sides', 2, 100) }, [], (a, who, ctx) => {
    const l = Array.from({ length: a.count ?? 1 }, () => randomInt(a.sides ?? 6) + 1); const sum = l.reduce((x, y) => x + y, 0);
    return aloud(ctx, who, both(l.length === 1 ? `🎲 ${l[0]}.` : `🎲 ${l.join(', ')}. That is ${sum}.`));
  }),
  hype('pick', 'Pick one at random: a person in the room, or one of the options · اختار حد أو حاجة', { options: S('a or b or c') }, [], (a, who, ctx) => {
    const { member } = who;
    if (a.options) { const l = [...new Set(a.options.split(/\s*[|,،]\s*|\s+(?:or|ولا|او|أو)\s+/i).map((x) => x.trim().slice(0, 60)).filter(Boolean))]; return l.length < 2 ? no('اديني اختيارين على الأقل.', 'Give me at least two options.') : aloud(ctx, who, both(`I say: ${l[randomInt(l.length)]}.`)); }
    const l = here(member); if (!l.length) return no('ادخل روم صوت الأول.', 'Join a voice room first.');
    return aloud(ctx, who, both(l.length === 1 ? 'You are alone here, so it is you.' : `It is ${nameOf(l[randomInt(l.length)])}.`));
  }),
  hype('champion', 'Random League champion, also by class · بطل عشوائي', { kind: S('النوع · class', { enum: Object.keys(CLASS) }), everyone: B('واحد لكل اللي في الروم · one for each') }, [], async (a, who, ctx) => {
    const all = Object.entries(await champions(ctx)).filter(([, tags]) => !a.kind || tags.includes(CLASS[a.kind])).map(([n]) => n); const l = mix(all);
    const people = a.everyone ? here(who.member).slice(0, 10) : [];
    return aloud(ctx, who, both(people.length > 1 ? `${people.map((m, i) => `${nameOf(m)}: ${l[i % l.length]}`).join('. ')}.` : `Your champion is ${l[0]}. No swapping.`));
  }),
  hype('challenge', 'A challenge for the next game of League or TFT · تحدي للجيم الجاي', { game: S('اللعبة · game', { enum: ['league', 'tft'] }) }, [], (a, who, ctx) => aloud(ctx, who, both(`Challenge: ${pick(who.guild.id, a.game ?? 'league', a.game === 'tft' ? TFT : LOL)}`))),
  hype('greet', 'Greet friends by name when they join the room of Jarvis (off by default) · سلم على اللي يدخل', { on: B('on / off') }, ['on'], (a, { guild }) => { setSetting(st, guild.id, { greet: a.on }); return a.on ? ok('هسلم على اللي يدخل.', 'I will greet people who join me. Anyone can opt out.') : ok('مش هسلم.', 'No more greetings.'); }, { level: 'mod' }),
];

/** Somebody comes into the room where Jarvis is. Off unless switched on; once per person in some hours; never for people who opted out. */
export function onVoice(ctx, old, now) {
  const guild = now?.guild; const at = guild && ctx.voice.current(guild.id); const m = now?.member;
  if (!at || !m || m.user?.bot || now.channelId !== at.channelId || old?.channelId === now.channelId) return;
  const c = settings(st, ctx, guild.id, DEFAULTS); if (!c.greet || isOut(guild.id, m.id)) return;
  const k = `${guild.id}:${m.id}`; if (Date.now() - (greeted.get(k) ?? 0) < c.greet_hours * 3600_000) return;
  greeted.set(k, Date.now());
  // their own ears need a moment to connect
  const x = setTimeout(() => { waiting.delete(x); if (m.voice?.channelId === ctx.voice.current(guild.id)?.channelId) ctx.bus.emit('speech:say', { guildId: guild.id, text: pick(guild.id, 'greet', ['Welcome, {n}.', 'Good to see you, {n}.', '{n} is here.', 'Hello, {n}.', '{n} has joined us.', 'There you are, {n}.']).replace('{n}', nameOf(m)), lang: 'en' }); }, ctx.config.greet_delay_ms);
  x.unref?.(); waiting.add(x);
}

export default {
  name: 'hype',
  intents: [G.Guilds, G.GuildVoiceStates],
  permissions: [P.SendMessages],
  defaults: { greet_delay_ms: 1500 },
  actions,
  commands: [command('hype', 'المذيع: هزار وتشجيع وعملة وزهر · Announcer, roasts, coin, dice, champions', 'everyone', actions)],
  events: { voiceStateUpdate: onVoice },
  async init(ctx) { st = store(ctx, 'hype'); limit = limiter(5, 60_000); last.clear(); greeted.clear(); champs = null; asked = 0; },
  async stop() { for (const x of waiting) clearTimeout(x); waiting.clear(); },
  async forget(userId) { st.forgetUser(userId); for (const k of greeted.keys()) if (k.endsWith(`:${userId}`)) greeted.delete(k); },
};
