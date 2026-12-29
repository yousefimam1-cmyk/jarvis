// Ears and mouth of Jarvis: /listen (voice commands with the wake word), /say, /readaloud, and reading answers aloud.
import { createCloudVoice } from './cloudvoice.js';
import { createLocalVoice } from './localvoice.js';
import { SlashCommandBuilder, PermissionFlagsBits as P, GatewayIntentBits as G } from 'discord.js';
import { Readable } from 'node:stream';
import path from 'node:path';
import fs from 'node:fs';
import { createWorker, pythonOf } from './worker.js';
import { installed as wakeInstalled, toKeyword, useWakeLite, writeReply } from './wake/lite.js';
import { createStt } from './stt.js';
import { createListener } from './listener.js';
import { createVoiceMaker } from './say.js';
import { stripWake, similar } from '../assistant/text.js';

const S = new WeakMap();
const LINES = JSON.parse(fs.readFileSync(new URL('./lines/slade.json', import.meta.url), 'utf8')).lines;
const strings = {
  ar: { join_first: 'ادخل روم صوت الأول.', listening: 'أنا سامع اللي وافق بس. قول "Jarvis" وبعدين الأمر، وبعدها لمدة دقيقة الأوامر السريعة (سكيب، علي، كمان واحدة) تشتغل من غير اسمي. صوتي معمول بالكمبيوتر.', listen_off: 'بطلت أسمع.', no_worker: 'السمع مش متسطب على السيرفر: {why}', no_sign: 'مقدرش أكتب [LISTEN] في اسمي، فمش هسمع. محتاج صلاحية Change Nickname.', busy: 'أنا في روم تانية دلوقتي.', said: 'اتقالت.', no_tts: 'صوتي مش متاح دلوقتي.', slow: 'واحدة واحدة، استنى شوية.', owner_voice: 'الصوت ده لصاحبه بس.', not_with_me: 'لازم تكون معايا في نفس الروم.', ra_channel: 'هقرا رسايل {c} للي يطلب بنفسه (/readaloud me).', ra_off: 'بطلت أقرا الشات.', ra_me_on: 'هقرا رسايلك وانت معايا في الروم.', ra_me_off: 'مش هقرا رسايلك.', says: '{who} بيقول: {text}', unclear: 'مسمعتش كويس، قولها تاني؟', deaf: 'سمعتك بتناديني، بس خدمة السمع مش بترد. جرب كمان شوية.', empty: 'مفيش حاجة تتقري.', cloud: 'تنبيه: صوت الأوامر، وكلامك في الدقيقة اللي بعد ما تقول اسمي، بيروح لـGroq يحوله لكلام.' },
  en: { join_first: 'Join a voice room first.', listening: 'I am listening, only to those who said yes. Say "Jarvis" and then the command; for a minute after that, quick orders (skip, louder, another one) work without my name. My voice is computer-made.', listen_off: 'I stopped listening.', no_worker: 'Hearing is not installed on the server: {why}', no_sign: 'I cannot put [LISTEN] in my name, so I will not listen. I need Change Nickname.', busy: 'I am in another room.', said: 'Said.', no_tts: 'My voice is not available right now.', slow: 'One at a time, please.', owner_voice: 'That voice is for its owner only.', not_with_me: 'You must be in the same room as me.', ra_channel: 'I will read messages of {c} for people who ask for it (/readaloud me).', ra_off: 'I stopped reading the chat.', ra_me_on: 'I will read your messages while you are in the room with me.', ra_me_off: 'I will not read your messages.', says: '{who} says: {text}', unclear: 'I did not catch that. Once more?', deaf: 'I heard my name, but my hearing service is not answering. Try again in a moment.', empty: 'There is nothing to read.', cloud: 'Note: the sound of commands, and of what you say in the minute after my name, is sent to Groq to become text.' },
};
/** Removes the (often misheard) name from the start of a sentence: "جافيز انقل ..." -> "انقل ..." */
export function dropName(text) {
  const { woke, text: t } = stripWake(text); if (woke) return t;
  const joined = /^(?:يا\s*)?جار\s*في\s*س\s*/.exec(t); if (joined) return t.slice(joined[0].length);     // "جار في سوقف"
  const w = t.split(' '); const i = w.slice(0, 3).findIndex((x) => Math.max(similar(x, 'جارفيس'), similar(x, 'jarvis'), similar(x, 'garfees'), similar(x, 'jarfees'), similar(x, 'charvis'), similar(x, 'جافيس')) >= 0.6);
  return i < 0 ? t : w.slice(i + 1).join(' ');
}
/** Was he called in this text? null, or the text without his name. Travis (Scott) is no Jarvis. */
export function calledIn(raw, close = 0.8) {
  const strict = stripWake(raw); if (strict.woke) return strict.text;
  const other = (x) => /^(?:travis|charles|carves|carvers|ترافيس|ترافس|تشارلز)$/.test(x);
  const s = stripWake(raw, { heard: true }); if (s.woke && !other(strict.text.split(' ')[0])) return s.text;
  const w = strict.text.split(' '); const i = w.findIndex((x) => x.length >= 4 && !other(x) && Math.max(similar(x, 'jarvis'), similar(x, 'جارفيس')) >= close);
  return i < 0 ? null : (i < 3 ? w.slice(i + 1) : w.filter((_, n) => n !== i)).join(' ');
}
const humans = (guild, channelId) => [...guild.members.cache.values()].filter((m) => m.voice?.channelId === channelId && !m.user?.bot);
const langOfText = (s) => (/[\u0600-\u06FF]/.test(s) ? 'ar' : 'en');

