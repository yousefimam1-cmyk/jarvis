import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEncoder, FRAME_BYTES, SILENCE } from '../../core/opus.js';
import { createTestBot, fakeChannel, fakeMember } from '../../core/testkit.js';
import recorder, { internals } from './index.js';
import { CallSession, cleanup, folderName, listCalls, recover, safeName } from './session.js';
import { Placer } from './placer.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rec-'));
const A = '111111111111111111'; const B = '222222222222222222'; const C = '333333333333333333';
class Fake { constructor(wall = Date.UTC(2026, 11, 26, 20)) { this.t = 5000; this.w = wall; } now() { return this.t; } wall() { return this.w; } go(ms) { this.t += ms; this.w += ms; } }

// A real talk spurt: 2 s of noise from a fresh encoder. Noise makes the position measurable to one sample.
const noise = new Float64Array(100 * 960);
for (let i = 0, r = 1, lp = 0; i < noise.length; i++) { r = (r * 16807) % 2147483647; lp += 0.3 * ((r / 2147483647 * 2 - 1) * 20000 - lp); noise[i] = lp; }
const spurt = (() => {
  const e = createEncoder(); const out = []; const pcm = Buffer.alloc(FRAME_BYTES);
  for (let k = 0; k < 100; k++) {
    for (let i = 0; i < 960; i++) { const v = Math.round(noise[k * 960 + i]); pcm.writeInt16LE(v, i * 4); pcm.writeInt16LE(v, i * 4 + 2); }
    out.push(e.encode(pcm));
  }
  e.close(); return out;
})();
/** How many samples the spurt that should start at `ms` is off, measured on the part from..to (ms inside the spurt). */
function lag(pcm, ms, from, to) {
  let best = -Infinity; let at = null;
  for (let l = -960; l <= 960; l++) { let c = 0; for (let i = from * 48; i < to * 48; i++) c += noise[i] * pcm[ms * 48 + i + l]; if (c > best) { best = c; at = l; } }
  return at;
}
const tone = spurt[5];

function decode(file) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-f', 's16le', '-'], { maxBuffer: 2 ** 30 });
  return new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1);
}
/** ms where sound starts and ends (blocks of 1 ms) */
function spans(pcm, level = 1500) {
  const out = []; let from = null; let last = -1e9;
  for (let ms = 0; ms * 48 < pcm.length; ms++) {
    let peak = 0; for (let i = ms * 48; i < Math.min(pcm.length, ms * 48 + 48); i++) peak = Math.max(peak, Math.abs(pcm[i]));
    if (peak > level) { if (from === null) from = ms; else if (ms - last > 30) { out.push([from, last + 1]); from = ms; } last = ms; }
  }
  if (from !== null) out.push([from, last + 1]);
  return out;
}
const near = (a, b, tol = 20) => assert.ok(Math.abs(a - b) <= tol, `${a} should be about ${b}`);
function talk(s, time, id, ms, { ssrc = 1, ts = { v: 1000 }, skip = () => false } = {}) {
  for (let k = 0; k < ms / 20; k++) { if (!skip(k)) s.packet(id, spurt[k % 100], time.now(), { timestamp: ts.v >>> 0, ssrc, sequence: k }); ts.v += 960; time.go(20); if (k % 50 === 0) s.tick(); }
  return ts;
}
const mk = (root, time) => new CallSession({ root, guild: 'g', channel: 'c', time });
const quiet = (s, time, ms) => { for (let t = 0; t < ms; t += 1000) { time.go(Math.min(1000, ms - t)); s.tick(); } };

