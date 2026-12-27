import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestBot, fakeMessage, fakeMember } from '../../core/testkit.js';
import { createListener, to16k } from './listener.js';
import { createVoiceMaker, speakable, arabicNumber } from './say.js';
import { createStt, wav } from './stt.js';
import mod, { dropName, startListening } from './index.js';

const tick = (ms = 20) => new Promise((r) => { setTimeout(r, ms); });
const pcm48 = (sec) => Buffer.alloc(Math.round(sec * 192000));
const rig = (o = {}) => { const log = []; const L = createListener({ gapMs: 40, decoder: () => ({ decode: (p) => p, close() {} }), feed: (u, b) => log.push(['feed', u, b.length]), reset: (u) => log.push(['reset', u]), onCommand: (u, b) => log.push(['cmd', u, b.length / 32000]), ...o }); return { L, log, cmds: () => log.filter((x) => x[0] === 'cmd') }; };
const talk = (L, u, sec) => { for (let i = 0; i < sec * 50; i++) L.packet(u, pcm48(0.02)); };

test('sound nobody meant for Jarvis is dropped, and only 3 seconds are ever held', async () => {
  const { L, cmds } = rig(); talk(L, 'a', 8); assert.ok(L.held() <= 32000 * 3.1); await tick(720); assert.equal(cmds().length, 0); assert.equal(L.held(), 0);
});
test('wake word, then the command in the same breath', async () => {
  const { L, cmds } = rig(); talk(L, 'a', 1); L.wake('a', 16000); talk(L, 'a', 2); await tick(80);
  assert.equal(cmds().length, 1); assert.ok(Math.abs(cmds()[0][2] - 3) < 0.05); L.stop();
});
test('"Jarvis?" alone, then the command as the next sentence; other people are not armed', async () => {
  const { L, cmds } = rig(); talk(L, 'a', 0.8); L.wake('a', 12800); await tick(80); assert.equal(cmds().length, 0);
  talk(L, 'b', 1); talk(L, 'a', 1.5); await tick(720); assert.deepEqual(cmds().map((x) => x[1]), ['a']); L.stop();
});
test('"play a song, Jarvis": name at the end, also when the model answers late', async () => {
  const { L, cmds } = rig(); talk(L, 'a', 2.5); await tick(80); L.wake('a', 40000); assert.equal(cmds().length, 1); assert.ok(cmds()[0][2] > 2.4); L.stop();
});
test('drop() removes everything at once', async () => { const { L, cmds } = rig(); talk(L, 'a', 1); L.wake('a', 16000); L.drop('a'); assert.equal(L.held(), 0); await tick(80); assert.equal(cmds().length, 0); });
test('48 kHz stereo to 16 kHz mono', () => { const b = Buffer.alloc(24); for (let i = 0; i < 12; i++) b.writeInt16LE(i < 6 ? 600 : -600, i * 2); const o = to16k(b); assert.deepEqual([o.readInt16LE(0), o.readInt16LE(2)], [600, -600]); assert.equal(wav(o).readUInt32LE(40), 4); });
test('the misheard name is removed', () => { for (const [a, b] of [['جافيز انقل ميشو', 'انقل ميشو'], ['يا جارفيس شغل حاجة', 'شغل حاجه'], ['jarvis move mesho', 'move mesho'], ['انقل ميشو روم 2', 'انقل ميشو روم 2'], ['شغل عمرو دياب', 'شغل عمرو دياب']]) assert.equal(dropName(a), b); });
test('text for the voice', () => {
  assert.equal(arabicNumber(25), 'خمسة وعشرين'); assert.equal(arabicNumber(340), 'تلتمية وأربعين');
  assert.equal(speakable('**تمام** يا Slade 😀 نقلت <@123456789012345678> روم 2 https://x.y', 'ar', { resolve: () => 'Mesho' }), 'تمام يا سليد نقلت ميشو روم اتنين لينك');
  assert.equal(speakable('😀😀', 'ar'), '');
});

