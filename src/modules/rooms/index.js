import { GatewayIntentBits as G, ChannelType } from 'discord.js';
import { randomInt } from 'node:crypto';
import { P, S, I, B, U, C, ok, no, DENIED, store, settings, setSetting, limiter, findMember, findChannel, has, isOwner, action, command, every } from '../utility/lib.js';

const DEFAULTS = { hubId: null, afkChannelId: null, afkMinutes: 15, teamRooms: [], maxMove: 99 };
let st, stopTick;
const idle = new Map(); // `guild:user` -> since (self-deafened)
let createLimit = limiter(3, 60_000);

const isVoice = (c) => c && (c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice);
const voiceRoom = (guild, ref) => { const c = findChannel(guild, ref); return isVoice(c) ? c : null; };
const people = (ch) => [...ch.members.values()].filter((m) => !m.user.bot);
const inVoice = (guild) => [...guild.channels.cache.values()].filter(isVoice).flatMap(people);
const noRoom = () => no('مش لاقي الروم دي.', 'I cannot find that voice room.');
const notInVoice = () => no('ادخل روم صوت الأول.', 'Join a voice room first.');
const mayMove = (actor, guild, ch) => has(actor, guild, [P.MoveMembers], ch) && has(actor, guild, [P.ViewChannel, P.Connect], ch);

/** Moves people one by one (discord.js queues 429s); remembers where each came from. */
async function move(guild, moves, reason, max = DEFAULTS.maxMove) {
  const before = {};
  let done = 0;
  for (const [m, to] of moves.slice(0, max)) {
    const from = m.voice.channelId;
    if (!from || from === to.id) continue;
    try { await m.voice.setChannel(to, reason); before[m.id] = from; done++; } catch { /* left or locked */ }
  }
  if (done) st.put('moves', guild.id, 'last', before);
  return done;
}
const moved = (n) => (n ? ok(`نقلت ${n}.`, `Moved ${n}.`) : no('مفيش حد اتنقل.', 'Nobody to move.'));

function parseList(guild, text) {
  const out = [];
  for (const part of String(text).match(/<@!?\d+>|[^,،<]+/g) || []) {
    if (!part.trim()) continue;
    const m = findMember(guild, part.trim());
    if (!m) return { bad: part.trim().slice(0, 40) };
    if (!out.includes(m)) out.push(m);
  }
  return { list: out };
}
const unknown = (bad) => no(`مش عارف مين "${bad}".`, `Who is "${bad}"?`);
export function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
export function splitTeams(ids, n) {
  const teams = Array.from({ length: n }, () => []);
  shuffle([...ids]).forEach((id, i) => teams[i % n].push(id));
  return teams;
}
const teamsText = (teams) => teams.map((t, i) => `فريق ${i + 1}: ${t.map((id) => `<@${id}>`).join(' ')}`).join('\n');

/** Create (or reuse configured) team rooms and move every team there. */
async function sendTeams(ctx, guild, member, d) {
  const cfg = settings(st, ctx, guild.id, DEFAULTS);
  const parent = guild.channels.cache.get(d.from)?.parentId ?? undefined;
  const rooms = [];
  for (let i = 0; i < d.teams.length; i++) {
    let room = guild.channels.cache.get(cfg.teamRooms?.[i]);
    if (!room) {
      room = await guild.channels.create({ name: `فريق ${i + 1}`, type: ChannelType.GuildVoice, parent });
      st.put('temp', guild.id, room.id, { owner: member.id, team: true }, member.id);
    }
    rooms.push(room);
  }
  const moves = d.teams.flatMap((t, i) => t.map((id) => [guild.members.cache.get(id), rooms[i]]).filter(([m]) => m));
  return move(guild, moves, 'teams');
}

