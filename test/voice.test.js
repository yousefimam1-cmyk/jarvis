import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import * as dv from '@discordjs/voice';
import { createVoice } from '../src/core/voice.js';
import { Mixer } from '../src/core/mixer.js';
import { createEncoder, createDecoder, FRAME_BYTES } from '../src/core/opus.js';
import { fakeGuild, fakeChannel, fakeMember, silent } from '../src/core/testkit.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Conn extends EventEmitter {
  constructor(cfg, auto) { super(); this.joinConfig = { ...cfg }; this.state = { status: 'signalling' }; this.rejoins = 0; this.receiver = { ssrcMap: { map: new Map(), get() {} }, decrypt() {} }; if (auto()) setImmediate(() => this.set('ready')); this.auto = auto; }
  set(status, more = {}) { const old = this.state; this.state = { status, ...more }; this.emit('stateChange', old, this.state); if (old.status !== status) this.emit(status, old, this.state); }
  rejoin(c) { this.rejoins++; if (c) Object.assign(this.joinConfig, c); if (this.state.status !== 'ready') { this.set('signalling'); if (this.auto()) setImmediate(() => this.state.status !== 'destroyed' && this.set('ready')); } return true; }
  subscribe(p) { this.player = p; } destroy() { this.set('destroyed'); }
}
function rig() {
  const guild = fakeGuild(); const me = fakeMember(guild, { name: 'Jarvis', bot: true }); guild.members.me = me;
  const client = { user: me.user, guilds: { cache: new Map([[guild.id, guild]]) } };
  const bus = new EventEmitter(); const events = []; for (const e of ['up', 'down', 'moved', 'left', 'sign-lost']) bus.on(`voice:${e}`, (x) => events.push(e + (x.reason ? `:${x.reason}` : '')));
  const conns = []; const up = { on: true }; const yes = new Set();
  const lib = { ...dv, joinVoiceChannel: (c) => { const x = new Conn(c, () => up.on); conns.push(x); return x; } };
  const attached = [];
  const voice = createVoice({ client, consent: { has: (u, k) => yes.has(`${k}:${u}`) }, bus, log: silent(), lib, receiver: { attach: (_c, h) => { attached.push(h); return () => {}; }, stats: () => ({}) }, timing: { ready: 60, kickWait: 30, base: 5, maxBackoff: 10 } });
  return { guild, me, voice, events, conns, up, yes, attached, room: fakeChannel(guild, { type: 2 }), room2: fakeChannel(guild, { type: 2 }) };
}
test('shared connection: owners, busy, move, leave', async () => {
  const r = rig(); await Promise.all([r.voice.join(r.room, 'music'), r.voice.join(r.room, 'recorder')]);
  assert.equal(r.conns.length, 1); assert.equal(r.conns[0].joinConfig.selfDeaf, true);
  await assert.rejects(r.voice.join(r.room2, 'music'), { code: 'BUSY' });
  await r.voice.join(r.room2, 'music', { move: true }); assert.equal(r.conns[0].joinConfig.channelId, r.room2.id);
  assert.equal(r.voice.leave(r.guild.id, 'music'), false); assert.ok(r.voice.current(r.guild.id));
  assert.equal(r.voice.leave(r.guild.id, 'recorder'), true); assert.equal(r.voice.current(r.guild.id), null);
  assert.deepEqual(r.events, ['up', 'moved', 'left:left']);
});
test('packets reach only listeners whose kind the person agreed to; deafened when nobody listens', async () => {
  const r = rig(); await r.voice.join(r.room, 'x'); const a = []; const b = [];
  const off = r.voice.onUserOpus(r.guild.id, (u) => a.push(u), { kind: 'record' }); r.voice.onUserOpus(r.guild.id, (u) => b.push(u), { kind: 'listen' });
  assert.equal(r.conns[0].joinConfig.selfDeaf, false); r.yes.add('listen:1');
  const h = r.attached[0]; assert.equal(h.wants('1'), true); assert.equal(h.wants('2'), false); h.onPacket('1', Buffer.alloc(1), 0, {});
  assert.deepEqual([a, b], [[], ['1']]); off(); assert.equal(r.conns[0].joinConfig.selfDeaf, false);
  assert.throws(() => r.voice.onUserOpus(r.guild.id, () => {}, { kind: 'spy' })); r.voice.stop();
});
test('network drop: rejoins for as long as it takes; kick: stays out; join that never connects fails', async () => {
  const r = rig(); await r.voice.join(r.room, 'x'); r.up.on = false; r.conns[0].set('connecting'); await sleep(500);
  assert.ok(r.conns.length > 1); assert.ok(r.voice.current(r.guild.id)); r.up.on = true; await sleep(250);
  assert.equal(r.voice.current(r.guild.id).ready, true); assert.deepEqual(r.events, ['up', 'down', 'up']);
  r.conns.at(-1).set('disconnected', { reason: 0, closeCode: 4014 }); await sleep(80);
  assert.equal(r.voice.current(r.guild.id), null); assert.equal(r.events.at(-1), 'left:kicked');
  r.up.on = false; await assert.rejects(r.voice.join(r.room, 'x'), { code: 'NOT_READY' }); assert.equal(r.voice.current(r.guild.id), null);
});
test('a moderator moves Jarvis: the channel is followed', async () => {
  const r = rig(); await r.voice.join(r.room, 'x'); r.conns[0].set('disconnected', { reason: 0, closeCode: 4014 }); setTimeout(() => { r.conns[0].set('connecting'); r.conns[0].set('ready'); }, 10);
  r.voice.handleVoiceState({}, { id: r.me.id, guild: r.guild, channelId: r.room2.id }); await sleep(80);
  assert.equal(r.voice.current(r.guild.id).channelId, r.room2.id); assert.deepEqual(r.events, ['up', 'down', 'moved', 'up']); r.voice.stop();
});
test('nickname sign: combined, restored, put back when removed, refused = error', async () => {
  const r = rig(); r.me.nickname = 'J'; const g = r.guild.id;
  await r.voice.sign(g, 'REC', true); await r.voice.sign(g, 'LISTEN', true); assert.equal(r.me.nickname, '[REC][LISTEN] J');
  r.me.nickname = 'J'; await r.voice.handleMemberUpdate(null, r.me); assert.equal(r.me.nickname, '[REC][LISTEN] J');
  r.me.failNickname = true; r.me.nickname = 'J'; await r.voice.handleMemberUpdate(null, r.me); assert.deepEqual(r.events, ['sign-lost']); r.me.failNickname = false;
  await r.voice.sign(g, 'REC', false); await r.voice.sign(g, 'LISTEN', false); assert.equal(r.me.nickname, 'J');
  r.me.failNickname = true; await assert.rejects(r.voice.sign(g, 'REC', true)); r.me.failNickname = false; r.me.nickname = '[REC] J'; await r.voice.clearSigns(); assert.equal(r.me.nickname, 'J');
});
const pcm = (value, frames) => { const b = Buffer.alloc(FRAME_BYTES * frames); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(value, i); return b; };
const run = async (m, n) => { const out = []; for (let i = 0; i < n; i++) { const f = m.frame(); out.push(f && f.readInt16LE(100)); await new Promise(setImmediate); } return out; };
test('mixer: TTS ducks the music, queues, volume, pause, end', async () => {
  const m = new Mixer(); const ends = []; const song = m.add(Readable.from([pcm(10000, 100)]), { kind: 'music' }); song.on('end', (r) => ends.push(`song ${r}`)); await sleep(5);
  assert.deepEqual(await run(m, 3), [10000, 10000, 10000]);
  const t1 = m.add(Readable.from([pcm(1000, 15)]), { kind: 'tts' }); m.add(Readable.from([pcm(500, 2)]), { kind: 'tts' }); t1.on('end', () => ends.push('t1')); await sleep(5);
  const o = await run(m, 15); assert.equal(o[14], 3000); assert.ok(o[1] < 11000);                 // 10000 * 0.2 + 1000
  const p = await run(m, 25); assert.ok(p.includes(2500)); assert.equal(p.at(-1), 10000); assert.deepEqual(ends, ['t1']);
  song.setVolume(0.5); assert.equal((await run(m, 1))[0], 5000); song.pause(); assert.equal(m.frame(), null); song.resume(); song.stop(); assert.equal(m.frame(), null); assert.deepEqual(ends, ['t1', 'song stopped']);
});
test('mixer: opus input, files through ffmpeg, broken input, replaced song', async () => {
  const m = new Mixer(); const e = createEncoder(); const pk = Array.from({ length: 10 }, () => e.encode(pcm(8000, 1))); e.close();
  m.add(Readable.from(pk), { kind: 'sfx', type: 'opus' }); await sleep(5); assert.ok((await run(m, 10)).slice(4).some((v) => Math.abs(v) > 500));
  while (m.frame()) await new Promise(setImmediate);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=440:d=1', '/tmp/jarvis-sine.mp3']);
  const h = m.add(fs.createReadStream('/tmp/jarvis-sine.mp3'), { type: 'arbitrary' }); let end; h.on('end', (r) => { end = r; }); let loud = 0;
  for (let i = 0; i < 400 && !end; i++) { const f = m.frame(); if (f?.some((b) => b)) loud++; await sleep(4); }
  assert.equal(end, 'finished'); assert.ok(loud >= 48 && loud <= 54, String(loud));
  const bad = new PassThrough(); const hb = m.add(bad); let why; hb.on('end', (r) => { why = r; }); bad.destroy(new Error('x')); await sleep(5); assert.equal(why, 'error');
  const one = m.add(new PassThrough()); let r1; one.on('end', (r) => { r1 = r; }); m.add(new PassThrough()); assert.equal(r1, 'replaced'); m.stopAll();
});
test('play() reaches the connection as Opus through the real audio player', async () => {
  const r = rig(); await r.voice.join(r.room, 'music'); const c = r.conns[0]; const sent = [];
  Object.assign(c, { prepareAudioPacket: (b) => { sent.push(Buffer.from(b)); }, dispatchAudio() {}, setSpeaking() {}, onSubscriptionRemoved() {} });
  let ended; const h = r.voice.play(r.guild.id, Readable.from([pcm(9000, 25)]), { kind: 'tts' }); h.on('end', (x) => { ended = x; });
  const sub = c.player['subscribe'](c); await sleep(1500);
  assert.equal(ended, 'finished'); assert.ok(sent.length >= 25, String(sent.length));
  const d = createDecoder(); const loud = sent.map((p) => d.decode(p)).filter((x) => Math.abs(x.readInt16LE(400)) > 500 || Math.abs(x.readInt16LE(1000)) > 500).length; d.close(); assert.ok(loud > 0); sub.unsubscribe(); r.voice.stop();
});