function maker(config = {}, env = {}, fetchFn = async () => { throw new Error('no network'); }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-')); const kv = new Map(); const said = []; let calls = 0;
  const m = createVoiceMaker({ config: { voice: 'M1', speed: 1, steps: 8, effect: 'none', cache_mb: 1, pronounce: {}, ...config, elevenlabs: { enabled: false, monthly_chars: 0, model: 'eleven_v4', ...config.elevenlabs } }, env, worker: { async tts(o) { said.push(o); return { data: Buffer.alloc(100), rate: 44100, ms: 1 }; } }, log: { warn() {}, debug() {} }, kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) }, dataDir, lines: [{ id: 'ok_01', text: 'تمام.' }], fetchFn: async (...a) => { calls++; return fetchFn(...a); }, toPcm: async (b) => b });
  return { m, said, dataDir, calls: () => calls };
}
test('Slade voice: prepared line first, then the free voice; ElevenLabs is off by default', async () => {
  const x = maker({}, { ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'abcdefghijkl' });
  fs.mkdirSync(path.join(x.dataDir, 'speech/slade_lines'), { recursive: true }); fs.writeFileSync(path.join(x.dataDir, 'speech/slade_lines/ok_01.mp3'), 'mp3');
  assert.equal((await x.m.make('تمام', { profile: 'slade' })).via, 'prepared'); assert.equal((await x.m.make('جملة جديدة', { profile: 'slade' })).via, 'local'); assert.equal((await x.m.make('تمام', { cache: false })).via, 'local'); assert.equal(x.calls(), 0);
});
test('ElevenLabs: a line is paid once, and the monthly cap is never passed', async () => {
  const x = maker({ elevenlabs: { enabled: true, monthly_chars: 12 } }, { ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'abcdefghijkl' }, async () => new Response('mp3'));
  assert.equal((await x.m.make('عشرة حروف', { profile: 'slade' })).via, 'elevenlabs'); assert.equal((await x.m.make('عشرة حروف', { profile: 'slade' })).via, 'elevenlabs'); assert.equal(x.calls(), 1);
  assert.equal((await x.m.make('سطر تاني خالص', { profile: 'slade' })).via, 'local'); assert.equal(x.calls(), 1);
});
test('cloud speech to text needs the key AND the owner\'s switch', async () => {
  let n = 0; const kv = new Map(); const mk = (config, env) => createStt({ config: { groq_per_day: 1, ...config }, env, worker: { stt: async () => { throw new Error('x'); } }, log: { warn() {} }, kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) }, fetchFn: async () => { n++; return new Response('{"text":"انقل ميشو"}'); } });
  await assert.rejects(mk({ stt: 'groq' }, {}).run(Buffer.alloc(10))); await assert.rejects(mk({ stt: 'groq' }, { GROQ_API_KEY: 'k' }).run(Buffer.alloc(10))); await assert.rejects(mk({ stt: 'midad' }, { GROQ_API_KEY: 'k' }).run(Buffer.alloc(10))); assert.equal(n, 0);
  assert.equal(await mk({ stt: 'midad', stt_fallback: 'groq', cloud_audio: true }, { GROQ_API_KEY: 'k' }).run(Buffer.alloc(10)), 'انقل ميشو'); await assert.rejects(mk({ stt: 'groq', cloud_audio: true }, { GROQ_API_KEY: 'k' }).run(Buffer.alloc(10))); assert.equal(n, 1);
});

