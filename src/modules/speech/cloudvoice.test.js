import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestBot } from '../../core/testkit.js';
import { createCloudVoice, createUpsampler, latinOnly, pieces, wavStart } from './cloudvoice.js';
import mod, { speedLine } from './index.js';
import music from '../music/index.js';

const tick = (ms = 20) => new Promise((r) => { setTimeout(r, ms); });
const tone = (sec, rate = 24000) => { const b = Buffer.alloc(Math.round(sec * rate) * 2); for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 1000 * i / rate)), i * 2); return b; };
/** Like Groq's: a LIST chunk before the sound, and no real length. */
const head = (rate = 24000) => { const b = Buffer.alloc(78); b.write('RIFF', 0); b.writeUInt32LE(0xffffffff, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('LIST', 36); b.writeUInt32LE(26, 40); b.write('data', 70); b.writeUInt32LE(0xffffffff, 74); return b; };
const full = (sec = 1) => new Response(Buffer.concat([head(), tone(sec)]));
const drain = async (s) => { const c = []; for await (const x of s) c.push(x); return Buffer.concat(c); };
function rig(answer, more = {}) {
  const kv = new Map(); const calls = []; const warned = [];
  const make = createCloudVoice({ config: {}, env: { GROQ_API_KEY: 'k' }, log: { warn: (x) => warned.push(x) }, kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) }, fetchFn: async (u, o) => { calls.push(JSON.parse(o.body).input); return answer(calls.length, o); }, toPcm: async (x) => x, ...more });
  return { make, calls, warned, kv };
}
const LONG = `${'This is the first sentence and it is made a little longer so that it passes one hundred letters easily. '}${'Here comes the second sentence which also needs quite some room to be long enough for another piece.'}`;