/* ---------- speaking ---------- */
function speak(ctx, guildId, text, opts = {}) { // one sentence at a time per server
  const st = S.get(ctx); const q = st.queue.get(guildId) ?? { p: Promise.resolve(), n: 0 };
  if (q.n >= 5) return Promise.resolve(false);
  q.n++; st.queue.set(guildId, q); const born = st.cut.get(guildId) ?? 0;
  const job = q.p.then(async () => {
    if ((st.cut.get(guildId) ?? 0) !== born || !ctx.voice.current(guildId)) return false;
    const guild = ctx.client.guilds.cache.get(guildId);
    const asked = Date.now();
    const r = st.worker.lite ? await liteVoice(st, text) : await st.maker.make(text, { ...opts, resolve: (id) => guild?.members.cache.get(id)?.displayName ?? guild?.channels.cache.get(id)?.name ?? '' });
    if (!r || (st.cut.get(guildId) ?? 0) !== born || !ctx.voice.current(guildId)) { r?.stream?.destroy(); return false; }
    if (opts.t?.end) ctx.log.info(speedLine(opts.t, Date.now() - asked));
    const h = ctx.voice.play(guildId, r.stream ?? Readable.from(chunks(r.pcm), { objectMode: false }), { kind: 'tts', type: 'raw', volume: ctx.config.volume });
    st.now.set(guildId, h);
    await new Promise((done) => { const t = setTimeout(() => { h.stop(); done(); }, r.stream ? 60_000 : r.pcm.length / 192 + 5000); t.unref?.(); h.on('end', () => { clearTimeout(t); done(); }); });
    st.now.delete(guildId); return r.partial ? 'partial' : r.via;
  }).catch((e) => { ctx.log.warn(`voice: ${e.message}`); return false; }).finally(() => { q.n--; });
  q.p = job; return job;
}
/** Small server: a prepared line, else the free Groq voice, else a few ElevenLabs letters, else text only. */
async function liteVoice(st, text) {
  const ready = await st.worker.make(text);
  if (ready && !ready.partial) return ready;
  const free = await st.cloudVoice?.(text); if (free) return free;
  const own = await st.localVoice?.(text); if (own) return own;
  if (!st.maker.elevenOff()) { const e = await st.maker.make(text, { lang: 'en', profile: 'slade' }).catch(() => null); if (e) return e; }
  return ready;
}
/** t: {end: when the person stopped talking, stt, llm: ms}. voice = until the first sound was ready. */
export const speedLine = (t, voice, now = Date.now()) => `speed: speech to text ${t.stt} ms, answer ${t.llm} ms, first sound ${voice} ms, total ${now - t.end} ms after the end of speech`;
function* chunks(b) { for (let i = 0; i < b.length; i += 19200) yield b.subarray(i, i + 19200); }
function hush(ctx, guildId) { const st = S.get(ctx); st.cut.set(guildId, (st.cut.get(guildId) ?? 0) + 1); st.now.get(guildId)?.stop(); }
/** A short two-note sign that Jarvis heard its name. */
const CHIME = (() => { const n = 9600; const b = Buffer.alloc(n * 4); for (let i = 0; i < n; i++) { const t = i / 48000; const f = i < n / 2 ? 660 : 880; const v = Math.round(Math.sin(2 * Math.PI * f * t) * 5000 * Math.sin((Math.PI * (i % (n / 2))) / (n / 2))); b.writeInt16LE(v, i * 4); b.writeInt16LE(v, i * 4 + 2); } return b; })();

