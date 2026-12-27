import { GatewayIntentBits as G, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { randomInt } from 'node:crypto';
import { P, S, I, U, B, ok, no, QUIET, store, settings, findMember, fold, has, action, command, limiter } from '../utility/lib.js';
import { TRIVIA, WORDS } from './questions.js';
import { riotClient } from './riot.js';

const DEFAULTS = { platform: 'euw1', region: 'europe', daily: 100, triviaPrize: 20, scramblePrize: 15 };
let st, env = {}, ownFetch;
let playLimit = limiter(5, 60_000);
let riotLimit = limiter(5, 60_000);
const open = new Map(); // trivia id -> {answer, until, tried}
const scrambles = new Map(); // channel -> {word, until}
let seq = 0;
const cfgOf = (ctx, gid) => settings(st, ctx, gid, DEFAULTS);

/* coins are play money: no buying, no selling, no betting */
const coins = (gid, uid) => st.get('wallet', gid, uid)?.coins ?? 0;
function pay(gid, uid, n) {
  const w = st.get('wallet', gid, uid) ?? { coins: 0 };
  st.put('wallet', gid, uid, { ...w, coins: w.coins + n }, uid);
}
const mix = (a) => { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = randomInt(i + 1); [x[i], x[j]] = [x[j], x[i]]; } return x; };
const slow = () => no('استنى شوية.', 'Slow down.');

async function riot(ctx, member, guild, riotId, fn) {
  if (!env.RIOT_API_KEY) return no('إحصائيات Riot مقفولة: مفيش مفتاح.', 'Riot stats are off: RIOT_API_KEY is not set.');
  const id = riotId || st.get('riot', guild.id, member.id)?.id;
  const m = /^(.{3,16})#([^#\s]{2,5})$/u.exec(String(id ?? '').trim());
  if (!m) return no('اكتب الاسم كده: Name#TAG (أو اربطه بـ /game link).', 'Use Name#TAG.');
  if (!riotLimit(member.id)) return slow();
  const api = riotClient(env.RIOT_API_KEY, { ...cfgOf(ctx, guild.id), fetchFn: ownFetch });
  try {
    const acc = await api.account(m[1], m[2]);
    return await fn(api, acc, `${acc.gameName}#${acc.tagLine}`);
  } catch (e) {
    if (e.status === 404) return no('مش لاقي الحساب ده.', 'Account not found.');
    if (e.status === 429) return no('Riot بيقول استنى شوية.', 'Rate limited by Riot.');
    if (e.status === 401 || e.status === 403) return no('مفتاح Riot مش شغال.', 'The Riot key was refused.');
    throw e;
  }
}
const ranks = (list) => list.map((r) => `${r.queueType.replace('RANKED_', '')}: ${r.tier ? `${r.tier} ${r.rank} · ${r.leaguePoints} LP` : (r.ratedTier ?? '—')} (${r.wins ?? 0}W ${r.losses ?? 0}L)`).join('\n') || 'لسه مش ranked.';

const game = (name, desc, props, required, run, opts) => action(`game.${name}`, desc, props, required, run, opts);