/* ----- temporary rooms ----- */
function myRoom(member, guild) {
  const ch = member.voice.channel;
  const temp = ch && st.get('temp', guild.id, ch.id);
  if (!temp) return { err: no('لازم تكون في روم مؤقتة.', 'You must be in a temporary room.') };
  if (temp.owner !== member.id && !isOwner(member, guild) && !member.permissions.has(P.ManageChannels)) return { err: DENIED() };
  return { ch, temp };
}
const roomOp = (name, desc, props, required, fn) => action(`vc.${name}`, desc, props, required, async (a, { member, guild }) => {
  const { ch, temp, err } = myRoom(member, guild);
  return err || fn(a, ch, temp, member, guild);
});
let renameLimit = limiter(2, 600_000); // Discord allows 2 renames per 10 minutes

const actions = [
  action('rooms.move', 'انقل واحد لروم', { user: U('مين'), channel: C('فين') }, ['user', 'channel'], async (a, { member, guild }) => {
    const m = findMember(guild, a.user); const to = voiceRoom(guild, a.channel);
    if (!m) return no('مش لاقي الشخص ده.', 'I cannot find that person.');
    if (!to) return noRoom();
    if (!mayMove(member, guild, to)) return DENIED();
    if (!m.voice.channelId) return no('هو مش في روم صوت.', 'They are not in voice.');
    return moved(await move(guild, [[m, to]], `by ${member.id}`));
  }, { perms: [P.MoveMembers] }),

  action('rooms.group', 'انقل مجموعة لروم', { users: S('أسماء أو منشن مفصولين بفاصلة'), channel: C('فين') }, ['users', 'channel'], async (a, { member, guild }) => {
    const to = voiceRoom(guild, a.channel);
    if (!to) return noRoom();
    if (!mayMove(member, guild, to)) return DENIED();
    const { list, bad } = parseList(guild, a.users);
    if (bad) return unknown(bad);
    return moved(await move(guild, list.map((m) => [m, to]), `by ${member.id}`));
  }, { perms: [P.MoveMembers] }),

  action('rooms.all', 'انقل الكل', { channel: C('على فين'), from: C('من روم معينة (اختياري)') }, ['channel'], async (a, { member, guild }) => {
    const to = voiceRoom(guild, a.channel); const from = a.from ? voiceRoom(guild, a.from) : null;
    if (!to || (a.from && !from)) return noRoom();
    if (!mayMove(member, guild, to)) return DENIED();
    const who = from ? people(from) : inVoice(guild);
    return moved(await move(guild, who.map((m) => [m, to]), `all by ${member.id}`));
  }, { perms: [P.MoveMembers], danger: 'confirm' }),

  action('rooms.bring', 'هات الناس عندي', { users: S('مين (سيبها فاضية للكل)') }, [], async (a, { member, guild }) => {
    const to = member.voice.channel;
    if (!to) return notInVoice();
    let who = inVoice(guild);
    if (a.users) {
      const { list, bad } = parseList(guild, a.users);
      if (bad) return unknown(bad);
      who = list;
    }
    return moved(await move(guild, who.map((m) => [m, to]), `bring by ${member.id}`));
  }, { perms: [P.MoveMembers], danger: 'confirm' }),

  action('rooms.swap', 'بدّل روومين', { a: C('الأولى'), b: C('التانية') }, ['a', 'b'], async (args, { member, guild }) => {
    const x = voiceRoom(guild, args.a); const y = voiceRoom(guild, args.b);
    if (!x || !y || x === y) return noRoom();
    if (!mayMove(member, guild, x) || !mayMove(member, guild, y)) return DENIED();
    const moves = [...people(x).map((m) => [m, y]), ...people(y).map((m) => [m, x])];
    return moved(await move(guild, moves, `swap by ${member.id}`));
  }, { perms: [P.MoveMembers], danger: 'confirm' }),

  action('rooms.split', 'قسّم الروم لفرق عشوائية', { teams: I('عدد الفرق', 2, 8) }, ['teams'], async (a, { member, guild }) => {
    const ch = member.voice.channel;
    if (!ch) return notInVoice();
    const pool = people(ch).map((m) => m.id);
    if (pool.length < a.teams) return no('العدد قليل على الفرق دي.', 'Not enough people.');
    const teams = splitTeams(pool, a.teams);
    st.put('teams', guild.id, 'current', { teams, pool: [], turn: 0, from: ch.id });
    const t = teamsText(teams);
    return ok(t, t);
  }),

  action('rooms.draft', 'كل كابتن يختار فريقه', { captains: S('الكباتن، مفصولين بفاصلة') }, ['captains'], async (a, { member, guild }) => {
    const ch = member.voice.channel;
    if (!ch) return notInVoice();
    const { list, bad } = parseList(guild, a.captains);
    if (bad || list.length < 2 || list.some((m) => m.voice.channelId !== ch.id)) return no('محتاج كابتنين على الأقل من نفس الروم.', 'Need 2+ captains from your room.');
    const caps = list.map((m) => m.id);
    st.put('teams', guild.id, 'current', { teams: caps.map((id) => [id]), pool: people(ch).map((m) => m.id).filter((id) => !caps.includes(id)), turn: 0, from: ch.id });
    return ok(`الدور على <@${caps[0]}> يختار.`, `<@${caps[0]}> picks first.`);
  }),

  action('rooms.pick', 'اختار لاعب (للكابتن اللي عليه الدور)', { user: U('اللاعب') }, ['user'], async (a, { member, guild }) => {
    const d = st.get('teams', guild.id, 'current');
    if (!d?.pool.length) return no('مفيش اختيار شغال.', 'No draft running.');
    const n = d.teams.length;
    const captainAt = (turn) => d.teams[Math.floor(turn / n) % 2 ? n - 1 - (turn % n) : turn % n]; // snake order
    const team = captainAt(d.turn);
    if (team[0] !== member.id) return no('مش دورك.', 'Not your turn.');
    const m = findMember(guild, a.user);
    if (!m || !d.pool.includes(m.id)) return no('اللاعب ده مش متاح.', 'That player is not available.');
    team.push(m.id); d.pool = d.pool.filter((id) => id !== m.id); d.turn++;
    st.put('teams', guild.id, 'current', d);
    if (!d.pool.length) { const t = teamsText(d.teams); return ok(`خلصنا!\n${t}`, t); }
    const next = captainAt(d.turn)[0];
    return ok(`تمام. الدور على <@${next}>.`, `<@${next}> picks next.`);
  }),

  action('rooms.teams', 'ودّي كل فريق رومه', {}, [], async (_a, { member, guild }, ctx) => {
    const d = st.get('teams', guild.id, 'current');
    if (!d) return no('مفيش فرق لسه.', 'No teams yet.');
    return moved(await sendTeams(ctx, guild, member, d));
  }, { perms: [P.MoveMembers], danger: 'confirm' }),

  action('rooms.back', 'رجّع الكل مكانه', {}, [], async (_a, { member, guild }) => {
    const last = st.get('moves', guild.id, 'last');
    if (!last) return no('مفيش نقل أرجّعه.', 'Nothing to undo.');
    const moves = Object.entries(last).map(([id, from]) => [guild.members.cache.get(id), guild.channels.cache.get(from)]).filter(([m, c]) => m && c);
    const n = await move(guild, moves, `back by ${member.id}`);
    st.del('moves', guild.id, 'last');
    return moved(n);
  }, { perms: [P.MoveMembers], danger: 'confirm' }),

  action('rooms.matchnight', 'ليلة الماتش: لمّ الناس وقسّمهم ووديهم رومات الفرق', {
    teams: I('عدد الفرق (الافتراضي 2)', 2, 4), gather: B('أجيب كل اللي في الفويس الأول؟'),
  }, [], async (a, { member, guild }, ctx) => {
    const home = member.voice.channel;
    if (!home) return notInVoice();
    if (!mayMove(member, guild, home)) return DENIED();
    const n = a.teams ?? 2;
    const players = [...new Set([...people(home), ...(a.gather ? inVoice(guild) : [])])];
    if (players.length < n) return no('العدد قليل على الفرق دي.', 'Not enough people.');
    const origin = Object.fromEntries(players.map((m) => [m.id, m.voice.channelId]));
    const d = { teams: splitTeams(players.map((m) => m.id), n), pool: [], turn: 0, from: home.id };
    st.put('teams', guild.id, 'current', d);
    st.put('match', guild.id, 'current', { origin, teams: d.teams, home: home.id, started: Date.now() });
    await sendTeams(ctx, guild, member, d);
    const t = `يلا بينا! 🎮\n${teamsText(d.teams)}`;
    return ok(t, t);
  }, { perms: [P.MoveMembers], danger: 'confirm' }),

  action('rooms.endmatch', 'خلّص الماتش: رجّع الكل وافتح تصويت MVP', {}, [], async (_a, { member, guild, channel }, ctx) => {
    const match = st.get('match', guild.id, 'current');
    if (!match) return no('مفيش ماتش شغال.', 'No match running.');
    const moves = Object.entries(match.origin).map(([id, from]) => [guild.members.cache.get(id), guild.channels.cache.get(from)]).filter(([m, c]) => m && c);
    const n = await move(guild, moves, `end match by ${member.id}`);
    st.del('match', guild.id, 'current');
    ctx.bus?.emit('match.ended', { guildId: guild.id, channelId: channel?.id, players: match.teams.flat() });
    return ok(`خلص الماتش، رجّعت ${n}. GG 👏`, `Match over, returned ${n}. GG`);
  }, { perms: [P.MoveMembers], danger: 'confirm' }),

  action('rooms.hub', 'حدد روم "ادخل هنا تعمل روم"', { channel: C('الروم') }, ['channel'], async (a, { guild }) => {
    const ch = voiceRoom(guild, a.channel);
    if (!ch) return noRoom();
    setSetting(st, guild.id, { hubId: ch.id });
    return ok('تمام، أي حد يدخلها هعمله روم.', 'Join-to-create set.');
  }, { level: 'mod', perms: [P.ManageChannels] }),

  action('rooms.afk', 'انقل النايمين (سماعة مقفولة) لروم AFK', { channel: C('روم AFK'), minutes: I('بعد كام دقيقة', 1, 240) }, ['channel'], async (a, { guild }) => {
    const ch = voiceRoom(guild, a.channel);
    if (!ch) return noRoom();
    setSetting(st, guild.id, { afkChannelId: ch.id, afkMinutes: a.minutes ?? 15 });
    return ok('تمام.', 'AFK handling set.');
  }, { level: 'mod', perms: [P.MoveMembers] }),

  roomOp('rename', 'غيّر اسم رومك', { name: S('الاسم') }, ['name'], async (a, ch) => {
    if (!renameLimit(ch.id)) return no('استنى شوية قبل ما تغير الاسم تاني.', 'Renamed too often; wait a bit.');
    await ch.setName(String(a.name).slice(0, 90));
    return ok('اتغير.', 'Renamed.');
  }),
  roomOp('lock', 'اقفل أو افتح رومك', { locked: B('مقفولة؟') }, ['locked'], async (a, ch, temp, member, guild) => {
    if (a.locked) for (const m of people(ch)) await ch.permissionOverwrites.edit(m.id, { Connect: true });
    await ch.permissionOverwrites.edit(guild.id, { Connect: a.locked ? false : null });
    return a.locked ? ok('الروم اتقفلت.', 'Locked.') : ok('الروم اتفتحت.', 'Unlocked.');
  }),
  roomOp('invite', 'اسمح لحد يدخل رومك المقفولة', { user: U('مين') }, ['user'], async (a, ch, temp, member, guild) => {
    const m = findMember(guild, a.user);
    if (!m) return no('مش لاقيه.', 'Not found.');
    await ch.permissionOverwrites.edit(m.id, { Connect: true, ViewChannel: true });
    return ok('يقدر يدخل دلوقتي.', 'They can join now.');
  }),
  roomOp('limit', 'حدد عدد الناس في رومك', { count: I('0 = من غير حد', 0, 99) }, ['count'], async (a, ch) => {
    await ch.setUserLimit(a.count);
    return ok('تمام.', 'Limit set.');
  }),
  roomOp('owner', 'ادي ملكية الروم لحد', { user: U('مين') }, ['user'], async (a, ch, temp, member, guild) => {
    const m = findMember(guild, a.user);
    if (!m || m.voice.channelId !== ch.id || m.user.bot) return no('لازم يكون معاك في الروم.', 'They must be in your room.');
    st.put('temp', guild.id, ch.id, { ...temp, owner: m.id }, m.id);
    return ok(`الروم بقت بتاعة <@${m.id}>.`, 'Ownership moved.');
  }),
];

