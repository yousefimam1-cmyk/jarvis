// The game together with the real speech module and the real assistant: only the models (wake word, speech to text, voice) are fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestBot } from '../../core/testkit.js';
import { createEncoder } from '../../core/opus.js';
import mod from './index.js';
import speech from '../speech/index.js';
import assistant from '../assistant/index.js';
import games from '../games/index.js';
import { tableOf } from './table.js';
import { TRIVIA } from './questions.js';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const until = async (f) => { const t = Date.now(); while (!f()) { if (Date.now() - t > 8000) throw new Error(`waited too long: ${f}`); await wait(5); } };
for (const window_ms of [0, 60_000]) test(`"Jarvis, play trivia" out loud, answers without the name, "Jarvis, stop", and deaf again afterwards (window ${window_ms})`, async () => {
  let next = ''; let heard = 0; let wake; const spoken = [];
  const w = { features: { wake: true, stt: 'x', tts: 'x' }, running: true, async start() { return w.features; }, feed() { return true; }, reset() {}, async stt() { heard++; return { text: next }; }, async tts(o) { spoken.push(o.text); return { data: Buffer.alloc(400), rate: 44100, ms: 1 }; }, stop() {} };
  const b = await createTestBot({ modules: [assistant, games, mod, speech], config: { modules: { speech: { worker: ({ onWake }) => { wake = onWake; return w; }, toPcm: async (x) => x, effect: 'none', gap_ms: 30, grace_ms: 30, chime: false, window_ms }, party: { pace: 0.12 }, assistant: { fetchFn: async () => { throw new Error('offline'); } } } } });
  const play = b.voice.play.bind(b.voice); b.voice.play = (...a) => { const h = play(...a); setTimeout(() => h.finish(), 5); return h; };
  for (const m of [b.owner, b.member]) { m.voice.channelId = b.room.id; b.consent.set(m.id, 'listen', true); }
  const enc = createEncoder(); const packet = enc.encode(Buffer.alloc(3840)); enc.close();
  const say = async (m, text, name = false) => { next = text; for (let i = 0; i < 40; i++) b.voice.speak(m.id, packet); if (name) wake(`${b.guild.id}:${m.id}`, 100); const n = heard; await wait(110); return heard > n; };
  await b.slash('listen', { on: true });
  assert.equal(await say(b.member, 'play trivia'), false, 'without the name nothing is written down');
  assert.equal(await say(b.member, 'play trivia', true), true); await until(() => tableOf(b.guild.id)?.window); assert.match(spoken[0], /^Trivia\. 5 questions/);
  const q = () => TRIVIA.find((x) => b.room.sent.findLast((m) => m.content.startsWith('❓')).content.endsWith(x.q)); const win = tableOf(b.guild.id).window;
  assert.equal(await say(b.owner, q().a[0]), true); await until(() => tableOf(b.guild.id)?.window && tableOf(b.guild.id).window !== win); assert.ok(spoken.some((x) => /Slade/.test(x)));
  await say(b.member, 'stop', true); assert.equal(tableOf(b.guild.id), null); await until(() => spoken.at(-1) === 'Game stopped.'); assert.ok(b.voice.current(b.guild.id).owners.includes('speech'));
  await wait(60); assert.equal(await say(b.owner, 'private talk'), false, 'after the game nobody is heard without the name'); await b.stop();
});
