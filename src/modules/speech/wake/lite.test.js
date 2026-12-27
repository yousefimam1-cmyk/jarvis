import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createTestBot, silent } from '../../../core/testkit.js';
import { createEncoder, createDecoder } from '../../../core/opus.js';
import speech from '../index.js';
import assistant from '../../assistant/index.js';
import music from '../../music/index.js';
import watch from '../../watch/index.js';
import { allKeywords, createWakeLite, useWakeLite, sttPrompt, PROMPT } from './lite.js';
import { createLevel } from './level.js';

const tick = (ms = 30) => new Promise((r) => { setTimeout(r, ms); });
/** Stands in for the wake word thread: remembers what it was given. */
function fakeThread() {
  const t = new EventEmitter(); t.got = []; t.unref = () => {}; t.terminate = () => {};
  t.postMessage = (m) => t.got.push(m);
  setImmediate(() => t.emit('message', { ev: 'ready' }));
  return t;
}
const engine = (o = {}) => { const box = {}; const w = createWakeLite({ dataDir: '/x', config: {}, log: silent(), find: () => '/x', spawn: () => (box.t = fakeThread()), ...o }); return { w, box }; };
const groqFetch = (text, sent) => async (url, init) => { sent.push({ url: String(url), body: init.body }); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ text }) }; };
const packet = () => { const e = createEncoder(); const p = e.encode(Buffer.alloc(3840)); e.close(); return p; };

test('more than four Opus coders can be open at once', () => {
  const p = packet(); const all = Array.from({ length: 16 }, createDecoder);
  for (let n = 0; n < 5; n++) for (const d of all) assert.equal(d.decode(p).length, 3840);
  all.forEach((d) => d.close());
});

test('a late answer of the wake word after a reset is ignored', async () => {
  const hits = []; const { w, box } = engine({ onWake: (k) => hits.push(k) }); await w.start();
  w.feed('g:u', Buffer.alloc(320)); w.reset('g:u'); box.t.emit('message', { ev: 'wake', key: 'g:u', gen: 0 }); assert.deepEqual(hits, []);
  box.t.emit('message', { ev: 'wake', key: 'g:u', gen: 1 }); assert.deepEqual(hits, ['g:u']); w.stop();
});

test('the name is listened for in many spellings; everyday look-alikes are left out or strict', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kws-'));
  fs.writeFileSync(path.join(dir, 'tokens.txt'), ['\u2581', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', "'"].map((x, i) => `${x} ${i}`).join('\n'));
  const all = allKeywords(dir), by = new Map(all.map((k) => [k[0], k]));
  for (const w of ['JARVIS', 'JARVES', 'JARVEES', 'GARVIS', 'GARFIS', 'CHARVIS', 'SHARVIS', 'YARVIS', 'DARVIS', 'JERVIS', 'JARFIS', 'JARBIS', 'SORTOFTHIS', 'YARDOFTHIS', 'OUTOFUS', 'JAWTHIS']) assert.ok(by.has(w), w);
  for (const w of ['GAVES', 'ARVICE', 'HARVES', 'FORTHIS']) assert.ok(!by.has(w), w);
  assert.equal(by.get('DARVIS').length, 2); assert.ok(by.get('OUTOFTHIS')[3] > 0.1 && by.get('DAVIS')[3] > 0.1);
  assert.equal(new Set(all.map((k) => k[1])).size, all.length); assert.ok(all.length < 900); fs.rmSync(dir, { recursive: true });
});

test('a quiet voice is lifted, a clipping one lowered, silence stays silence', () => {
  const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length), tone = (a) => Float32Array.from({ length: 2560 }, (_, i) => a * Math.sin(i / 5));
  assert.ok(Math.abs(rms(createLevel()(tone(0.01))) - 0.1) < 0.01); assert.ok(rms(createLevel()(tone(0.8))) < 0.2);
  assert.equal(rms(createLevel()(new Float32Array(2560))), 0);
  const level = createLevel(); level(tone(0.5)); assert.ok(rms(level(tone(0.005))) < 0.01);   // right after a loud word nothing is pumped up
});

test('missing model files say so', async () => { await assert.rejects(engine({ find: () => null }).w.start(), /wake word files/); });