async function onVoice(ctx, before, after) {
  const guild = after.guild; const member = after.member;
  if (!member || member.user.bot) return;
  const cfg = settings(st, ctx, guild.id, DEFAULTS);
  const key = `${guild.id}:${member.id}`;
  if (after.channelId && after.selfDeaf && after.channelId !== cfg.afkChannelId) { if (!idle.has(key)) idle.set(key, Date.now()); }
  else idle.delete(key);

  if (after.channelId && after.channelId === cfg.hubId && before.channelId !== after.channelId && createLimit(key)) {
    const room = await guild.channels.create({
      name: `روم ${member.displayName}`.slice(0, 90), type: ChannelType.GuildVoice, parent: after.channel?.parentId ?? undefined,
    });
    st.put('temp', guild.id, room.id, { owner: member.id }, member.id);
    await member.voice.setChannel(room).catch(async () => { await room.delete().catch(() => {}); st.del('temp', guild.id, room.id); });
  }
  if (before.channelId && before.channelId !== after.channelId) await cleanup(guild, before.channelId);
}
/** Delete an empty temporary room; only rooms this module created are ever deleted. */
async function cleanup(guild, channelId) {
  if (!st.get('temp', guild.id, channelId)) return;
  const ch = guild.channels.cache.get(channelId);
  if (ch && ch.members.size) return;
  if (ch) await ch.delete('empty temporary room').catch(() => {});
  st.del('temp', guild.id, channelId);
}