async function bot(features = { wake: true, stt: 'midad', tts: 'supertonic' }) {
  const w = { features, fed: [], said: [], running: true, async start() { return features; }, feed(k) { w.fed.push(k); return true; }, reset() {}, async stt() { return { text: 'جافيز شغل ام كلثوم' }; }, async tts(o) { w.said.push(o); return { data: Buffer.alloc(400), rate: 44100, ms: 1 }; }, stop() {} };
  const b = await createTestBot({ modules: [mod], config: { modules: { speech: { worker: (o) => { w.wake = o.onWake; return w; }, toPcm: async (x) => x, effect: 'none' } } } }); b.w = w; b.owner.voice.channelId = b.room.id; b.member.voice.channelId = b.room.id; return b;
}
test('/listen: asks people, shows the sign, hears only who said yes; "no" stops at once; empty room ends it', async () => {
  const b = await bot(); const i = await b.slash('listen', { on: true }); assert.match(i.text, /سامع/); assert.ok(b.voice.signs.has('LISTEN'));
  const { createEncoder } = await import('../../core/opus.js'); const enc = createEncoder(); const p = enc.encode(Buffer.alloc(3840)); enc.close();
  for (let n = 0; n < 20; n++) b.voice.speak(b.member.id, p); assert.equal(b.w.fed.length, 0);
  b.consent.set(b.member.id, 'listen', true); for (let n = 0; n < 20; n++) b.voice.speak(b.member.id, p); assert.ok(b.w.fed.length > 0); assert.ok(b.w.fed.every((k) => k.endsWith(b.member.id)));
  b.consent.set(b.member.id, 'listen', false); const n = b.w.fed.length; for (let k = 0; k < 20; k++) b.voice.speak(b.member.id, p); assert.equal(b.w.fed.length, n);
  for (const m of [b.owner, b.member]) { const old = { channelId: b.room.id, guild: b.guild, id: m.id }; m.voice.channelId = null; await b.event('voiceStateUpdate', old, { id: m.id, guild: b.guild, channelId: null, member: m }); }
  assert.ok(!b.voice.signs.has('LISTEN')); assert.equal(b.voice.current(b.guild.id), null); await b.stop();
});
test('/listen does not start without the visible sign or without the models', async () => {
  const b = await bot(); b.voice.failSign = true; await b.slash('listen', { on: true }); assert.equal(b.voice.current(b.guild.id), null); await b.stop();
  const c = await bot({ wake: false, stt: null, tts: null }); await c.slash('listen', { on: true }); assert.equal(c.voice.current(c.guild.id), null); await c.stop();
});
test('/say: only the owner gets the Slade voice; it speaks and leaves', async () => {
  const b = await bot(); const no = await b.slash('say', { text: 'أهلا', voice: 'slade' }, b.member); assert.match(no.text, /لصاحبه/); assert.equal(b.w.said.length, 0);
  const run = b.slash('say', { text: 'أهلا يا جماعة' }, b.member); await tick(); const h = b.voice.calls.find((c) => c[0] === 'play')[2]; assert.equal(h.kind, 'tts'); h.finish(); await run; assert.equal(b.w.said[0].voice, 'M1'); assert.equal(b.voice.current(b.guild.id), null); await b.stop();
});
test('/readaloud: only people who asked, only in the same room', async () => {
  const b = await bot(); await b.voice.join(b.room, 'x'); const say = (by) => b.event('messageCreate', fakeMessage(b.channel, { content: 'مساء الخير' }, by)); await b.slash('readaloud', { _sub: 'channel', channel: b.channel });
  await say(b.member); assert.equal(b.w.said.length, 0); await b.slash('readaloud', { _sub: 'me', on: true }, b.member);
  const p = say(b.member); await tick(); b.voice.calls.findLast((c) => c[0] === 'play')[2].finish(); await p; assert.match(b.w.said[0].text, /ميشو بيقول/);
  b.member.voice.channelId = null; await say(b.member); assert.equal(b.w.said.length, 1);
  await mod.forget(b.member.id, b.ctx); b.member.voice.channelId = b.room.id; await say(b.member); assert.equal(b.w.said.length, 1);
  const x = await b.slash('readaloud', { _sub: 'channel' }, fakeMember(b.guild, { name: 'n' })); assert.ok(x.text); await b.stop();
});

test('listener: a name said right after a short pause is not cut; an answer needs no name after arm()', async () => {
  const { createListener } = await import('./listener.js');
  const fed = [], resets = [], got = []; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const L = createListener({ gapMs: 40, graceMs: 80, feed: (_u, b) => fed.push(b.length), reset: () => resets.push(1), onCommand: (_u, pcm) => got.push(pcm.length), decoder: () => ({ decode: () => Buffer.alloc(3840), close() {} }) });
  const say = (n) => { for (let i = 0; i < n; i++) L.packet('u', Buffer.alloc(3)); };
  say(20); await wait(70); say(40); await wait(20);             // the pause is longer than the gap, shorter than gap + grace
  assert.equal(resets.length, 0, 'the second sentence goes on in the same stream');
  L.wake('u', 8000 + 20 * 320 + 3200); await wait(160);
  assert.equal(got.length, 1); assert.ok(resets.length >= 1);
  say(20); await wait(200); assert.equal(got.length, 1, 'no name: dropped');
  L.arm('u', 500); say(20); await wait(200); assert.equal(got.length, 2, 'armed: taken');
  L.arm('u', 500, true); say(20); await wait(200); assert.equal(got.length, 3, 'after an answer: taken, without the name'); L.stop();
});