test('disconnected by a person in any way Discord reports it: Jarvis stays out; so does kick()', async () => {
  const r = rig(); const t = Date.now; await r.voice.join(r.room, 'x'); const n = r.conns.length;
  r.voice.handleVoiceState({ channelId: r.room.id }, { id: r.me.id, guild: r.guild, channelId: null });
  assert.ok(r.voice.current(r.guild.id), 'just opened: the event belongs to the old connection');
  Date.now = () => t() + 10_000; try { r.voice.handleVoiceState({ channelId: r.room.id }, { id: r.me.id, guild: r.guild, channelId: null }); } finally { Date.now = t; }
  assert.equal(r.voice.current(r.guild.id), null); assert.equal(r.events.at(-1), 'left:kicked'); await sleep(300); assert.equal(r.conns.length, n);
  await r.voice.join(r.room, 'x'); assert.equal(r.voice.kick(r.guild.id), true); assert.equal(r.voice.current(r.guild.id), null); assert.equal(r.voice.kick(r.guild.id), false);
});

const wired = (c) => Object.assign(c, { prepareAudioPacket() {}, dispatchAudio() {}, setSpeaking() {}, onSubscriptionRemoved() {}, subscribe(p) { this.player = p; } });
test('kick: Jarvis leaves even when a module fails while its sound ends', async () => {
  const r = rig(); await r.voice.join(r.room, 'music'); const h = r.voice.play(r.guild.id, new PassThrough(), { kind: 'music' }); h.on('end', () => { throw new Error('bug in a module'); });
  assert.equal(r.voice.kick(r.guild.id), true); assert.equal(r.conns[0].state.status, 'destroyed'); assert.equal(r.events.at(-1), 'left:kicked');
});
test('the sound goes on after the player gave up', async () => {
  const r = rig(); await r.voice.join(r.room, 'music'); const c = wired(r.conns[0]); const song = new PassThrough(); song.write(pcm(5000, 20));
  const h = r.voice.play(r.guild.id, song, { kind: 'music' }); const sub = c.player.subscribe(c); await sleep(150); const at = h.positionMs; assert.ok(at > 0);
  c.player.stop(true); song.write(pcm(5000, 60)); await sleep(700); assert.ok(h.positionMs > at + 200, `${at} -> ${h.positionMs}`); sub.unsubscribe(); r.voice.stop();
});
test('mixer: a voice that never sends anything is given up, so the next answer is heard; waiting music is not', async () => {
  const m = new Mixer(); let why; const music = m.add(new PassThrough(), { kind: 'music' }); m.add(new PassThrough(), { kind: 'tts' }).on('end', (x) => { why = x; }); m.add(Readable.from([pcm(700, 5)]), { kind: 'tts' }); await sleep(5);
  for (let i = 0; i < 602; i++) m.frame(); assert.equal(why, 'stalled'); assert.ok((await run(m, 5)).includes(700)); assert.equal(music.ended, false); m.stopAll();
});
test('join() during a long reconnect does not throw out who was already there', async () => {
  const r = rig(); await r.voice.join(r.room, 'music'); r.up.on = false; r.conns[0].set('signalling');
  await assert.rejects(r.voice.join(r.room, 'music'), { code: 'NOT_READY' }); assert.deepEqual(r.voice.current(r.guild.id).owners, ['music']);
  await assert.rejects(r.voice.join(r.room, 'new'), { code: 'NOT_READY' }); assert.deepEqual(r.voice.current(r.guild.id).owners, ['music']); r.voice.stop();
});