export async function tick(ctx, now = Date.now()) {
  for (const [key, since] of idle) {
    const [gid, uid] = key.split(':');
    const guild = ctx.client.guilds.cache.get(gid);
    const cfg = guild && settings(st, ctx, gid, DEFAULTS);
    if (!cfg?.afkChannelId || now - since < cfg.afkMinutes * 60_000) continue;
    const m = guild.members.cache.get(uid); const to = guild.channels.cache.get(cfg.afkChannelId);
    if (m?.voice.channelId && to) await m.voice.setChannel(to, 'AFK').catch(() => {});
    idle.delete(key);
  }
}

export default {
  name: 'rooms',
  intents: [G.Guilds, G.GuildVoiceStates, G.GuildMembers],
  permissions: [P.MoveMembers, P.ManageChannels, P.ManageRoles, P.ViewChannel, P.Connect],
  commands: [command('rooms', 'نقل الناس والفرق', 'everyone', actions.filter((a) => a.name.startsWith('rooms.'))),
    command('vc', 'رومك المؤقتة', 'everyone', actions.filter((a) => a.name.startsWith('vc.')))],
  actions,
  events: { voiceStateUpdate: onVoice },
  async init(ctx) {
    st = store(ctx, 'rooms'); idle.clear(); createLimit = limiter(3, 60_000); renameLimit = limiter(2, 600_000);
    stopTick = every(30_000, (now) => tick(ctx, now), ctx.log);
    // after a restart, remove temporary rooms that emptied while we were down
    const sweep = async () => {
      for (const r of st.list('temp')) {
        const g = ctx.client.guilds?.cache.get(r.guild);
        if (g) await cleanup(g, r.id);
      }
    };
    if (ctx.client.isReady?.()) await sweep(); else ctx.client.once?.('clientReady', () => sweep().catch(() => {}));
  },
  async stop() { stopTick?.(); },
  async forget(userId) {
    st.forgetUser(userId);
    for (const kind of ['teams', 'moves', 'match']) {
      for (const r of st.list(kind)) if (JSON.stringify(r.data).includes(userId)) st.del(kind, r.guild, r.id);
    }
    for (const k of idle.keys()) if (k.endsWith(`:${userId}`)) idle.delete(k);
  },
};
