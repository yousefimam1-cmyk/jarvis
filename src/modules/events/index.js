import { GatewayIntentBits as G, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { P, S, I, C, ok, no, DENIED, QUIET, store, has, findChannel, action, command, every, post, limiter } from '../utility/lib.js';

export const ZONES = { riyadh: 'Asia/Riyadh', cairo: 'Africa/Cairo' };
let st, stopTick;
let createLimit = limiter(5, 600_000);

const wall = (ts, zone) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(ts).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};
/** Wall-clock date and time in a zone (with daylight saving) to a UTC timestamp. Null if malformed. */
export function toUtc(date, time, zone) {
  const d = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date); const t = /^(\d{1,2}):(\d\d)$/.exec(time);
  if (!d || !t || +t[1] > 23 || +t[2] > 59) return null;
  const want = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
  if (new Date(want).getUTCDate() !== +d[3] || new Date(want).getUTCMonth() !== +d[2] - 1) return null;
  const offset = (ts) => { const w = wall(ts, zone); return Date.parse(`${w.date}T${w.time}Z`) - Math.floor(ts / 60000) * 60000; };
  return want - offset(want - offset(want));
}
export const bothTimes = (ts) => `الرياض ${wall(ts, ZONES.riyadh).time} · القاهرة ${wall(ts, ZONES.cairo).time}`;

const text = (id, e) => {
  const by = (v) => Object.entries(e.rsvp).filter(([, x]) => x === v).map(([u]) => `<@${u}>`);
  return `📅 **${e.title}** (#${id})${e.weekly ? ' 🔁 أسبوعي' : ''}\n<t:${Math.floor(e.at / 1000)}:F> (<t:${Math.floor(e.at / 1000)}:R>)\n${bothTimes(e.at)}\n` +
    `✅ ${by('yes').length}: ${by('yes').join(' ')}\n❔ ${by('maybe').length}: ${by('maybe').join(' ')}\n❌ ${by('no').length}`;
};
const buttons = (id) => [new ActionRowBuilder().addComponents(...[['yes', 'جاي', ButtonStyle.Success], ['maybe', 'يمكن', ButtonStyle.Secondary], ['no', 'مش جاي', ButtonStyle.Danger]]
  .map(([v, label, style]) => new ButtonBuilder().setCustomId(`events:rsvp:${id}:${v}`).setLabel(label).setStyle(style)))];

async function announce(ctx, guild, id, e, host) {
  const msg = await post(ctx, e.channelId, { content: text(id, e), components: buttons(id) });
  st.put('event', guild, id, { ...e, messageId: msg?.id ?? null }, host);
}

const actions = [
  action('event.create', 'ميعاد لعب جديد', {
    title: S('اسم الميعاد'), date: S('2026-12-31'), time: S('21:00'), zone: S('توقيت', { enum: ['riyadh', 'cairo'] }),
    repeat: S('تكرار', { enum: ['none', 'weekly'] }), channel: C('قناة الإعلان'),
  }, ['title', 'date', 'time'], async (a, { member, guild, channel }, ctx) => {
    const zone = a.zone ?? 'riyadh';
    const at = toUtc(a.date, a.time, ZONES[zone]);
    if (!at || at < Date.now()) return no('الميعاد لازم يبقى في المستقبل: 2026-12-31 و 21:00', 'Give a future date (YYYY-MM-DD) and time (HH:mm).');
    const ch = a.channel ? findChannel(guild, a.channel) : channel;
    if (!ch?.send || !has(member, guild, [P.SendMessages], ch)) return DENIED();
    if (!createLimit(member.id)) return no('كفاية مواعيد دلوقتي.', 'Too many events; wait.');
    const id = st.nextId('event', guild.id);
    await announce(ctx, guild.id, id, { title: a.title.slice(0, 120), at, zone, weekly: a.repeat === 'weekly', channelId: ch.id, rsvp: { [member.id]: 'yes' }, sent: [], host: member.id }, member.id);
    return ok(`الميعاد #${id} اتعمل.`, `Event #${id} created.`, { private: true });
  }),
  action('event.list', 'المواعيد الجاية', {}, [], async (_a, { guild }) => {
    const t = st.list('event', guild.id).sort((x, y) => x.data.at - y.data.at).map((r) => `#${r.id} ${r.data.title} — <t:${Math.floor(r.data.at / 1000)}:F>`).join('\n') || 'مفيش مواعيد.';
    return ok(t, t);
  }),
  action('event.rsvp', 'جاي ولا لأ', { number: I('رقم الميعاد', 1), answer: S('ردك', { enum: ['yes', 'maybe', 'no'] }) }, ['number', 'answer'], async (a, { member, guild }) => {
    const r = st.row('event', guild.id, a.number);
    if (!r) return no('مش موجود.', 'No such event.');
    r.data.rsvp[member.id] = a.answer;
    st.put('event', guild.id, r.id, r.data, r.user, r.ts);
    return ok('اتسجل.', 'Noted.', { private: true });
  }),
  action('event.cancel', 'الغي ميعاد', { number: I('رقمه', 1) }, ['number'], async (a, { member, guild }, ctx) => {
    const r = st.row('event', guild.id, a.number);
    if (!r) return no('مش موجود.', 'No such event.');
    if (r.data.host !== member.id && !has(member, guild, [P.ManageGuild])) return DENIED();
    st.del('event', guild.id, r.id);
    await post(ctx, r.data.channelId, { content: `❌ اتلغى: **${r.data.title}**` });
    return ok('اتلغى.', 'Cancelled.');
  }),
];