test('24 kHz mono -> 48 kHz stereo: same tone, and the way it is cut does not matter', () => {
  const src = tone(0.1); const a = createUpsampler(); const whole = Buffer.concat([a.push(src), a.end()]);
  const b = createUpsampler(); const parts = []; for (let i = 0; i < src.length; i += 333) parts.push(b.push(src.subarray(i, i + 333))); parts.push(b.end());
  assert.equal(whole.length, src.length * 4); assert.ok(whole.equals(Buffer.concat(parts)));
  for (let i = 100; i < 4700; i++) { const want = 8000 * Math.sin(2 * Math.PI * 1000 * i / 48000); assert.ok(Math.abs(whole.readInt16LE(i * 4) - want) < 40, `sample ${i}`); assert.equal(whole.readInt16LE(i * 4), whole.readInt16LE(i * 4 + 2)); }
});
test('wav header: found behind other chunks; unfinished and other formats are told apart', () => {
  assert.equal(wavStart(head()), 78); assert.equal(wavStart(head().subarray(0, 50)), null); assert.equal(wavStart(head(44100)), false); assert.equal(wavStart(Buffer.from('not a wav file')), false);
});
test('the voice starts while the rest is still being made', async () => {
  let c; const x = rig(() => new Response(new ReadableStream({ start(k) { c = k; c.enqueue(head()); c.enqueue(tone(0.5)); } })));
  const r = await x.make('At your service, sir.'); assert.equal(r.via, 'groq'); assert.ok(r.stream.readableLength >= 38_400);
  c.enqueue(tone(0.5)); c.close(); assert.equal((await drain(r.stream)).length, 192_000); assert.equal(r.partial, false); assert.equal(x.calls.length, 1);
});
test('up to 190 letters is one request; longer text goes piece by piece in order', async () => {
  assert.equal(pieces(`${'a'.repeat(110)}. And a short end.`).length, 1); assert.equal(pieces(LONG).length, 2);
  const x = rig(() => full()); const r = await x.make(LONG); assert.equal((await drain(r.stream)).length, 2 * 192_000); assert.deepEqual(x.calls, pieces(LONG)); assert.equal(x.kv.get('orpheus').n, 2);
});
test('429: falls back at once and leaves Groq alone until retry-after', async () => {
  let t = Date.now(); const x = rig(() => new Response('', { status: 429, headers: { 'retry-after': '20' } }), { now: () => t });
  assert.equal(await x.make('Hello.'), null); assert.equal(await x.make('Hello.'), null); assert.equal(x.calls.length, 1); t += 21_000; await x.make('Hello.'); assert.equal(x.calls.length, 2);
});
test('429 on the second piece: the first is still heard, and the answer counts as partial', async () => {
  const x = rig((n) => (n === 1 ? full() : new Response('', { status: 429 }))); const r = await x.make(LONG);
  assert.equal((await drain(r.stream)).length, 192_000); assert.equal(r.partial, true); assert.equal(x.warned.length, 1);
});
test('stopping the answer stops the download and asks for nothing more', async () => {
  let signal; const x = rig((n, o) => { signal = o.signal; return new Response(new ReadableStream({ start(k) { k.enqueue(head()); k.enqueue(tone(0.5)); } })); });
  const r = await x.make(LONG); r.stream.destroy(); await tick(); assert.equal(signal.aborted, true); assert.equal(x.calls.length, 1);
});
test('no key, no sound, day limit -> null; another format goes through ffmpeg', async () => {
  assert.equal(await rig(() => full(), { env: {} }).make('Hi there.'), null); assert.equal(await rig(() => new Response(head())).make('Hi there.'), null);
  assert.equal(await rig(() => full(), { config: { cloud_voice_per_day: 0 } }).make('Hi there.'), null);
  const r = await rig(() => new Response('mp3 mp3')).make('Hi there.'); assert.equal((await drain(r.stream)).toString(), 'mp3 mp3');
});
test('Arabic words are left out when most of the answer stays', async () => {
  assert.equal(latinOnly('Playing it, sir.'), 'Playing it, sir.'); assert.equal(latinOnly('Playing \u0639\u0645\u0631\u0648 \u062f\u064a\u0627\u0628 for you now, sir.'), 'Playing for you now, sir.'); assert.equal(latinOnly('\u062d\u0627\u0636\u0631 \u064a\u0627 \u0641\u0646\u062f\u0645 ok'), null);
  const x = rig(() => full()); assert.ok(await x.make('Playing \u0633\u0644\u064a\u062f for you now, sir.')); assert.deepEqual(x.calls, ['Playing for you now, sir.']); assert.equal(await x.make('\u062a\u0645\u0627\u0645'), null);
});
test('a spoken answer plays the stream itself, and the times are logged', async () => {
  const w = { lite: true, running: true, features: { wake: true }, async start() { return w.features; }, feed() {}, reset() {}, make: async () => null, stop() {} };
  const b = await createTestBot({ modules: [mod], env: { GROQ_API_KEY: 'k' }, config: { modules: { speech: { worker: w, fetchFn: async () => full() } } } });
  await b.voice.join(b.room, 'x'); b.bus.emit('assistant:reply', { guildId: b.guild.id, userId: b.owner.id, channelId: b.room.id, source: 'voice', text: 'At your service, sir.', via: 'llm', t: { end: Date.now() - 1500, stt: 200, llm: 700 } });
  await tick(60); const h = b.voice.calls.find((c) => c[0] === 'play')[2]; assert.equal(h.kind, 'tts'); assert.ok(h.stream.readableLength >= 38_400); h.finish(); await b.stop();
  assert.equal(speedLine({ end: 1000, stt: 200, llm: 700 }, 150, 2750), 'speed: speech to text 200 ms, answer 700 ms, first sound 150 ms, total 1750 ms after the end of speech');
});
test('stations by voice: a short answer that can be read', async () => {
  const r = await music.actions.find((a) => a.name === 'music.stations').run({}, { source: 'voice' }); assert.equal(latinOnly(r.say_en), r.say_en); assert.ok(r.say_en.length < 190); assert.match(r.say_en, /stations/);
});

test('a voice service that does not answer is given up quickly and rested, so the backup voice can speak', async () => {
  let n = 0; const kv = new Map(); const make = createCloudVoice({ config: { cloud_voice_wait_ms: 30 }, env: { GROQ_API_KEY: 'k' }, log: { warn() {} }, kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) }, fetchFn: (_u, { signal }) => { n++; return new Promise((_ok, no) => { signal.addEventListener('abort', () => no(signal.reason)); }); } });
  const t = Date.now(); assert.equal(await make('Hello there.'), null); assert.ok(Date.now() - t < 2000); assert.equal(await make('Hello again.'), null); assert.equal(n, 1);
});