test('late join, loss, leave and return: exact positions, equal lengths, no decode errors', () => {
  const root = tmp(); const time = new Fake(); const s = mk(root, time);
  s.join(A, { name: 'سليد', username: 'a' }); s.setConsent(A, 'yes');
  quiet(s, time, 1000);
  talk(s, time, A, 1000, { skip: (k) => k >= 20 && k < 30 });          // 200 ms lost at 1400
  quiet(s, time, 3000);
  s.join(B, { name: 'Mesho', username: 'b' }); s.setConsent(B, 'yes');   // late: at 5000
  talk(s, time, B, 500);
  s.leave(B, 'move'); quiet(s, time, 1500); s.join(B, { name: 'Mesho', username: 'b' });
  talk(s, time, B, 500, { ssrc: 9, ts: { v: 0xffffffff - 3000 } });      // back at 7000 with a new stream; its clock wraps
  quiet(s, time, 1510); s.stop();
  const [a, b] = s.meta.tracks.map((t) => path.join(s.dir, t.file));
  const pa = decode(a); const pb = decode(b);
  assert.equal(pa.length, 9010 * 48); assert.equal(pb.length, pa.length);
  const sa = spans(pa); const sb = spans(pb);
  assert.equal(sa.length, 2); near(sa[0][0], 1000); near(sa[0][1], 1400); near(sa[1][0], 1600, 40); near(sa[1][1], 2000);
  assert.deepEqual([lag(pa, 1000, 200, 380), lag(pa, 1000, 750, 950), lag(pb, 5000, 200, 480), lag(pb, 7000, 200, 480)], [0, 0, 0, 0]);   // exact to the sample
  assert.equal(sb.length, 2); near(sb[0][0], 5000); near(sb[1][0], 7000); near(sb[1][1], 7500);
  const j = JSON.parse(fs.readFileSync(path.join(s.dir, 'call.json')));
  assert.equal(j.ended_utc_ms - j.started_utc_ms, 9010);
  assert.deepEqual(j.tracks[1].joined_ms, [5000, 7000]); assert.deepEqual(j.tracks[1].left_ms, [5500, 9010]);
  assert.deepEqual(j.events.map((e) => e.type), ['join', 'consent', 'join', 'consent', 'move', 'reconnect']);
  assert.match(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,start_time', '-of', 'csv=p=0', a]).toString(), /^opus,48000,0?\.?0*/);
});

test('2 h of silence, then speech, stays exact', () => {
  const root = tmp(); const time = new Fake(); const s = mk(root, time);
  s.join(A, { name: 'a', username: 'a' }); s.setConsent(A, 'yes');
  quiet(s, time, 7_200_000); talk(s, time, A, 400); s.stop();
  const f = path.join(s.dir, s.meta.tracks[0].file);
  assert.equal(Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f])).toFixed(2), '7200.41');
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-af', 'atrim=start=7199', '-ac', '1', '-f', 's16le', '-'], { maxBuffer: 2 ** 30 });
  assert.equal(lag(new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1), 1000, 200, 380), 0);
  assert.ok(fs.statSync(f).size < 3e6);
});

test('consent: nothing before yes, nothing after no, delete, yes again; the asked and no people have no file', () => {
  const root = tmp(); const time = new Fake(); const s = mk(root, time);
  s.join(A, { name: 'a', username: 'a' }); s.join(B, { name: 'b', username: 'b' }); s.setConsent(B, 'no');
  const ts = talk(s, time, A, 1000); talk(s, time, B, 200);
  assert.deepEqual(fs.readdirSync(s.dir), ['call.json']);
  s.setConsent(A, 'yes'); talk(s, time, A, 1000, { ts });                // 1200..2200
  s.setConsent(A, 'no'); talk(s, time, A, 1000, { ts });                 // silent
  s.setConsent(A, 'yes'); talk(s, time, A, 500, { ts });                 // 3200..3700
  const f = path.join(s.dir, s.meta.tracks[0].file);
  s.tick(true);
  assert.equal(s.deleteTrack(A), true); assert.equal(fs.existsSync(f), false);
  assert.equal(s.meta.tracks[0].consent, 'no');
  s.setConsent(A, 'yes'); talk(s, time, A, 300, { ts }); s.stop();       // 3700..4000, older sound is gone
  const sp = spans(decode(f)); assert.equal(sp.length, 1); near(sp[0][0], 3700);
});
test('consent flips keep the timeline', () => {
  const time = new Fake(); const s = mk(tmp(), time); s.join(A, { name: 'a', username: 'a' });
  const ts = talk(s, time, A, 1000); s.setConsent(A, 'yes'); talk(s, time, A, 1000, { ts }); s.setConsent(A, 'no'); talk(s, time, A, 1000, { ts }); s.setConsent(A, 'yes'); talk(s, time, A, 500, { ts }); s.stop();
  const sp = spans(decode(path.join(s.dir, s.meta.tracks[0].file)));
  assert.equal(sp.length, 2); near(sp[0][0], 1000); near(sp[0][1], 2000); near(sp[1][0], 3000);
});