test('calledIn: finds his name anywhere in the text, in both alphabets, and not in other words', async () => {
  const { calledIn } = await import('./index.js');
  assert.equal(calledIn('Jarvis, play some music.'), 'play some music'); assert.equal(calledIn('Hey Jarves play music'), 'play music'); assert.equal(calledIn('يا جارفيس شغل اغنية'), 'شغل اغنيه'); assert.equal(calledIn('Jarvis?'), '');
  assert.equal(calledIn('can you skip this song Jarvis'), 'can you skip this song');
  for (const no of ['play travis scott', 'the service is nervous today', 'charles and harvey went home', 'شايف حارس المرمى']) assert.equal(calledIn(no), null, no);
  for (const near of ['Jarred play music', 'جارفز شغل', 'Garbes play music']) assert.notEqual(calledIn(near, 0.6), null, near); assert.equal(calledIn('play travis scott', 0.6), null);
});
test('always: a sentence whose name the wake word model missed is given to onMissed, whole; others are dropped', async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const loud = Buffer.alloc(3840); for (let i = 0; i < 3840; i += 2) loud.writeInt16LE(i % 64 < 32 ? 6000 : -6000, i);
  const miss = [], cmd = []; const L = createListener({ gapMs: 40, graceMs: 40, maxMs: 8000, keep: (u) => u === 'a', onMissed: (u, b) => miss.push([u, b.length / 32000]), onCommand: (_u, b) => cmd.push(b.length / 32000), feed() {}, reset() {}, decoder: () => ({ decode: (p) => p, close() {} }) });
  const say = (u, n, b = loud) => { for (let i = 0; i < n; i++) L.packet(u, b); };
  say('a', 250); say('b', 250); await wait(150); assert.equal(miss.length, 1); assert.equal(miss[0][0], 'a'); assert.ok(miss[0][1] > 4.9, 'all 5 seconds');
  say('a', 100, Buffer.alloc(3840)); await wait(150); assert.equal(miss.length, 1, 'silence is not sent');
  say('a', 200); L.wake('a', 3 * 16000); say('a', 50); await wait(150); assert.equal(miss.length, 1); assert.equal(cmd.length, 1); assert.ok(cmd[0] > 2.5 && cmd[0] < 3.2, `one second before the name and all after it: ${cmd[0]}`); L.stop();
});
test('the check has its own limits, does not stop commands, and ignores noise', async () => {
  const kv = new Map(); let answer = { text: 'Jarvis', segments: [{ no_speech_prob: 0.9 }] }, status = 200; const s = createStt({ config: { stt: 'groq', cloud_audio: true, groq_per_day: 5, always_per_minute: 3 }, env: { GROQ_API_KEY: 'k' }, worker: {}, log: { warn() {} }, kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) }, fetchFn: async () => new Response(JSON.stringify(answer), { status }) });
  assert.equal(await s.check(Buffer.alloc(10)), null); answer = { text: 'Jarvis play', segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }] }; assert.equal(await s.check(Buffer.alloc(10)), 'Jarvis play');
  status = 429; assert.equal(await s.check(Buffer.alloc(10)), null); status = 200; assert.equal(await s.check(Buffer.alloc(10)), null, 'limit'); assert.equal(await s.run(Buffer.alloc(10)), 'Jarvis play');
});
test('he starts listening by himself when he joins and somebody said yes; /listen off keeps him quiet', async () => {
  const b = await bot(); await b.voice.join(b.room, 'music'); b.ctx.bus.emit('voice:up', { guildId: b.guild.id, first: true }); await tick(); await tick(); assert.ok(!b.voice.signs.has('LISTEN'), 'nobody said yes');
  b.consent.set(b.member.id, 'listen', true); b.ctx.bus.emit('voice:up', { guildId: b.guild.id, first: true }); await tick(); await tick(); await tick(); assert.ok(b.voice.signs.has('LISTEN'));
  await b.slash('listen', { on: false }); assert.ok(!b.voice.signs.has('LISTEN')); b.ctx.bus.emit('voice:up', { guildId: b.guild.id, first: true }); await tick(); await tick(); await tick(); assert.ok(!b.voice.signs.has('LISTEN')); await b.stop();
});