export async function tick(ctx, now = Date.now()) {
  for (const r of st.list('event')) {
    const e = r.data; const left = e.at - now;
    const coming = Object.entries(e.rsvp).filter(([, v]) => v !== 'no').map(([u]) => u);
    // one reminder per tick: after downtime only the most urgent one goes out
    const due = left <= 0 ? 'start' : left <= 10 * 60_000 ? 'm10' : left <= 60 * 60_000 ? 'm60' : null;
    if (!due || e.sent.includes(due)) continue;
    const head = { m60: `⏰ فاضل ساعة على **${e.title}**`, m10: `⏰ فاضل ١٠ دقايق على **${e.title}**`, start: `🎮 يلا! **${e.title}** بدأ` }[due];
    if (left > -30 * 60_000) await post(ctx, e.channelId, { content: `${head}\n${coming.map((u) => `<@${u}>`).join(' ')}`, allowedMentions: { users: coming.slice(0, 100) } });
    if (due !== 'start') { e.sent.push(due); st.put('event', r.guild, r.id, e, r.user, r.ts); continue; }
    if (!e.weekly) { st.del('event', r.guild, r.id); continue; }
    let next = e.at;
    do { const w = wall(next + 7 * 86_400_000, ZONES[e.zone]); next = toUtc(w.date, wall(e.at, ZONES[e.zone]).time, ZONES[e.zone]); } while (next <= now);
    await announce(ctx, r.guild, r.id, { ...e, at: next, sent: [], rsvp: {} }, r.user);
  }
}

export async function onComponent(i, ctx) {
  if (!i.isButton?.() || !i.guild || !i.customId.startsWith('events:rsvp:')) return;
  const [, , id, v] = i.customId.split(':');
  const r = st.row('event', i.guild.id, id);
  if (!r || !['yes', 'maybe', 'no'].includes(v)) return i.reply({ content: 'الميعاد ده خلص.', flags: MessageFlags.Ephemeral });
  r.data.rsvp[i.user.id] = v;
  st.put('event', i.guild.id, id, r.data, r.user, r.ts);
  return i.update({ content: text(id, r.data), allowedMentions: QUIET });
}

export default {
  name: 'events',
  intents: [G.Guilds],
  permissions: [P.SendMessages],
  commands: [command('event', 'مواعيد اللعب', 'everyone', actions)],
  actions,
  events: {},
  onComponent,
  async init(ctx) { st = store(ctx, 'events'); createLimit = limiter(5, 600_000); stopTick = every(30_000, (now) => tick(ctx, now), ctx.log); },
  async stop() { stopTick?.(); },
  async forget(userId) {
    st.forgetUser(userId);
    for (const r of st.list('event')) {
      delete r.data.rsvp[userId];
      if (r.data.host === userId) r.data.host = null;
      st.put('event', r.guild, r.id, r.data, r.user, r.ts);
    }
  },
};