const actions = [
  game('trivia', 'سؤال معلومات', {}, [], async (_a, { member, guild, channel, source }, ctx) => {
    // asked out loud in a call: the spoken game, not buttons nobody can press while playing
    if (source === 'voice' && ctx.actions?.has('party.trivia')) return ctx.actions.invoke('party.trivia', {}, { member, guild, channel, source });
    if (!channel?.send) return no('اكتبها في قناة شات.', 'Use a text channel.');
    if (!playLimit(channel.id)) return slow();
    const [q, ...opts] = TRIVIA[randomInt(TRIVIA.length)];
    const shown = mix(opts);
    const id = `${Date.now().toString(36)}${seq++}`;
    open.set(id, { answer: shown.indexOf(opts[0]), guild: guild.id, until: Date.now() + 60_000, tried: new Set() });
    if (open.size > 100) open.delete(open.keys().next().value);
    await channel.send({ content: `❓ ${q}`, components: [new ActionRowBuilder().addComponents(shown.map((o, i) => new ButtonBuilder().setCustomId(`games:trivia:${id}:${i}`).setLabel(o).setStyle(ButtonStyle.Primary)))], allowedMentions: QUIET });
    return ok('السؤال نزل، أول إجابة صح تكسب.', 'Question posted.', { private: true });
  }),
  game('scramble', 'رتب الحروف', {}, [], async (_a, { channel }) => {
    if (!channel?.send) return no('اكتبها في قناة شات.', 'Use a text channel.');
    if (scrambles.get(channel.id)?.until > Date.now()) return no('فيه كلمة شغالة.', 'One is already running.');
    if (!playLimit(channel.id)) return slow();
    const word = WORDS[randomInt(WORDS.length)];
    let jumbled = word;
    while (jumbled === word) jumbled = mix([...word]).join('');
    scrambles.set(channel.id, { word, until: Date.now() + 90_000 });
    return ok(`🔤 رتب الحروف: **${[...jumbled].join(' ')}**`, `Unscramble: ${[...jumbled].join(' ')}`);
  }),
  game('daily', 'مكافأة كل يوم (عملات وهمية)', {}, [], async (_a, { member, guild }, ctx) => {
    const w = st.get('wallet', guild.id, member.id) ?? { coins: 0 };
    if (w.daily && Date.now() - w.daily < 22 * 3600_000) return no(`تعالى <t:${Math.floor((w.daily + 22 * 3600_000) / 1000)}:R>`, 'Come back later.');
    const n = cfgOf(ctx, guild.id).daily;
    st.put('wallet', guild.id, member.id, { coins: w.coins + n, daily: Date.now() }, member.id);
    return ok(`+${n} 🪙 (معاك ${w.coins + n})`, `+${n} coins`);
  }),
  game('balance', 'معاك كام', { user: U('مين') }, [], async (a, { member, guild }) => {
    const m = a.user ? findMember(guild, a.user) : member;
    if (!m) return no('مش لاقيه.', 'Not found.');
    return ok(`${m.displayName}: ${coins(guild.id, m.id)} 🪙`, `${m.displayName}: ${coins(guild.id, m.id)} coins`);
  }),
  game('give', 'ادي حد من عملاتك', { user: U('مين'), amount: I('كام', 1, 100000) }, ['user', 'amount'], async (a, { member, guild }) => {
    const m = findMember(guild, a.user);
    if (!m || m.user.bot || m.id === member.id) return no('مينفعش.', 'Not possible.');
    if (coins(guild.id, member.id) < a.amount) return no('معكش كفاية.', 'Not enough coins.');
    pay(guild.id, member.id, -a.amount); pay(guild.id, m.id, a.amount);
    return ok(`اديت <@${m.id}> ${a.amount} 🪙`, `Sent ${a.amount}.`);
  }),
  game('rich', 'أغنى الناس', {}, [], async (_a, { guild }) => {
    const t = st.list('wallet', guild.id).sort((x, y) => y.data.coins - x.data.coins).slice(0, 10).map((r, i) => `${i + 1}. <@${r.user}> — ${r.data.coins} 🪙`).join('\n') || 'لسه مفيش.';
    return ok(t, t);
  }),
  game('add', 'ضيف أو شيل لعبة من قايمة الاقتراحات', { name: S('اللعبة'), min: I('أقل عدد', 1, 50), max: I('أكتر عدد', 1, 100), remove: B('شيلها') }, ['name'], async (a, { guild }) => {
    const key = fold(a.name).slice(0, 50);
    if (a.remove) return st.del('game', guild.id, key) ? ok('اتشالت.', 'Removed.') : no('مش موجودة.', 'Not found.');
    st.put('game', guild.id, key, { name: a.name.slice(0, 50), min: a.min ?? 1, max: a.max ?? 100 });
    return ok('اتضافت.', 'Added.');
  }, { level: 'mod', perms: [P.ManageGuild] }),
  game('pick', 'نلعب إيه النهارده؟', {}, [], async (_a, { member, guild }) => {
    const n = [...(member.voice.channel?.members.values() ?? [])].filter((m) => !m.user.bot).length || 1;
    const fit = st.list('game', guild.id).map((r) => r.data).filter((g) => n >= g.min && n <= g.max);
    if (!fit.length) return no(`مفيش لعبة مناسبة لـ${n}. ضيفوا بـ /game add`, `No game fits ${n} players.`);
    const g = fit[randomInt(fit.length)];
    return ok(`🎲 العبوا **${g.name}** (${n} في الروم)`, `Play ${g.name}`);
  }),
  game('link', 'اربط Riot ID بتاعك', { riot_id: S('Name#TAG') }, ['riot_id'], async (a, { member, guild }) => {
    if (!/^.{3,16}#[^#\s]{2,5}$/u.test(a.riot_id)) return no('اكتبه Name#TAG', 'Use Name#TAG.');
    st.put('riot', guild.id, member.id, { id: a.riot_id }, member.id);
    return ok('اتربط.', 'Linked.', { private: true });
  }),
  game('unlink', 'فك ربط Riot', {}, [], async (_a, { member, guild }) => { st.del('riot', guild.id, member.id); return ok('اتفك.', 'Unlinked.', { private: true }); }),
  game('lol', 'رانك League', { riot_id: S('Name#TAG') }, [], async (a, { member, guild }, ctx) => riot(ctx, member, guild, a.riot_id, async (api, acc, name) => {
    const t = `**${name}** (LoL)\n${ranks(await api.lol(acc.puuid))}`;
    return ok(t, t);
  })),
  game('tft', 'رانك TFT', { riot_id: S('Name#TAG') }, [], async (a, { member, guild }, ctx) => riot(ctx, member, guild, a.riot_id, async (api, acc, name) => {
    const t = `**${name}** (TFT)\n${ranks(await api.tft(acc.puuid))}`;
    return ok(t, t);
  })),
  game('lastmatch', 'آخر ماتش League', { riot_id: S('Name#TAG') }, [], async (a, { member, guild }, ctx) => riot(ctx, member, guild, a.riot_id, async (api, acc, name) => {
    const p = await api.lastMatch(acc.puuid);
    if (!p) return no('مفيش ماتشات.', 'No matches.');
    const t = `**${name}** — ${p.win ? 'كسب ✅' : 'خسر ❌'}\n${p.championName} · ${p.kills}/${p.deaths}/${p.assists} · CS ${p.totalMinionsKilled + p.neutralMinionsKilled}`;
    return ok(t, t);
  })),
];

export async function onComponent(i, ctx) {
  const [, kind, id, choice] = i.customId.split(':');
  if (kind !== 'trivia' || !i.guild) return;
  const say = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
  const q = open.get(id);
  if (!q || q.guild !== i.guild.id || Date.now() > q.until) return say('السؤال ده خلص.');
  if (q.tried.has(i.user.id)) return say('إجابة واحدة بس.');
  q.tried.add(i.user.id);
  if (Number(choice) !== q.answer) return say('غلط ❌');
  open.delete(id);
  const n = cfgOf(ctx, i.guild.id).triviaPrize;
  pay(i.guild.id, i.user.id, n);
  return i.update({ content: `${i.message.content ?? '❓'}\n✅ <@${i.user.id}> جاوب صح (+${n} 🪙)`, components: [], allowedMentions: QUIET });
}

export async function onMessage(ctx, msg) {
  if (!msg.guild || msg.author.bot) return;
  const s = scrambles.get(msg.channel.id);
  if (!s || Date.now() > s.until || fold(msg.content) !== fold(s.word)) return;
  scrambles.delete(msg.channel.id);
  const n = cfgOf(ctx, msg.guild.id).scramblePrize;
  pay(msg.guild.id, msg.author.id, n);
  await msg.channel.send({ content: `✅ <@${msg.author.id}> جابها: **${s.word}** (+${n} 🪙)`, allowedMentions: QUIET }).catch(() => {});
}

export default {
  name: 'games',
  env: ['RIOT_API_KEY'],
  intents: [G.Guilds, G.GuildMessages, G.MessageContent, G.GuildVoiceStates],
  permissions: [P.SendMessages],
  commands: [command('game', 'ألعاب وعملات وهمية وإحصائيات', 'everyone', actions)],
  actions,
  onComponent,
  events: { messageCreate: onMessage },
  status: (ctx) => (ctx.env?.RIOT_API_KEY ? '' : 'إحصائيات Riot مقفولة (RIOT_API_KEY مش متظبط)'),
  async init(ctx) {
    st = store(ctx, 'games'); env = ctx.env ?? {}; ownFetch = ctx.fetch;
    open.clear(); scrambles.clear(); playLimit = limiter(5, 60_000); riotLimit = limiter(5, 60_000);
  },
  async stop() {},
  async forget(userId) { st.forgetUser(userId); },
};