test('listener: an answer that starts in time is taken, also when it ends after the time', async () => {
  const { L, cmds } = rig({ graceMs: 40 }); L.arm('a', 60); for (let i = 0; i < 6; i++) { talk(L, 'a', 0.2); await tick(20); } await tick(150); assert.equal(cmds().length, 1);
  talk(L, 'a', 1); await tick(150); assert.equal(cmds().length, 1, 'only that one'); L.stop();
});
test('always: somebody who talks without a break is checked part by part; no silence is pushed in and nothing piles up', async () => {
  const loud = Buffer.alloc(3840); for (let i = 0; i < 3840; i += 2) loud.writeInt16LE(i % 64 < 32 ? 6000 : -6000, i);
  const miss = []; const { L, log, cmds } = rig({ maxMs: 2000, keep: () => true, onMissed: (_u, b) => miss.push(b.length / 32000) });
  for (let i = 0; i < 500; i++) L.packet('a', loud); assert.equal(miss.length, 5); assert.ok(miss.every((s) => Math.abs(s - 2) < 0.05)); assert.ok(L.held() < 32000 * 2);
  const fed = log.filter((x) => x[0] === 'feed').reduce((a, x) => a + x[2], 0) / 32000; assert.ok(fed <= 10.1, `${fed} s given to the engine for 10 s of talking`);
  L.wake('a', 10 * 16000); for (let i = 0; i < 40; i++) L.packet('a', loud); await tick(90); assert.equal(cmds().length, 1, 'the name is still found by the engine afterwards'); L.stop();
});
test('speech to text: the other model is asked after a 429, a 500 or no answer, not after a refused key', async () => {
  for (const [first, calls] of [[() => new Response('', { status: 429 }), 2], [() => new Response('', { status: 500 }), 2], [() => { throw new Error('timeout'); }, 2], [() => new Response('', { status: 401 }), 1]]) {
    const models = []; const s = createStt({ config: { stt: 'groq', cloud_audio: true, groq_per_day: 9, groq_model: 'a', groq_backup_model: 'b' }, env: { GROQ_API_KEY: 'k' }, worker: {}, log: { warn() {} }, kv: { get() {}, set() {} }, fetchFn: async (_u, o) => { models.push(o.body.get('model')); return models.length === 1 ? first() : new Response('{"text":"ok"}'); } });
    if (calls === 2) assert.equal(await s.run(Buffer.alloc(10)), 'ok'); else await assert.rejects(s.run(Buffer.alloc(10))); assert.deepEqual(models, ['a', 'b'].slice(0, calls));
  }
});
test('two /listen at once make one listener; another room is told that he is busy', async () => {
  const b = await bot(); let n = 0; const real = b.voice.onUserOpus; b.voice.onUserOpus = (...a) => { n++; return real(...a); };
  await Promise.all([b.slash('listen', { on: true }), b.slash('listen', { on: true })]); assert.equal(n, 1);
  assert.deepEqual(await startListening(b.ctx, { id: 'other', guild: b.guild }), ['busy']); await b.stop();
});
test('kicked while /listen was starting: he does not believe that he still listens', async () => {
  const b = await bot(); const sign = b.voice.sign; b.voice.sign = async (g, tag, on) => { await sign(g, tag, on); if (on) b.voice.kick(g); };
  await b.slash('listen', { on: true }); assert.ok(!b.voice.signs.has('LISTEN')); b.voice.sign = sign; assert.match((await b.slash('listen', { on: true })).text, /سامع/); assert.ok(b.voice.current(b.guild.id)); await b.stop();
});
test('a crashed wake word engine is started again by the next sound', async () => {
  const b = await bot(); b.w.lite = true; await b.slash('listen', { on: true }); b.consent.set(b.member.id, 'listen', true); let starts = 0; b.w.start = async () => { starts++; b.w.running = true; return b.w.features; }; b.w.running = false;
  const { createEncoder } = await import('../../core/opus.js'); const enc = createEncoder(); const p = enc.encode(Buffer.alloc(3840)); enc.close(); for (let k = 0; k < 40; k++) b.voice.speak(b.member.id, p); assert.equal(starts, 1); await b.stop();
});
test('failed speech to text is said aloud', async () => {
  const b = await bot(); b.w.stt = async () => { throw new Error('down'); }; await b.slash('listen', { on: true }); b.consent.set(b.member.id, 'listen', true);
  const { createEncoder } = await import('../../core/opus.js'); const enc = createEncoder(); const p = enc.encode(Buffer.alloc(3840)); enc.close(); for (let k = 0; k < 100; k++) b.voice.speak(b.member.id, p);
  b.w.wake(`${b.guild.id}:${b.member.id}`, 8000); const spoken = () => b.voice.calls.some((c) => c[0] === 'play' && c[2].kind === 'tts'); for (let k = 0; k < 100 && !spoken(); k++) await tick(50); assert.ok(spoken()); await b.stop();
});
test('somebody who said yes comes in while music is already on: he starts listening', async () => {
  const b = await bot(); b.consent.set(b.member.id, 'listen', true); b.member.voice.channelId = null; await b.voice.join(b.room, 'music'); b.member.voice.channelId = b.room.id;
  await b.event('voiceStateUpdate', { channelId: null, guild: b.guild, id: b.member.id }, { id: b.member.id, guild: b.guild, channelId: b.room.id, member: b.member }); await tick(); await tick(); assert.ok(b.voice.signs.has('LISTEN')); await b.stop();
});
test('interrupted before the answer was spoken: he does not talk over the person with "I wrote the answer"', async () => {
  const b = await bot(); await b.slash('listen', { on: true }); const texts = []; let go; b.w.tts = (o) => { texts.push(o.text); return new Promise((ok) => { go = () => ok({ data: Buffer.alloc(400), rate: 44100, ms: 1 }); }); };
  b.ctx.bus.emit('assistant:reply', { source: 'voice', text: 'One moment sir', guildId: b.guild.id, userId: b.member.id, channelId: b.room.id }); await tick(); b.ctx.bus.emit('voice:down', { guildId: b.guild.id }); go(); await tick(40);
  assert.deepEqual(texts, ['One moment sir']); await b.stop();
});
test('a command that is only noise gives no text ("thank you" is Whisper\'s invention), real speech does', async () => {
  let seg = [{ no_speech_prob: 0.9, avg_logprob: -0.3 }], format; const kv = new Map(); const s = createStt({ config: { stt: 'groq', cloud_audio: true, groq_per_day: 9, groq_model: 'a' }, env: { GROQ_API_KEY: 'k' }, worker: {}, log: { warn() {} }, kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) }, fetchFn: async (_u, o) => { format = o.body.get('response_format'); return new Response(JSON.stringify({ text: ' Thank you.', segments: seg })); } });
  assert.equal(await s.run(Buffer.alloc(10)), ''); assert.equal(format, 'verbose_json'); seg = [{ no_speech_prob: 0.9 }, { no_speech_prob: 0.1, avg_logprob: -0.3 }]; assert.equal(await s.run(Buffer.alloc(10)), 'Thank you.');
});
test('listener: arm(user, 0) (a voice game is over) also lets go of a sentence that has already begun', async () => {
  const { L, cmds } = rig({ graceMs: 40 }); L.arm('a', 5000); talk(L, 'a', 0.5); L.arm('a', 0); await tick(2); talk(L, 'a', 0.5); await tick(200); assert.equal(cmds().length, 0); L.stop();
});

test('a wake without his name in a longer sentence is doubtful; short commands and bent names are not', async () => {
  const { doubtful } = await import('./index.js');
  for (const x of ['I went to the shop with him yesterday', 'انا رحت المحل مع صاحبي امبارح']) assert.equal(doubtful(x), true, x);
  for (const x of ['play some music', 'Jarvis can you please play some music', 'يا جارفيس شغل اي حاجة حلوة كده', 'Garves could you skip this song', '', null]) assert.equal(doubtful(x), false, String(x));
});
