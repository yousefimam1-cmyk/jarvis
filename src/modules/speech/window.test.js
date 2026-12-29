// When he reacts: to his name, and for a minute after it to the person who said it.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createTestBot } from '../../core/testkit.js';
import { createEncoder } from '../../core/opus.js';
import { createListener } from './listener.js';
import { createStt } from './stt.js';
import mod, { invented } from './index.js';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const loud = Buffer.alloc(3840); for (let i = 0; i < 3840; i += 2) loud.writeInt16LE(i % 64 < 32 ? 6000 : -6000, i);

function ears(o = {}) {
  let t = 1_000_000; const got = [], missed = [], alone = [];
  const L = createListener({ gapMs: 15, graceMs: 15, windowMs: 60_000, now: () => t, feed() {}, reset() {}, onCommand: (u, _b, x) => got.push([u, x]), onMissed: (u) => missed.push(u), onAlone: (u) => alone.push(u), decoder: () => ({ decode: (p) => p, close() {} }), ...o });
  const say = async (u, { sec = 1, b = loud, wake } = {}) => { const n = got.length; for (let i = 0; i < sec * 50; i++) L.packet(u, b); if (wake !== undefined) L.wake(u, wake * 16000); await wait(60); return got.length > n ? got.at(-1)[1] : null; };
  return { L, say, got, missed, alone, go: (ms) => { t += ms; } };
}
test('listener: the window is for one person, for many sentences, and ends after a minute', async () => {
  const x = ears(); await x.say('a'); await x.say('b'); assert.equal(x.got.length, 0); x.L.open('a');
  for (let i = 0; i < 5; i++) { assert.equal((await x.say('a'))?.open, true); assert.equal(await x.say('b'), null); x.go(11_000); }
  x.go(4_999); assert.ok(await x.say('a')); x.go(1); assert.equal(await x.say('a'), null); x.L.stop();
});
test('listener: a sentence that starts inside the minute is taken, also when it ends after it', async () => {
  const x = ears(); await x.say('a'); x.L.open('a'); x.go(59_990); for (let i = 0; i < 25; i++) x.L.packet('a', loud); x.go(5000); assert.ok(await x.say('a')); assert.equal(await x.say('a'), null); x.L.stop();
});
test('listener: a short wake is given away to be checked and opens nothing by itself; an older time never shortens; 0 = off', async () => {
  const x = ears(); await x.say('a', { sec: 0.8, wake: 0.8 }); assert.equal(x.got.length, 0); assert.deepEqual(x.alone, ['a']); const cmd = await x.say('a'); assert.equal(cmd.alone, true); assert.ok(!cmd.open); assert.equal(await x.say('a'), null);
  x.L.open('a'); x.L.open('a', 0); assert.ok(await x.say('a')); x.L.stop();
  const y = ears({ windowMs: 0 }); await y.say('a'); y.L.open('a'); assert.equal(await y.say('a'), null); y.L.stop();
});
test('listener: gone with the person, never made for somebody who is not there, breath is not sent, always + window is one request', async () => {
  const x = ears({ keep: () => true }); await x.say('a'); assert.equal(x.missed.length, 1); x.L.open('a');
  assert.equal(await x.say('a', { b: Buffer.alloc(3840) }), null); assert.ok(await x.say('a')); assert.equal(x.missed.length, 1, 'not checked a second time');
  x.L.drop('a'); x.L.open('a'); assert.equal(x.L.size(), 0); assert.equal(await x.say('a'), null); x.L.stop();
});
test('listener: a question of his counts more than the window; a finished game lets go of the answer that had begun', async () => {
  const x = ears(); await x.say('a'); x.L.open('a'); x.L.arm('a', 12_000); assert.ok(!(await x.say('a')).open); assert.equal((await x.say('a')).open, true);
  x.L.arm('a', 5000); x.L.packet('a', loud); x.L.arm('a', 0); assert.equal(await x.say('a'), null); assert.equal((await x.say('a')).open, true); x.L.stop();
});

