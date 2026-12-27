import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as dv from '@discordjs/voice';
import { DaveLab, Rtp } from './dave-lab.js';
import { createReceiver, isDaveFrame } from '../src/core/voice-receive/index.js';
import { SILENCE } from '../src/core/opus.js';

const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333'; const BOT = '999999999999999999';
// The library's own VoiceConnection (receiver, decryption) and its own DAVE class, connected to a fake socket.
let conns = 0;
function rig({ wants = () => true, lab = new DaveLab() } = {}) {
  let methods;
  const conn = dv.joinVoiceChannel({ guildId: String(++conns), channelId: lab.channelId, group: 'test', selfDeaf: false, adapterCreator: (m) => { methods = m; return { sendPayload: () => true, destroy() {} }; } });
  const time = { t: 100_000 }; const got = []; let stuck = 0;
  const rx = createReceiver({ now: () => time.t });
  rx.attach(conn, { wants, onPacket: (u, p, t, m) => got.push({ u, p: Buffer.from(p), t, m }), onStuck: () => { stuck++; } });
  const rtp = new Rtp();
  const dave = Object.assign(new EventEmitter(), { protocolVersion: 1, lastTransitionId: 0, pendingTransitions: new Map(), reinitializing: false, session: null, recovered: [],
    recoverFromInvalidTransition(id) { this.recovered.push(id); this.onRecover?.(); } });
  conn._state = { ...conn._state, status: 'ready', networking: Object.assign(new EventEmitter(), { state: { code: 4, dave }, destroy() {} }) };
  conn.receiver.connectionData = { encryptionMode: 'aead_aes256_gcm_rtpsize', nonceBuffer: Buffer.alloc(12), secretKey: rtp.key };
  const streams = new Map(); let next = 100;
  const speaking = (u) => { const s = { ssrc: next++, seq: 65530, ts: 0xffffff00 }; streams.set(u, s); return s; };
  const send = (u, payload, o = {}) => { const s = streams.get(u) ?? speaking(u); s.seq++; s.ts += 960; time.t += 20; conn.receiver.onUdpMessage(rtp.packet({ ssrc: s.ssrc, seq: s.seq, ts: s.ts, payload, ...o })); };
  const know = (u) => { const s = streams.get(u) ?? speaking(u); conn.receiver.onWsPacket({ op: 5, d: { user_id: u, ssrc: s.ssrc, speaking: 1 } }); };
  return { conn, rx, dave, lab, got, time, send, know, streams, methods, get stuck() { return stuck; } };
}
const voice = (n) => Buffer.concat([Buffer.from([0xfc]), Buffer.from(Array.from({ length: 40 }, (_, i) => (n * 7 + i) & 255))]);

