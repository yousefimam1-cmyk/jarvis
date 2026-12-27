import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { clauses, codepoints, createLocalVoice, wavOf } from './localvoice.js';
import { allKeywords, KEYWORDS, spell, toKeyword } from './wake/lite.js';
import { dropName } from './index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-')); fs.writeFileSync(path.join(dir, 'tokens.txt'), 'a 1');
test('text becomes clauses with their marks, then sounds', () => {
  const l = clauses('Yes, sir? It is on.'); assert.deepEqual(l.map((x) => x.text + '|' + x.mark), ['Yes|,', 'sir|?', 'It is on|.']);
  assert.equal(String.fromCodePoint(...codepoints(['a', 'b', 'c'], l)), 'a, b? c.'); assert.equal(clauses('...').length, 0);
  assert.equal(wavOf(new Float32Array([0, 1, -1]), 22050).length, 50);
});
test('the local voice: one thread, answers in order, null when it fails or cannot read the text', async () => {
  let threads = 0; const spawn = () => { threads++; const t = new EventEmitter(); t.unref = () => {}; t.terminate = async () => {}; t.postMessage = (m) => setImmediate(() => t.emit('message', m.points.length > 90 ? { id: m.id, error: 'broken' } : { id: m.id, samples: new Float32Array(10), rate: 22050 })); return t; };
  const v = createLocalVoice({ dir, spawn, sounds: async (l) => l.map((x) => x.text), toPcm: async (b) => b, log: { warn() {} } });
  const [a, b] = await Promise.all([v('Hello there.'), v('Good evening.')]); assert.equal(a.via, 'local'); assert.ok(b.pcm.length > 44); assert.equal(threads, 1);
  assert.equal(await v('x'.repeat(120)), null); assert.equal(await v('مرحبا'), null);
  assert.equal(createLocalVoice({ dir: path.join(dir, 'none') }), null);
});
test('names heard in other accents: spelled in the pieces of the model, removed from the command', () => {
  assert.equal(spell('GARVIS', new Set(['▁GA', 'R', 'VI', 'V', 'I', 'S'])), '▁GA R VI S'); assert.equal(spell('GARVIS', new Set(['▁GA'])), null);
  assert.deepEqual(allKeywords('/nowhere'), KEYWORDS);
  for (const n of ['Garvis', 'Jarfees', 'Charvis', 'Garfis']) assert.equal(dropName(n + ', play some music').toLowerCase(), 'play some music', n);
});

test('/teach: what the model wrote becomes a safe keyword; examples do not start commands', async () => {
  const k = (s) => toKeyword(s.split(' ').map((x) => x.replace('_', '\u2581')));
  assert.equal(k('_A _JO FF I E CE'), '\u2581JO FF I E CE'); assert.equal(k('_HEY _GA R VI CE'), '\u2581GA R VI CE'); assert.equal(k('_SHA LL _LE VI ES'), '\u2581SHA LL \u2581LE VI ES');
  for (const x of ['_A', '_JO B', '_I _WANT _TO _PLAY _SOME _MUSIC', '_THIS _IS _A _DOG']) assert.equal(k(x), null, x); assert.equal(toKeyword(null), null);
  assert.equal(toKeyword([' DA', 'UGHT', 'ER', 'VI', 'E']), '\u2581DA UGHT ER VI E', 'the engine writes a space where the word begins');
  assert.equal(spell('JAW THIS', new Set(['\u2581JA', 'W', '\u2581THIS'])), '\u2581JA W \u2581THIS');
  const { createListener } = await import('./listener.js'); const got = [], cmd = []; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const L = createListener({ gapMs: 30, graceMs: 30, feed() {}, reset() {}, onCommand: () => cmd.push(1), decoder: () => ({ decode: () => Buffer.alloc(3840), close() {} }) });
  const say = (n) => { for (let i = 0; i < n; i++) L.packet('u', Buffer.alloc(3)); };
  L.teach('u', (b) => got.push(b.length)); say(30); L.wake('u', 4000); await wait(100); say(5); await wait(100); assert.deepEqual([got.length, cmd.length], [1, 0]);
  L.teach('u', null); say(60); await wait(100); assert.equal(got.length, 1); L.stop();
});