test('speech on the small server is only the prepared lines', async () => {
  const { w } = engine({ lines: { make: async (t) => (t === 'ok' ? { pcm: Buffer.alloc(4), partial: false } : null) } });
  assert.ok(await w.make('ok')); assert.equal(await w.make('anything else'), null); await assert.rejects(w.tts({ text: 'x' }), /no local voice/);
});

test('small-server settings: cloud speech, 8 seconds at most, language detected, hint words sent', async () => {
  const sent = []; const config = { max_seconds: 12, cache_mb: 200, fetchFn: groqFetch('', sent) };
  useWakeLite({ config, appConfig: { modules: {} }, log: silent() }, { dataDir: '/x', find: () => '/x', glossary: async () => ({ WHISPER_PROMPT: 'clutch ace' }) });
  assert.equal(config.stt, 'groq'); assert.equal(config.cloud_audio, true); assert.equal(config.max_seconds, 8);
  const body = new FormData(); body.set('language', 'ar'); body.set('prompt', 'x');
  await config.fetchFn('https://api.groq.com/openai/v1/audio/transcriptions', { body });
  assert.equal(body.get('language'), null); assert.equal(body.get('prompt'), 'clutch ace');
  const name = new FormData(); name.set('prompt', 'Jarvis.'); await config.fetchFn('https://api.groq.com/openai/v1/audio/transcriptions', { body: name }); assert.equal(name.get('prompt'), 'Jarvis.', 'the name check keeps its own hint');
  assert.equal(await sttPrompt(async () => { throw new Error('none'); }), PROMPT);
  const off = { max_seconds: 8, cache_mb: 50 }; useWakeLite({ config: off, appConfig: { modules: { speech: { cloud_audio: false } } }, log: silent() }, { dataDir: '/x' });
  assert.equal(off.cloud_audio, false);
});

async function bot({ env = { GROQ_API_KEY: 'test' }, heard = 'Hey Jarvis, play Playboy Carti' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-')); const sent = []; let box; const worker = ({ onWake }) => { const e = engine({ onWake }); box = e.box; return e.w; };
  const b = await createTestBot({ modules: [speech, assistant, music, watch], env, config: { data_dir: dir, modules: { music: { scan_minutes: 0 }, speech: { worker, stt: 'groq', cloud_audio: true, gap_ms: 60, fetchFn: groqFetch(heard, sent), toPcm: async (x) => x, effect: 'none' } } } });
  b.sent = sent; b.box = () => box.t;  b.room.createInvite = async () => ({ code: 'abc' });
  for (const m of [b.owner, b.member]) m.voice.channelId = b.room.id;
  return b;
}
const say = (b, who, n = 100) => { const p = packet(); for (let i = 0; i < n; i++) b.voice.speak(who, p); };
const fed = (b) => b.box().got.filter((m) => m.op === 'feed');

test('/listen without GROQ_API_KEY says what is missing and does not join', async () => {
  const b = await bot({ env: {} }); const i = await b.slash('listen', { on: true });
  assert.match(i.text, /GROQ_API_KEY/); assert.equal(b.voice.current(b.guild.id), null); await b.stop();
});

test('"Jarvis, play X" by voice: nothing leaves before the wake word, and a song that is not there gets the Watch Together card', async () => {
  const b = await bot(); await b.slash('listen', { on: true });
  say(b, b.member.id); assert.equal(fed(b).length, 0);                                  // no consent: not even decoded
  b.consent.set(b.member.id, 'listen', true); say(b, b.member.id); await tick(800);
  assert.ok(fed(b).length > 0); assert.equal(b.sent.length, 0);                         // talk without "Jarvis" is never sent
  const cards = () => b.room.sent.filter((m) => m.components?.length).length; const before = cards();
  say(b, b.member.id); const { key, gen } = fed(b).at(-1); b.box().emit('message', { ev: 'wake', key, gen }); say(b, b.member.id);
  for (let n = 0; n < 200 && cards() === before; n++) await tick(50);
  assert.equal(b.sent.filter((x) => x.url.includes('/transcriptions')).length, 1); // the spoken answer is a request of its own assert.ok(b.sent[0].body.get('file').size <= 44 + 8 * 32000);
  assert.equal(cards(), before + 1);
  await b.stop();
});