test('real DAVE: join an occupied channel, late joiner changes the keys, extensions, padding, silence', () => {
  const r = rig(); const a = r.lab.first(A); r.dave.session = r.lab.join(BOT); r.know(A);
  for (let i = 0; i < 20; i++) r.send(A, a.encryptOpus(voice(i)), { ext: i % 2 === 1, padding: i % 3 ? 0 : 7 });
  assert.equal(r.got.length, 20); assert.ok(r.got.every((g, i) => g.u === A && g.p.equals(voice(i))));
  const c = r.lab.join(C); r.dave.lastTransitionId = 5; r.know(C);
  for (let i = 0; i < 10; i++) { r.send(A, a.encryptOpus(voice(i))); r.send(C, c.encryptOpus(voice(i + 50))); }
  r.send(C, SILENCE);
  assert.equal(r.got.length, 41); assert.ok(r.got.at(-1).p.equals(SILENCE)); assert.ok(r.got.at(-2).p.equals(voice(59)));
  assert.deepEqual(r.rx.stats().users[C], { packets: 11, failed: 0, lostInTransit: 0, plain: 0 }); assert.equal(r.rx.stats().recoveries, 0);
  r.conn.destroy();
});
test('no consent: not even decrypted, not counted', () => {
  let ok = false; const r = rig({ wants: () => ok }); const a = r.lab.first(A); r.dave.session = r.lab.join(BOT); r.know(A);
  let opened = 0; const s = r.dave.session; r.dave.session = new Proxy(s, { get: (o, k) => (k === 'decrypt' ? (...x) => { opened++; return o.decrypt(...x); } : typeof o[k] === 'function' ? o[k].bind(o) : o[k]) });
  r.send(A, a.encryptOpus(voice(1))); assert.equal(opened, 0); assert.deepEqual(r.rx.stats().users, {});
  ok = true; r.send(A, a.encryptOpus(voice(1))); assert.equal(r.got.length, 1); r.conn.destroy();
});
test('discord.js #11653: wrong keys after transition 0 recover, and a hopeless case asks for a reconnect', () => {
  const r = rig(); const a = r.lab.first(A); r.dave.session = r.lab.join(BOT); r.know(A);
  const other = new DaveLab(); const wrong = other.first(A); other.join(BOT);      // the sender uses keys the bot does not have
  r.dave.onRecover = () => { r.recoveredAt ??= r.got.length; };
  for (let i = 0; i < 50; i++) r.send(A, wrong.encryptOpus(voice(i)));
  assert.equal(r.got.length, 0); assert.deepEqual(r.dave.recovered, [0]);           // asked for new keys although the id is 0
  for (let i = 0; i < 5; i++) r.send(A, a.encryptOpus(voice(i)));                   // keys fit again: sound continues
  assert.equal(r.got.length, 5); assert.equal(r.stuck, 0);
  r.know(B); const wrongB = other.join(B);
  for (let i = 0; i < 3000; i++) { r.send(B, wrongB.encryptOpus(voice(i))); }
  assert.ok(r.dave.recovered.length >= 3); assert.ok(r.stuck >= 1);                 // still nothing after 3 tries: full reconnect
  r.conn.destroy();
});
test('unencrypted sound is taken only right after a key change; encrypted sound without keys never leaks through', () => {
  const r = rig(); const a = r.lab.first(A); r.dave.session = r.lab.join(BOT); r.know(A);
  r.send(A, voice(1)); assert.equal(r.got.length, 1); assert.equal(r.rx.stats().users[A].plain, 1);
  r.time.t += 20_000; r.send(A, voice(2)); assert.equal(r.got.length, 1);
  const enc = a.encryptOpus(voice(3)); assert.ok(isDaveFrame(enc));
  r.dave.session = null; r.send(A, enc); assert.equal(r.got.length, 1);
  r.dave.protocolVersion = 0; r.send(A, enc); assert.equal(r.got.length, 1); r.send(A, voice(4)); assert.equal(r.got.length, 2);
  r.conn.destroy();
});
test('unknown stream id: the key proves who it is, only for people with consent', () => {
  const r = rig({ wants: (u) => u === A }); const a = r.lab.first(A); const c = r.lab.join(C); r.dave.session = r.lab.join(BOT);
  r.send(C, c.encryptOpus(voice(9))); assert.equal(r.got.length, 0);
  r.time.t += 500; r.send(A, a.encryptOpus(voice(1))); r.send(A, a.encryptOpus(voice(2)));
  assert.deepEqual(r.got.map((g) => g.u), [A, A]); r.conn.destroy();
});
test('lost packets are counted; garbage and foreign packets do nothing', () => {
  const r = rig(); const a = r.lab.first(A); r.dave.session = r.lab.join(BOT); r.know(A);
  r.send(A, a.encryptOpus(voice(1))); r.streams.get(A).seq += 3; r.send(A, a.encryptOpus(voice(2)));
  assert.equal(r.rx.stats().users[A].lostInTransit, 3);
  const bad = new Rtp().packet({ ssrc: r.streams.get(A).ssrc, seq: 1, ts: 1, payload: voice(1) });
  r.conn.receiver.onUdpMessage(bad); r.conn.receiver.onUdpMessage(Buffer.alloc(5)); r.conn.receiver.onUdpMessage(Buffer.alloc(60)); assert.equal(r.got.length, 2); r.conn.destroy();
});
test('#11581: server update before state update still connects', () => {
  const r = rig(); r.conn._state = { status: 'signalling', adapter: r.conn._state.adapter }; let n = 0; r.conn.configureNetworking = () => { n++; };
  r.conn.packets.server = { endpoint: 'x' }; r.methods.onVoiceStateUpdate({ channel_id: '1', session_id: 's', user_id: BOT }); assert.equal(n, 1); r.conn.destroy();
});