const packet = (() => { const e = createEncoder(); e.encode(loud); const p = e.encode(loud); e.close(); return p; })();
async function room() {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let wake; const next = []; const w = { features: { wake: true, stt: 'x', tts: 'x' }, running: true, async start() { return w.features; }, feed() { return true; }, reset() {}, async stt() { b.stt++; return { text: next.shift() ?? '' }; }, async tts() { return { data: Buffer.alloc(400), rate: 44100, ms: 1 }; }, stop() {} };
  const b = await createTestBot({ modules: [mod], config: { modules: { speech: { worker: ({ onWake }) => { wake = onWake; return w; }, toPcm: async (x) => x, effect: 'none', gap_ms: 20, grace_ms: 20 } } } });
  b.stt = 0; const got = []; b.bus.on('speech:command', (e) => got.push(e));
  const play = b.voice.play.bind(b.voice); b.voice.play = (...a) => { const h = play(...a); setTimeout(() => h.finish(), 2); return h; };
  for (const m of [b.owner, b.member]) { m.voice.channelId = b.room.id; b.consent.set(m.id, 'listen', true); }
  await b.slash('listen', { on: true });
  b.say = async (m, text, woken = false, at = 4800) => { const n = got.length; next.length = 0; next.push(text); for (let i = 0; i < 50; i++) b.voice.speak(m.id, packet); if (woken) wake(`${b.guild.id}:${m.id}`, at); await wait(75); return got.length > n ? got.at(-1) : null; };
  b.alone = (m, text) => b.say(m, text, true, 16_000);           // the wake is at the very end of a short sound
  b.go = (ms) => mock.timers.tick(ms); b.chimes = () => b.voice.calls.filter((c) => c[0] === 'play' && c[2].kind === 'sfx').length;
  const stop = b.stop.bind(b); b.stop = async () => { await stop(); mock.timers.reset(); }; return b;
}
const CHAT = 'I went to the shop with him yesterday';