/* ---------- listening ---------- */
async function startListening(ctx, channel, textChannel, auto = false) {
  const st = S.get(ctx); const guildId = channel.guild.id;
  const here = () => (st.rooms.get(guildId)?.channelId === channel.id ? null : ['busy']);
  if (st.rooms.has(guildId)) return here();
  if (st.starting.has(guildId)) return await st.starting.get(guildId) ?? here();
  const p = open(ctx, channel, textChannel, auto).finally(() => st.starting.delete(guildId));
  st.starting.set(guildId, p); return p;
}
/** Listening starts by itself when he is in a room with somebody who said yes, unless it was switched off for this call. */
function autoListen(ctx, guildId) {
  const st = S.get(ctx); if (ctx.config.auto_listen === false || st.quiet.has(guildId) || st.rooms.has(guildId) || st.starting.has(guildId)) return;
  const here = ctx.voice.current(guildId), channel = ctx.client.guilds.cache.get(guildId)?.channels.cache.get(here?.channelId);
  if (!channel || here.owners.includes('speech') || here.owners.includes('speech-say') || !humans(channel.guild, channel.id).some((m) => ctx.consent.has(m.id, 'listen'))) return;
  void startListening(ctx, channel, null, true).then((bad) => ctx.log.info(bad ? `could not start listening by myself: ${bad[0]}` : 'listening, started by myself')).catch((e) => ctx.log.warn(`auto listen: ${e.message}`));
}
/** Every sentence of this person is checked for the name. Off, unless they chose it; the owner has it on from the start. */
const always = (ctx, guild, u) => { const v = S.get(ctx).kv.get(`always:${u}`); return v ?? ctx.can(guild.members.cache.get(u), 'owner'); };
async function open(ctx, channel, textChannel, auto) {
  const st = S.get(ctx); const guildId = channel.guild.id;
  let f; try { f = await st.worker.start(); } catch (e) { return ['no_worker', { why: e.message }]; }
  if (!f.wake) return ['no_worker', { why: 'wake word model' }];
  if (!f.stt && st.stt.cloud()) return ['no_worker', { why: `speech to text (${st.stt.cloud()})` }];
  try { await ctx.voice.join(channel, 'speech'); } catch (e) { return e.code === 'BUSY' ? ['busy'] : ['no_worker', { why: e.message }]; }
  try { await ctx.voice.sign(guildId, 'LISTEN', true); } catch { ctx.voice.leave(guildId, 'speech'); return ['no_sign']; }
  if (!ctx.voice.current(guildId)) { await ctx.voice.sign(guildId, 'LISTEN', false).catch(() => {}); return ['no_worker', { why: 'removed from the room' }]; }   // kicked meanwhile
  const key = (u) => `${guildId}:${u}`; const c = ctx.config;
  const talk = { from: 0, last: 0 };
  const every = new Map(); // read for every packet, so not from the database
  const keep = (u) => { if (!every.has(u)) every.set(u, Boolean(st.stt.check) && !st.stt.cloud() && Boolean(always(ctx, channel.guild, u))); return every.get(u); };
  const called = () => { ctx.voice.duck?.(guildId, 9000); hush(ctx, guildId); if (c.chime && ctx.voice.current(guildId)) ctx.voice.play(guildId, Readable.from([CHIME], { objectMode: false }), { kind: 'sfx', type: 'raw' }); };
  const L = createListener({
    keep, onMissed: (u, pcm) => void missed(ctx, guildId, u, pcm, called), onAlone: (u, pcm) => void alone(ctx, guildId, u, pcm),
    gapMs: c.gap_ms, graceMs: c.grace_ms, maxMs: c.max_seconds * 1000, armedMs: c.armed_seconds * 1000, windowMs: c.window_ms,
    feed: (u, pcm) => { revive(ctx, st); st.worker.feed(key(u), pcm); }, reset: (u) => st.worker.reset(key(u)),
    onWake: () => { ctx.log.info('wake word heard'); called(); },
    // talking turns the music down, for 6 seconds at most: music that leaks into a microphone must not hold it down
    onTalk: () => { const n = Date.now(); if (n - talk.last > 2500) talk.from = n; talk.last = n; if (ctx.config.duck_on_talk && n - talk.from < 6000) ctx.voice.duck?.(guildId, 1200); },
    onCommand: (u, pcm, o) => void command(ctx, guildId, u, pcm, o, called),
  });
  const beat = setInterval(() => { const h = L.heard(); if (h.seconds) ctx.log.info(`last minute: ${h.seconds} s of sound, loudest ${h.peak}, music ${ctx.voice.current(guildId)?.playing ? 'on' : 'off'}`); }, 60_000); beat.unref?.();
  const seen = new Set();
  const off = ctx.voice.onUserOpus(guildId, (u, packet) => { const ok = ctx.consent.has(u, 'listen'); if (!seen.has(`${u}${ok}`)) { seen.add(`${u}${ok}`); ctx.log.info(`sound arrives from ${u}, may listen: ${ok}`); } if (ok) L.packet(u, packet); }, { kind: 'listen' });
  st.rooms.set(guildId, { L, every, off: () => { clearInterval(beat); off(); }, channelId: channel.id });
  const ask = auto ? [] : humans(channel.guild, channel.id).filter((m) => ctx.consent.state(m.id, 'listen') === null).map((m) => m.id);
  if (ask.length) await askConsent(ctx, textChannel ?? channel, ask).catch((e) => ctx.log.warn(`could not ask for consent: ${e.message}`));
  return null;
}
/** The small wake word engine does not come back by itself after a crash: without this Jarvis is deaf for the rest of the call. */
function revive(ctx, st) {
  if (!st.worker.lite || st.worker.running || Date.now() - (st.revived ?? 0) < 5000) return;
  st.revived = Date.now(); ctx.log.warn('the wake word engine is not running, starting it again');
  st.worker.start().catch((e) => ctx.log.warn(`wake word: ${e.message}`));
}
const askConsent = (ctx, channel, ids) => ctx.consent.ask(channel, ids, 'listen', S.get(ctx).stt.cloud() ? {} : { intro: `${ctx.both('cloud')}\n🎙️ Jarvis بيسمع الأوامر الصوتية للي يوافق بس. · Jarvis hears only people who say yes.` });
async function stopListening(ctx, guildId, leave = true) {
  const st = S.get(ctx); const r = st.rooms.get(guildId); if (!r) return false;
  st.rooms.delete(guildId); r.off(); r.L.stop(); hush(ctx, guildId);
  await ctx.voice.sign(guildId, 'LISTEN', false).catch(() => {});
  if (leave) ctx.voice.leave(guildId, 'speech');
  return true;
}
/** Speech to text failed: say so (at most every 15 s) instead of leaving the person without an answer. */
async function deaf(ctx, guildId, room) {
  const st = S.get(ctx); if (st.rooms.get(guildId) !== room || Date.now() - (room.deaf ?? 0) < 15_000) return;
  room.deaf = Date.now(); const text = ctx.t('deaf', {}, 'en');
  if (!await speak(ctx, guildId, text, { lang: 'en', profile: ctx.config.profile })) await writeReply(ctx, { guildId, channelId: room.channelId, text });
}
/** The wake word model heard no name in this sentence: look for it in the text. */
async function missed(ctx, guildId, userId, pcm, called) {
  const st = S.get(ctx); const t0 = Date.now(); const raw = await st.stt.check(pcm); if (!raw) return;
  const room = st.rooms.get(guildId); if (!room || !ctx.consent.has(userId, 'listen')) return;
  let text = calledIn(raw); const open = text === null;                   // only something like his name: he answers, but does nothing that could hurt
  if (open) text = calledIn(raw, 0.6); if (text === null) return;         // not for Jarvis: gone, not logged
  if (!open) room.L.open(userId, t0);
  if (!st.limit(userId)) return;
  ctx.log.info(`name found in the text, the wake word model missed it (${Date.now() - t0} ms)`); called();
  if (!text) { room.L.arm(userId); return; }
  ctx.log.info(`heard a command from ${userId} (${text.length} letters)`);
  heard(ctx, { guildId, userId, channelId: room.channelId, text, woke: !open, t: { end: t0 - (ctx.config.gap_ms ?? 0) - (ctx.config.grace_ms ?? 0), stt: Date.now() - t0 }, ...(open && { open }) });
}
/** A short sound woke him: the minute opens only when the text says his name too. (The next sentence is heard either way.) */
async function alone(ctx, guildId, userId, pcm) {
  const st = S.get(ctx), room = st.rooms.get(guildId), t0 = Date.now(); if (!room || !(ctx.config.window_ms > 0)) return;
  const raw = await (st.stt.cloud() ? st.stt.run(pcm).catch(() => null) : st.stt.check(pcm));         // check(): its own limits at Groq, not those of commands
  if (raw && calledIn(raw, 0.6) !== null && st.rooms.get(guildId) === room && ctx.consent.has(userId, 'listen')) room.L.open(userId, t0);
}
function heard(ctx, e) { ctx.bus.emit('speech:heard', e); if (!e.taken) ctx.bus.emit('speech:command', e); } // a running voice game may take it (e.taken)
/** The wake word model wakes too easily on purpose. A longer sentence without anything like his name is talk among friends: outside the minute after the name it is ignored. */
/** Done and heard at once: a spoken "skipped" on top only disturbs. */
const HEARD_ANYWAY = new Set(['music.skip', 'music.pause', 'music.resume', 'music.stop', 'music.volume']);
export const doubtful = (raw) => String(raw ?? '').trim().split(/\s+/).length >= 5 && calledIn(raw, 0.6) === null;
/** What Whisper writes for noise. After a wake without his name it means that nothing was said. */
export const invented = (raw) => /^(?:(?:thank you|thanks)(?: (?:so|very) much)?(?: for watching)?|you|(?:good ?)?bye(?: bye)?|(?:please )?(?:like and )?subscribe|شكرا(?: لكم| ليكم| جزيلا)?(?: (?:على|علي) المشاهد[هة]| للمشاهد[هة])?|(?:لا تنسوا الاشتراك|اشترك(?:وا)?) في القنا[هة])$/.test(String(raw ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim());
/** o: what the listener knows (listener.js). open = no name was heard, it came in the minute after the name. */
async function command(ctx, guildId, userId, pcm, o, called) {
  const st = S.get(ctx); const room = st.rooms.get(guildId); let open = Boolean(o.open), woke = Boolean(o.called ?? o.afterWake);
  if (!room || !(open ? st.openLimit : st.limit)(userId)) return;       // two allowances: a chatty minute must not use up the one for his name
  const t0 = Date.now(); const t = { end: t0 - (ctx.config.gap_ms ?? 0), stt: 0 };
  let raw; try { raw = await st.stt.run(pcm, { spare: open }); } catch { if (!open) await deaf(ctx, guildId, room); return; }
  t.stt = Date.now() - t0;
  if (!ctx.consent.has(userId, 'listen') || !st.rooms.has(guildId)) return;               // said no while we were working
  const byName = !o.armed || o.alone;                                   // not an answer to him or to a game
  if (byName && (woke || o.alone) && invented(raw)) { st.limit.back(userId); ctx.log.info('woken by noise: ignored'); return; }
  if ((woke || (o.alone && !o.inWindow)) && doubtful(raw)) {
    woke = false;
    if (byName && !(o.alone && o.inWindow)) {
      st.limit.back(userId); ctx.log.info('woken, but no name in the text');
      if (!(o.inWindow || o.alone) || !st.openLimit(userId)) return;
      open = true;
    }
  }
  let text = dropName(raw); const named = calledIn(raw);
  if (raw && (woke || named !== null)) room.L.open(userId, o.at);
  if (open && named !== null) {                                         // his name, but the wake word model missed it
    st.openLimit.back(userId); if (!st.limit(userId)) return;
    open = false; woke = true; text = named; called();
  }
  if (open && !text) return;                                         // no name was said: nothing to complain about
  if (!text) { // once: noise must not keep the door open
    if (!raw) st.limit.back(userId);
    room.again ??= new Map(); if (Date.now() - (room.again.get(userId) ?? 0) < 20_000) return;
    room.again.set(userId, Date.now()); ctx.log.info('only the name was heard, still listening'); room.L.arm(userId, undefined, true); return;
  }
  if (text === null) { void speak(ctx, guildId, ctx.t('unclear', {}, 'en'), { lang: 'en', profile: ctx.config.profile }); return; }
  ctx.log.info(`heard a command from ${userId} (${text.length} letters)`);
  heard(ctx, { guildId, userId, channelId: room.channelId, text, t, woke, ...(open && { open }), ...(o.armed && !o.alone && { reply: true }) });   // woke: his name was in it; reply: the answer to his question
}

/* ---------- commands ---------- */
const QUIET = { parse: [] };
const commands = [
  {
    data: new SlashCommandBuilder().setName('listen').setDescription('أوامر صوتية بـ"يا جارفيس" · Voice commands').addBooleanOption((o) => o.setName('on').setDescription('شغال؟ on / off').setRequired(true)).addBooleanOption((o) => o.setName('always').setDescription('Check every sentence of mine for his name (they all go to Groq)')), level: 'everyone',
    async run(i, ctx) {
      const t = (k, v) => ctx.t(k, v, i.locale); const channel = i.member.voice?.channel; const st = S.get(ctx); const room = st.rooms.get(i.guildId);
      const all = i.options.getBoolean('always'); if (typeof all === 'boolean') { st.kv.set(`always:${i.user.id}`, all); room?.every.delete(i.user.id); }
      if (!i.options.getBoolean('on')) { if (room && room.channelId !== channel?.id && !ctx.can(i.member, 'mod')) { await i.reply({ content: t('not_with_me'), flags: 64 }); return; } await i.deferReply({ flags: 64 }); st.quiet.add(i.guildId); await st.starting.get(i.guildId); await stopListening(ctx, i.guildId); if (!ctx.voice.current(i.guildId)) st.quiet.delete(i.guildId); await i.editReply({ content: t('listen_off') }); return; }   // changing the nickname can take longer than Discord waits
      if (!channel) { await i.reply({ content: t('join_first'), flags: 64 }); return; }
      st.quiet.delete(i.guildId); await i.deferReply(); const bad = await startListening(ctx, channel, i.channel);
      await i.editReply({ content: bad ? t(...bad) : t('listening'), allowedMentions: QUIET });
    },
  },
  {
    data: new SlashCommandBuilder().setName('teach').setDescription('علم Jarvis إزاي بتقول اسمه · Teach him how you say his name'), level: 'everyone',
    async run(i, ctx) {
      const st = S.get(ctx), room = st.rooms.get(i.guildId), say = (content) => i.editReply({ content, allowedMentions: QUIET }).catch(() => {});
      if (!room || i.member.voice?.channelId !== room.channelId) { await i.reply({ content: 'Join my voice channel and turn on `/listen` first.', flags: 64 }); return; }
      if (!st.worker.write || !ctx.consent.has(i.user.id, 'listen')) { await i.reply({ content: 'I may not listen to you yet: press Yes under my question after `/listen`.', flags: 64 }); return; }
      await i.deferReply();
      await say('Say only my name, the way you always say it. Wait for the beep, then say it again. **6 times.**');
      const clips = [], N = 6;
      await new Promise((done) => {
        const t = setTimeout(done, 75_000);
        if (!room.L.teach(i.user.id, (pcm) => {
          if (clips.length >= N) return; clips.push(Buffer.from(pcm));
          if (ctx.voice.current(i.guildId)) ctx.voice.play(i.guildId, Readable.from([CHIME], { objectMode: false }), { kind: 'sfx', type: 'raw' });
          void say(`Got it: ${clips.length} of ${N}.${clips.length < N ? ' Again.' : ' One moment.'}`); if (clips.length === N) { clearTimeout(t); done(); }
        })) { clearTimeout(t); done(); }
      });
      room.L.teach(i.user.id, null);
      if (clips.length < 3) { await say(`I heard you only ${clips.length} times, so I learned nothing. Is your microphone on? Try \`/teach\` again.`); return; }
      try {
        const count = async () => { let n = 0; for (const c of clips) if (await st.worker.hears(c)) n++; return n; };
        const before = await count(), found = []; for (const c of clips) { const p = await st.worker.write(c), k = toKeyword(p); ctx.log.info(`teach: "${p.join('')}" ${(c.length / 32000).toFixed(1)} s -> ${k ? 'kept' : 'not usable'}`); if (k) found.push(k); }
        const all = st.kv.get('names') ?? {}; all[i.user.id] = [...new Set([...found, ...(all[i.user.id] ?? [])])].slice(0, 16); st.kv.set('names', all);
        await st.worker.teach(Object.values(all).flat()); const after = await count();
        ctx.log.info(`teach: ${i.user.id} before ${before}, after ${after} of ${clips.length}`);
        await say(after >= clips.length - 1 ? `Done. I now recognise my name in ${after} of your ${clips.length} tries (before: ${before}).` : `I recognise ${after} of ${clips.length} now (before: ${before}). Run \`/teach\` once more, a little slower, and I will get better.`);
      } catch (e) { ctx.log.warn(`teach: ${e.message}`); await say('Something went wrong while learning. Please try again.'); }
    },
  },
  {
    data: new SlashCommandBuilder().setName('say').setDescription('Jarvis يقول الكلام ده في الروم · Say this aloud').addStringOption((o) => o.setName('text').setDescription('الكلام').setRequired(true).setMaxLength(300)).addStringOption((o) => o.setName('voice').setDescription('الصوت').addChoices({ name: 'Jarvis', value: 'jarvis' }, { name: 'Slade (owner only)', value: 'slade' })), level: 'everyone',
    async run(i, ctx) {
      const t = (k, v) => ctx.t(k, v, i.locale); const st = S.get(ctx); const channel = i.member.voice?.channel; const text = i.options.getString('text'); const no = (k) => i.reply({ content: t(k), flags: 64 });
      const profile = i.options.getString('voice') === 'slade' ? 'slade' : 'jarvis';
      if (profile === 'slade' && !ctx.can(i.member, 'owner')) { await no('owner_voice'); return; }
      if (!channel) { await no('join_first'); return; }
      if (!st.sayLimit(i.user.id)) { await no('slow'); return; }
      const here = ctx.voice.current(i.guildId); if (here && here.channelId !== channel.id) { await no('busy'); return; }
      await i.deferReply({ flags: 64 });
      const mine = !here?.owners?.includes('speech');
      if (mine) { try { await ctx.voice.join(channel, 'speech-say'); } catch { await i.editReply({ content: t('busy') }); return; } }
      const ok = await speak(ctx, i.guildId, text, { lang: langOfText(text), profile, cache: false });
      if (mine) ctx.voice.leave(i.guildId, 'speech-say');
      await i.editReply({ content: ok ? t('said') : t('no_tts') });
    },
  },
  {
    data: new SlashCommandBuilder().setName('readaloud').setDescription('Jarvis يقرا الشات للي من غير مايك · Read the chat aloud')
      .addSubcommand((s) => s.setName('me').setDescription('اقرا رسايلي أنا').addBooleanOption((o) => o.setName('on').setDescription('on / off').setRequired(true)))
      .addSubcommand((s) => s.setName('channel').setDescription('أنهي قناة (للإدارة)').addChannelOption((o) => o.setName('channel').setDescription('سيبها فاضية عشان تقفلها'))), level: 'everyone',
    async run(i, ctx) {
      const kv = S.get(ctx).kv; const t = (k, v) => ctx.t(k, v, i.locale); let text;
      if (i.options.getSubcommand() === 'me') { const on = i.options.getBoolean('on'); if (on) kv.set(`read:${i.user.id}`, true); else kv.delete(`read:${i.user.id}`); text = t(on ? 'ra_me_on' : 'ra_me_off'); } else if (!ctx.can(i.member, 'mod')) { text = ctx.t('not_allowed', {}, i.locale); } else { const c = i.options.getChannel('channel'); if (c) kv.set(`channel:${i.guildId}`, c.id); else kv.delete(`channel:${i.guildId}`); text = c ? t('ra_channel', { c: `<#${c.id}>` }) : t('ra_off'); }
      await i.reply({ content: text, flags: 64, allowedMentions: QUIET });
    },
  },
];

async function onMessage(ctx, m) {
  if (!m.guild || m.author?.bot || !m.content) return;
  const st = S.get(ctx); const here = ctx.voice.current(m.guild.id);
  if (!here || !st.kv.get(`read:${m.author.id}`)) return;
  if (m.channel.id !== st.kv.get(`channel:${m.guild.id}`) && m.channel.id !== here.channelId) return;
  const member = m.member ?? m.guild.members.cache.get(m.author.id);
  if (member?.voice?.channelId !== here.channelId || stripWake(m.content).woke || /^[/!]/.test(m.content) || !st.readLimit(m.author.id)) return;
  const lang = langOfText(m.content);
  await speak(ctx, m.guild.id, ctx.t('says', { who: member.displayName, text: m.content.slice(0, 250) }, lang), { lang, cache: false });
}
function limiter(max, ms) { const h = new Map(); const f = (k) => { const a = (h.get(k) ?? []).filter((x) => Date.now() - x < ms); const ok = a.length < max; if (ok) a.push(Date.now()); h.set(k, a); if (h.size > 1000) h.delete(h.keys().next().value); return ok; }; f.back = (k) => { h.get(k)?.pop(); }; return f; }

export default {
  name: 'speech',
  intents: [G.Guilds, G.GuildVoiceStates, G.GuildMessages, G.MessageContent],
  permissions: [P.Connect, P.Speak, P.ChangeNickname],
  env: ['GROQ_API_KEY', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID'],
  defaults: {
    python: null, models_dir: null, threads: 2, idle_seconds: 0, wake: true, keywords: ['JARVIS', 'JAFFEES'],
    stt: 'midad,whisper:whisper-small', stt_fallback: null, cloud_audio: false, groq_model: 'whisper-large-v3-turbo', groq_per_day: 500,
    tts: 'supertonic', voice: 'M1', speed: 0.95, steps: 8, effect: 'butler', volume: 0.65, cache_mb: 200, pronounce: {},
    profile: 'jarvis', elevenlabs: { enabled: true, monthly_chars: 1000, model: 'eleven_v4' },
    chime: true, speak_text_replies: false, gap_ms: 700, max_seconds: 12, armed_seconds: 15, grace_ms: 600,
    auto_listen: true,    // listen as soon as he is in a voice channel with somebody who said yes to it
    always_per_minute: 12, always_per_day: 1200, // sentences checked for the name at Groq, for people who chose "always"
    window_ms: 60_000,    // after his name that person may talk to him without it for this long; 0 = off
  },
  strings, commands, actions: [],
  events: {
    messageCreate: onMessage,
    async voiceStateUpdate(ctx, old, now) {
      const guild = now.guild ?? old.guild; const r = S.get(ctx).rooms.get(guild.id); if (now.id === ctx.client.user?.id) return;
      if (!r) { if (now.channelId && now.channelId !== old.channelId && ctx.consent.has(now.id, 'listen')) autoListen(ctx, guild.id); return; }   // came in later, while music was already on
      if (old.channelId === r.channelId && now.channelId !== r.channelId) { r.L.drop(now.id); if (!humans(guild, r.channelId).length) await stopListening(ctx, guild.id); }
      if (now.channelId === r.channelId && old.channelId !== r.channelId && !now.member?.user?.bot && ctx.consent.state(now.id, 'listen') === null) await askConsent(ctx, guild.channels.cache.get(r.channelId), [now.id]).catch((e) => ctx.log.warn(`could not ask for consent: ${e.message}`));
    },
  },
  async init(ctx) {
    const c = ctx.config; const kv = ctx.db.kv('speech'); const dataDir = ctx.appConfig?.data_dir ?? path.resolve('data'); const env = ctx.env ?? {};
    const st = { kv, starting: new Map(), quiet: new Set(), rooms: new Map(), queue: new Map(), now: new Map(), cut: new Map(), limit: limiter(12, 60_000), openLimit: limiter(12, 60_000), sayLimit: limiter(3, 20_000), readLimit: limiter(6, 30_000) };
    S.set(ctx, st);
    const onWake = (k, at) => st.onWake(k, at);
    // No Python worker (the lite profile) -> wake word in Node, speech to text at Groq (wake/lite.js). It changes c, so it comes before createStt.
    st.worker = (typeof c.worker === 'function' ? c.worker({ onWake }) : c.worker) ?? (!pythonOf(c) && wakeInstalled() ? useWakeLite(ctx, { dataDir, onWake }) : createWorker({ config: c, modelsDir: c.models_dir ?? process.env.JARVIS_MODELS ?? path.join(dataDir, 'models'), log: ctx.log, onWake }));
    void st.worker.teach?.(Object.values(kv.get('names') ?? {}).flat());
    st.onWake = (k, at) => { const [g, u] = k.split(':'); st.rooms.get(g)?.L.wake(u, at); };
    st.stt = createStt({ config: c, env, worker: st.worker, log: ctx.log, kv, fetchFn: c.fetchFn ?? fetch });
    st.localVoice = c.local_voice === false ? null : createLocalVoice({ log: ctx.log });
    st.cloudVoice = createCloudVoice({ config: c, env, log: ctx.log, kv, fetchFn: c.fetchFn ?? fetch });
    st.maker = createVoiceMaker({ config: c, env, worker: st.worker, log: ctx.log, kv, dataDir, lines: LINES, fetchFn: c.fetchFn ?? fetch, toPcm: c.toPcm });
    ctx.bus.on('assistant:reply', (r) => { if (r.source === 'voice' && r.ok !== false && r.actions?.length && r.actions.every((a) => HEARD_ANYWAY.has(a))) return;  if (r.source === 'voice' && r.text && !ctx.voice.current(r.guildId)) { ctx.log.warn('left the room before answering, answer written'); return void writeReply(ctx, r); } if (!r.text || !(r.source === 'voice' || c.speak_text_replies) || !ctx.voice.current(r.guildId)) return; const cut = st.cut.get(r.guildId) ?? 0; void speak(ctx, r.guildId, r.text, { lang: langOfText(r.text), profile: c.profile, cache: r.via === 'local', t: r.source === 'voice' ? r.t : null }).then((said) => { if (r.source === 'voice') {
        ctx.log.info(`answer spoken: ${said || 'no'}`);
        if (!said && (st.cut.get(r.guildId) ?? 0) === cut) void speak(ctx, r.guildId, 'I wrote the answer in the chat.', { lang: 'en', profile: c.profile });
        // Jarvis asked something: the next sentence of that person is the answer, no name needed
        const room = st.rooms.get(r.guildId);
        if (said && r.userId && room && r.mayAsk !== false && /[?\u061F]\s*$/.test(r.text)) { room.L.arm(r.userId, 8000);   // once: an answer to his question starts no second round
          ctx.log.info('asked something, listening for the answer'); }
      } if ((!said || said === 'partial') && st.worker.lite && r.source === 'voice') return writeReply(ctx, r); }); });
    // for other modules: say a line in the call; hear the next sentence of these people without the name (ms 0 = stop); be quiet
    ctx.bus.on('speech:say', ({ guildId, text, lang = 'en', done }) => void speak(ctx, guildId, text, { lang, profile: c.profile, cache: false }).then((said) => done?.(said)));
    ctx.bus.on('speech:arm', ({ guildId, userIds, ms }) => { const r = st.rooms.get(guildId); if (r) for (const u of userIds) if (ctx.consent.has(u, 'listen')) r.L.arm(u, ms); });
    ctx.bus.on('speech:hush', ({ guildId }) => hush(ctx, guildId));
    ctx.bus.on('consent', ({ userId, kind, yes }) => { if (kind === 'listen' && !yes) for (const r of st.rooms.values()) r.L.drop(userId); });
    ctx.bus.on('voice:sign-lost', ({ guildId }) => void stopListening(ctx, guildId));
    ctx.bus.on('voice:up', ({ guildId, first }) => { if (first) autoListen(ctx, guildId); });
    ctx.bus.on('voice:left', ({ guildId }) => st.quiet.delete(guildId));
    ctx.bus.on('voice:left', ({ guildId }) => void stopListening(ctx, guildId, false));
    ctx.bus.on('voice:down', ({ guildId }) => hush(ctx, guildId));
    ctx.bus.on('voice:moved', ({ guildId, to }) => { const r = st.rooms.get(guildId); if (r) { r.L.stop(); r.channelId = to; } });
  },
  async stop(ctx) { const st = S.get(ctx); for (const g of [...st.rooms.keys()]) await stopListening(ctx, g); st.worker.stop?.(); },
  status(ctx) {
    const st = S.get(ctx); const c = ctx.config; const f = st.worker.features ?? {};
    if (st.worker.lite) return `wake word (small server), speech to text: ${st.stt.cloud() ?? 'groq'}, voice: prepared lines + free English voice`;
    const py = c.worker || pythonOf(c) ? (st.worker.running ? `wake ${f.wake ? 'on' : 'off'}, stt ${f.stt ?? st.stt.cloud() ?? 'groq'}, voice ${f.tts ?? 'off'}` : 'ready') : 'off: run workers/speech/setup.sh';
    return `${py} · ElevenLabs: ${st.maker.elevenOff() ?? `${st.maker.used()}/${c.elevenlabs.monthly_chars}`}`;
  },
  async forget(userId, ctx) { const st = S.get(ctx); st.kv.delete(`read:${userId}`); st.kv.delete(`always:${userId}`); const names = st.kv.get('names') ?? {}; if (names[userId]) { delete names[userId]; st.kv.set('names', names); void st.worker.teach?.(Object.values(names).flat()); } for (const r of st.rooms.values()) { r.L.drop(userId); r.every.delete(userId); } },
};
export { speak, startListening, stopListening };