test('network jitter does not move sound; a stopped sender clock does not either; drift is followed', () => {
  const p = new Placer(); const T = Buffer.from([0xfc, 1, 2, 3]);
  let ts = 0; const pos = [];
  for (let k = 0; k < 100; k++) { pos.push(p.place(T, k * 960 + [0, 1500, 300, 2500][k % 4] + (k >= 50 && k < 60 ? (60 - k) * 960 : 0), { timestamp: ts, ssrc: 1 })); ts += 960; }
  assert.ok(pos.every((x, k) => x === k * 960));
  p.place(SILENCE, 100 * 960, { timestamp: ts, ssrc: 1 }); ts += 960;
  assert.equal(p.place(T, 480000, { timestamp: ts, ssrc: 1 }), 480000);  // clock stood still during the pause
  const q = new Placer(); let last;                                       // sender 100 ppm slow for 1 h without a pause
  for (let k = 0; k < 180000; k++) last = q.place(T, k * 960 * 1.0001, { timestamp: (k * 960) >>> 0, ssrc: 1 });
  assert.ok(Math.abs(last - 180000 * 960 * 1.0001) < 48 * 65);
});

test('killed in the middle: file plays, repair closes the recording', async () => {
  const root = tmp();
  const code = `import {CallSession} from ${JSON.stringify(new URL('./session.js', import.meta.url).href)};
    const s=new CallSession({root:${JSON.stringify(root)},guild:'g',channel:'c'}); s.join('${A}',{name:'a',username:'a'}); s.setConsent('${A}','yes');
    const p=Buffer.from('${tone.toString('hex')}','hex'); let n=0; setInterval(()=>{s.packet('${A}',p,performance.now(),{timestamp:n*960,ssrc:1});n++},20); setInterval(()=>s.tick(true),300);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code]);
  await new Promise((r) => setTimeout(r, 4500)); child.kill('SIGKILL'); await new Promise((r) => child.on('exit', r));
  const c = listCalls(root)[0]; const f = path.join(c.dir, c.meta.tracks[0].file);
  assert.equal(c.meta.ended_utc_ms, null);
  assert.ok(decode(f).length > 48000);
  fs.appendFileSync(f, Buffer.concat([fs.readFileSync(f).subarray(0, 40), Buffer.alloc(4096)]));  // torn page and zeros after a power cut
  const size = fs.statSync(f).size;
  assert.equal(recover(root).length, 1);
  assert.equal(fs.statSync(f).size, size - 4136);
  const m = listCalls(root)[0].meta;
  near(m.ended_utc_ms - m.started_utc_ms, decode(f).length / 48, 2); assert.equal(m.tracks[0].left_ms.length, 1);
  assert.equal(recover(root).length, 0);
});

test('computer clock changes and the repeated hour of daylight saving', () => {
  const root = tmp(); const time = new Fake(); const s = mk(root, time);
  s.join(A, { name: 'a', username: 'a' }); s.setConsent(A, 'yes'); quiet(s, time, 1000);
  time.w -= 3_600_000; talk(s, time, A, 200); time.w += 7_200_000; quiet(s, time, 800); s.stop();
  assert.equal(s.meta.ended_utc_ms - s.meta.started_utc_ms, 2000);
  near(spans(decode(path.join(s.dir, s.meta.tracks[0].file)))[0][0], 1000);
  const old = process.env.TZ; process.env.TZ = 'Africa/Cairo';            // 29 Oct 2026, 00:00 -> 23:00: the hour 23 happens twice
  const t1 = new Fake(Date.UTC(2026, 9, 29, 20, 30)); const t2 = new Fake(Date.UTC(2026, 9, 29, 21, 30));
  assert.equal(folderName(new Date(t1.w)), folderName(new Date(t2.w)));
  const x = mk(root, t1); const y = mk(root, t2); assert.notEqual(x.dir, y.dir); x.stop(); y.stop();
  if (old === undefined) delete process.env.TZ; else process.env.TZ = old;
});

test('file names, age limit, size limit', () => {
  assert.equal(safeName('../../a:b*?\u202E  c. '), 'ab c'); assert.equal(safeName('CON'), 'userCON'); assert.equal(safeName('..'), 'user'); assert.equal(safeName('ميشو'), 'ميشو');
  const root = tmp(); const day = 86_400_000; const now = Date.UTC(2026, 11, 26);
  for (const d of [20, 10, 5, 1]) { const t = new Fake(now - d * day); const s = mk(root, t); fs.writeFileSync(path.join(s.dir, 'x.ogg'), Buffer.alloc(1000)); s.stop(); }
  fs.mkdirSync(path.join(root, 'my own folder'));
  assert.equal(cleanup(root, { keepDays: 14, maxBytes: 0, now }).length, 1);
  assert.equal(cleanup(root, { keepDays: 14, maxBytes: 3000, now }).length, 1);
  assert.equal(listCalls(root).length, 2); assert.ok(fs.existsSync(path.join(root, 'my own folder')));
});

test('3 h, 6 people: memory stays flat', { timeout: 110_000 }, () => {
  const time = new Fake(); const s = mk(tmp(), time);
  const ids = [A, B, C, '4'.repeat(18), '5'.repeat(18), '6'.repeat(18)];
  for (const id of ids) { s.join(id, { name: 'n', username: 'n' }); s.setConsent(id, 'yes'); }
  const marks = []; let k = 0;
  for (let sec = 0; sec < 10800; sec++) {
    for (let f = 0; f < 50; f++, k++) { for (let u = 0; u < 6; u++) if ((sec + u * 7) % 30 < 12) s.packet(ids[u], tone, time.now(), { timestamp: (k * 960) >>> 0, ssrc: u, sequence: k & 0xffff }); time.go(20); }
    s.tick(sec % 1800 === 0);
    if (sec % 1800 === 1799) { globalThis.gc?.(); const m = process.memoryUsage(); marks.push((m.heapUsed + m.external) / 1e6); }
  }
  s.stop();
  console.log('MB after each half hour:', marks.map((x) => x.toFixed(1)).join(' '));
  assert.ok(marks.at(-1) - marks[0] < 25, marks.join());
  const d = s.meta.tracks.map((t) => execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(s.dir, t.file)]).toString().trim());
  assert.equal(new Set(d).size, 1); assert.ok(Math.abs(Number(d[0]) - 10800) < 0.02, d[0]);
});

// ---------- with fake Discord ----------
async function bot(cfg = {}) {
  const data = tmp(); const time = new Fake();
  const b = await createTestBot({ modules: [recorder], config: { data_dir: data, modules: { recorder: { _time: time, ...cfg } } } });
  b.time = time; b.rec = () => b.ctx[internals.S].recs.get(b.guild.id);
  b.move = async (m, ch) => { const before = { id: m.id, guild: b.guild, member: m, channelId: m.voice.channelId }; m.voice.channelId = ch?.id ?? null; await b.event('voiceStateUpdate', before, m.voice); await new Promise((r) => setTimeout(r, 5)); };
  b.say = (m, n = 10) => { for (let k = 0; k < n; k++) { b.voice.speak(m.id, tone, time.now(), { timestamp: k * 960, ssrc: 1, sequence: k }); time.go(20); } };
  return b;
}
test('bot: who may record, sign, notice, consent by button, late joiner, delete, stop', async () => {
  const b = await bot({ allow_user_ids: [] });
  b.owner.voice.channelId = b.room.id; b.member.voice.channelId = b.room.id;
  assert.match((await b.slash('record', {}, b.member)).text, /لصاحب السيرفر/);
  assert.match((await b.slash('record', {}, b.owner)).text, /بدأ التسجيل/);
  assert.ok(b.voice.signs.has('REC'));
  const notice = b.room.sent[0];
  assert.match(notice.content, /موافق/); assert.match(notice.content, /Yes/); assert.deepEqual(notice.components[0].components.map((c) => c.data.custom_id), ['core:consent:record:yes', 'core:consent:record:no']);
  const dir = b.rec().session.dir; const ogg = () => fs.readdirSync(dir).filter((f) => f.endsWith('.ogg'));
  b.say(b.member); assert.equal(ogg().length, 0);
  await b.button('core:consent:record:yes', b.member); b.say(b.member); assert.equal(ogg().length, 1);
  assert.match((await b.slash('record', {}, b.owner)).text, /أصلاً/);
  const late = fakeMember(b.guild, { name: 'Late' });
  await b.move(late, b.room);
  assert.deepEqual(b.room.sent.at(-1).allowedMentions.users, [late.id]);
  const known = fakeMember(b.guild, { name: 'Known' }); b.consent.set(known.id, 'record', true);
  b.room.failSend = true; await b.move(known, b.room); b.say(known); assert.equal(ogg().length, 1);   // message failed: not recorded yet
  b.room.failSend = false; for (let i = 0; i < 15; i++) internals.tick(b.ctx, b.rec()); await new Promise((r) => setTimeout(r, 5));
  assert.match(b.room.sent.at(-1).content, /Known/); b.say(known); assert.equal(ogg().length, 2);
  const no = await b.button('core:consent:record:no', b.member);
  const del = no.replies[0].components[0].components[0].data.custom_id;
  assert.match((await b.button(del, late)).text, /مفيش صوت/); assert.equal(ogg().length, 2);   // nobody can delete another person's track
  await b.button(del, b.member); assert.equal(ogg().length, 1);
  assert.match((await b.slash('stoprec', {}, b.owner)).text, /وقف/);
  assert.equal(b.voice.signs.size, 0); assert.equal(b.voice.current(b.guild.id), null);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'call.json')));
  assert.deepEqual(Object.fromEntries(j.tracks.map((t) => [t.name, t.consent])), { Slade: 'asked', Mesho: 'no', Late: 'asked', Known: 'yes' });
  await b.slash('forgetme', {}, known); assert.equal(ogg().length, 0);
  assert.ok(!fs.readFileSync(path.join(dir, 'call.json'), 'utf8').includes(known.id));
  await b.stop();
});
test('bot: no nickname or no message means no recording', async () => {
  for (const [k, re] of [['sign', /REC/], ['send', /رسالة/], ['join', /أدخل/]]) {
    const b = await bot(); b.owner.voice.channelId = b.room.id;
    if (k === 'sign') b.voice.failSign = true; if (k === 'send') b.room.failSend = true; if (k === 'join') b.voice.failJoin = true;
    assert.match((await b.slash('record', {}, b.owner)).text, re);
    assert.equal(b.rec(), undefined); assert.equal(b.voice.current(b.guild.id), null); assert.equal(b.voice.signs.size, 0);
    assert.deepEqual(fs.readdirSync(b.ctx[internals.S].root), []);
    await b.stop();
  }
});
test('bot: network drop, move, kick', async () => {
  const b = await bot(); b.owner.voice.channelId = b.room.id; b.member.voice.channelId = b.room.id;
  await b.slash('record'); const { dir } = b.rec().session; const g = b.guild.id;
  b.bus.emit('voice:down', { guildId: g }); b.time.go(4000); b.member.voice.channelId = null; b.bus.emit('voice:up', { guildId: g });
  const room2 = fakeChannel(b.guild, { name: 'Room 2', type: 2 }); const other = fakeMember(b.guild, { name: 'Other', voiceChannel: room2 });
  b.bus.emit('voice:moved', { guildId: g, from: b.room.id, to: room2.id }); await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(room2.sent[0].allowedMentions.users, [other.id]);
  b.bus.emit('voice:left', { guildId: g, reason: 'kicked' }); await new Promise((r) => setTimeout(r, 5));
  assert.equal(b.rec(), undefined);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'call.json')));
  assert.deepEqual(j.events.map((e) => e.type), ['join', 'join', 'gap', 'reconnect', 'leave', 'move', 'move', 'join']);
  assert.ok(j.ended_utc_ms); await b.stop();
});
test('bot: automatic mode starts with the owner and stops after they leave', async () => {
  const b = await bot(); b.ctx.config.auto = { ...b.ctx.config.auto, enabled: true, channel_id: b.room.id };
  await b.move(b.member, b.room); assert.equal(b.rec(), undefined);
  await b.move(b.owner, b.room); assert.ok(b.rec());
  await b.move(b.owner, null); b.time.go(10_000); internals.tick(b.ctx, b.rec()); assert.ok(b.rec());
  await b.move(b.owner, b.room); b.time.go(30_000); internals.tick(b.ctx, b.rec()); assert.ok(b.rec());     // a short drop does not end it
  await b.move(b.owner, null); b.time.go(21_000); internals.tick(b.ctx, b.rec()); await new Promise((r) => setTimeout(r, 5)); assert.equal(b.rec(), undefined);
  await b.stop();
});
test('disk error stops the recording instead of the bot', async () => {
  const b = await bot(); b.owner.voice.channelId = b.room.id; b.consent.set(b.owner.id, 'record', true);
  await b.slash('record'); const r = b.rec();
  r.session.people.get(b.owner.id).ogg.io = { ...fs, writeSync() { const e = new Error('ENOSPC'); e.code = 'ENOSPC'; throw e; } };
  b.say(b.owner, 100); r.session.tick(); await new Promise((x) => setTimeout(x, 20));
  assert.equal(b.rec(), undefined); assert.match(b.room.sent.at(-1).content, /disk is full/); await b.stop();
});