test('two people: only the one who said the name goes on without it, for a minute from the last time', async () => {
  const b = await room(); const { owner: A, member: B } = b;
  assert.equal(await b.say(A, 'play music'), null); assert.equal(b.stt, 0, 'nothing is written down before the name');
  const first = await b.say(A, 'Jarvis play some music', true); assert.equal(first.woke, true); assert.ok(!first.open); const beeps = b.chimes();
  for (let i = 0; i < 3; i++) { const e = await b.say(A, 'a bit louder'); assert.equal(e.open, true); assert.equal(e.woke, false); assert.equal(await b.say(B, 'a bit louder'), null); }
  assert.equal(b.chimes(), beeps, 'no beep without the name');
  b.go(50_000); assert.ok(await b.say(B, 'Jarvis skip', true)); assert.ok(await b.say(A, 'next one'));
  b.go(10_001); assert.equal(await b.say(A, 'next one'), null); assert.ok(await b.say(B, 'next one'));
  b.go(20_000); await b.say(B, 'Jarvis pause', true); b.go(59_000); assert.ok(await b.say(B, 'next one')); b.go(1001); assert.equal(await b.say(B, 'next one'), null); await b.stop();
});
test('his answer does not make the minute longer, but his question gives 8 seconds, once', async () => {
  const b = await room(); const A = b.owner; const reply = async (text) => { b.bus.emit('assistant:reply', { source: 'voice', via: 'llm', text, guildId: b.guild.id, userId: A.id, channelId: b.room.id }); await wait(40); };
  await b.say(A, 'Jarvis hello', true); b.go(59_000); await reply('Done.'); b.go(1001); assert.equal(await b.say(A, 'thanks a lot'), null);
  await reply('Which one?'); b.go(7000); const e = await b.say(A, 'the second one'); assert.ok(e); assert.ok(!e.open); assert.equal(await b.say(A, 'the third one'), null);
  await reply('Which one?'); b.go(8001); assert.equal(await b.say(A, 'the second one'), null);
  b.bus.emit('assistant:reply', { source: 'voice', via: 'llm', text: 'And which album?', mayAsk: false, guildId: b.guild.id, userId: A.id, channelId: b.room.id }); await wait(40); assert.equal(await b.say(A, 'the second one'), null, 'the answer to a question starts no second round'); assert.equal(e.reply, true); await b.stop();
});
test('a false wake is ignored and opens nothing; in the minute it is an open sentence and does not restart it; a short one is trusted', async () => {
  const b = await room(); const A = b.owner;
  assert.equal(await b.say(A, CHAT, true), null); assert.equal(await b.say(A, 'and then home'), null);
  await b.say(A, 'Jarvis hello', true); b.go(40_000); const e = await b.say(A, CHAT, true); assert.equal(e.open, true); assert.equal(e.woke, false); b.go(20_001); assert.equal(await b.say(A, 'and then home'), null);
  const s = await b.say(A, 'play some music', true); assert.equal(s.woke, true); assert.ok(!s.open); assert.ok(await b.say(A, 'a bit louder')); await b.stop();
});
test('false wakes and noise do not use up the limit; what Whisper invents for noise gets no answer and opens nothing', async () => {
  for (const x of ['Thank you.', 'Thanks for watching!', 'you', 'Bye.', 'شكرا', 'شكراً', 'اشترك في القناة', 'اشتركوا في القناة.']) assert.equal(invented(x), true, x);
  for (const x of ['Jarvis thank you', 'thank you for the song', 'stop', 'شكرا يا جارفيس', 'play you', '', null]) assert.equal(invented(x), false, String(x));
  const b = await room(); const A = b.owner; for (let i = 0; i < 15; i++) assert.equal(await b.say(A, i % 2 ? CHAT : 'Thank you.', true), null);
  assert.equal(await b.say(A, 'and then home'), null); assert.ok(await b.say(A, 'Jarvis skip', true)); await b.stop();
});
test('"Jarvis?" alone, then the command: the minute is open; a short false wake opens none and gives no full command to a long sentence', async () => {
  const b = await room(); const A = b.owner; assert.equal(await b.alone(A, 'Jarvis?'), null); const e = await b.say(A, 'can you please play some music for me'); assert.ok(e); assert.ok(!e.open); assert.equal((await b.say(A, 'a bit louder')).open, true);
  b.go(61_000); await b.alone(A, 'hm'); assert.equal((await b.say(A, CHAT)).open, true); assert.equal(await b.say(A, 'a bit louder'), null);
  await b.alone(A, 'hm'); assert.equal(await b.say(A, 'Thank you.'), null); await b.alone(A, 'hm'); assert.ok(!(await b.say(A, 'play music')).open); await b.stop();
});
test('the name in the text, missed by the wake word model, is a full command and restarts the minute', async () => {
  const b = await room(); const A = b.owner; await b.say(A, 'Jarvis hello', true); b.go(50_000); const n = b.stt, beeps = b.chimes();
  const e = await b.say(A, 'Jarvis play some music'); assert.equal(e.text, 'play some music'); assert.ok(!e.open); assert.equal(e.woke, true); assert.equal(b.stt, n + 1, 'written down once'); assert.equal(b.chimes(), beeps + 1);
  b.go(50_000); assert.ok(await b.say(A, 'a bit louder')); await b.stop();
});
test('a chatty minute has its own limit: the name still works afterwards', async () => {
  const b = await room(); const A = b.owner; await b.say(A, 'Jarvis hello', true); let n = 0;
  for (let i = 0; i < 16; i++) if (await b.say(A, CHAT, i % 2 === 1)) n++;
  assert.equal(n, 12); assert.ok(await b.say(A, 'Jarvis stop', true)); await b.stop();
});
test('leaving the room, taking back consent and /listen off end the minute', async () => {
  const b = await room(); const A = b.member; const open = async () => { await b.say(A, 'Jarvis hello', true); assert.ok(await b.say(A, 'a bit louder')); };
  await open(); const at = (channelId) => ({ id: A.id, guild: b.guild, channelId, member: A }); await b.event('voiceStateUpdate', at(b.room.id), at(null)); await b.event('voiceStateUpdate', at(null), at(b.room.id)); assert.equal(await b.say(A, 'a bit louder'), null);
  await open(); b.consent.set(A.id, 'listen', false); const n = b.stt; assert.equal(await b.say(A, 'a bit louder'), null); assert.equal(b.stt, n); b.consent.set(A.id, 'listen', true); assert.equal(await b.say(A, 'a bit louder'), null);
  await open(); await b.slash('listen', { on: false }); await b.slash('listen', { on: true }); assert.equal(await b.say(A, 'a bit louder'), null); await b.stop();
});
test('speech to text without the name: one model only, and a quarter of the day stays for the name', async () => {
  const kv = new Map(); const models = []; let status = 500;
  const s = createStt({ config: { stt: 'groq', cloud_audio: true, groq_per_day: 4, groq_model: 'a', groq_backup_model: 'b' }, env: { GROQ_API_KEY: 'k' }, worker: {}, log: { warn() {} }, kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) }, fetchFn: async (_u, o) => { models.push(o.body.get('model')); return new Response('{"text":"ok"}', { status }); } });
  await assert.rejects(s.run(Buffer.alloc(10), { spare: true })); assert.deepEqual(models, ['a']); status = 200;
  await s.run(Buffer.alloc(10), { spare: true }); await s.run(Buffer.alloc(10), { spare: true }); await assert.rejects(s.run(Buffer.alloc(10), { spare: true })); assert.equal(await s.run(Buffer.alloc(10)), 'ok');
});
