import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { createTestBot, fakeMember } from '../../core/testkit.js';
import mod, { deps, find, panelView } from './index.js';
import { probe } from '../music/lib/audio.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'js-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const wav = path.join(tmp, 'a.wav');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=20', wav]);
const url = 'https://cdn.discordapp.com/attachments/1/2/a.wav';
async function setup(config = {}) {
  deps.open = async () => ({ res: fs.createReadStream(wav) });
  deps.openPcm = () => ({ stream: Readable.from([]), kill() {} });
  const b = await createTestBot({ modules: [mod], config: { data_dir: fs.mkdtempSync(path.join(tmp, 'd-')), modules: { soundboard: config } } });
  for (const m of [b.owner, b.member]) m.voice.channelId = b.room.id;
  b.add = (name, more = {}, by = b.member) => b.slash('sound', { _sub: 'add', file: { url, name: 'a.wav', size: 1000 }, name, ...more }, by);
  return b;
}
const plays = (b) => b.voice.calls.filter((c) => c[0] === 'play').length;

test('add with trim, find in Arabic and Franco, tags, limits', async () => {
  const b = await setup();
  assert.match((await b.add('يا نهار أبيض', { from: '0:02', to: '0:04', tags: 'ضحك, ميشو', emoji: '😂' })).text, /2\.0 ثانية/);
  const s = find(b.ctx, b.guild.id, 'يا نهار ابيض');
  assert.equal(s.emoji, '😂'); assert.equal((await probe(s.file)).codec, 'opus');
  assert.equal(find(b.ctx, b.guild.id, 'ya nahar abyad')?.id, s.id);
  assert.equal(find(b.ctx, b.guild.id, 'ميشو')?.id, s.id);
  assert.equal(find(b.ctx, b.guild.id, 'حاجة تانية خالص'), null);
  assert.match((await b.add('يا نهار ابيض')).text, /بالاسم ده/);
  assert.match((await b.add('x', { from: '9:00' })).text, /بعد نهاية/);
  assert.match((await b.add('y', { from: '0:05', to: '0:02' })).text, /مش مظبوط/);
  await b.add('طويل'); assert.ok(find(b.ctx, b.guild.id, 'طويل').duration <= 15.1);
  assert.match((await b.slash('sound', { _sub: 'add', file: { url: 'https://evil.test/a.wav', size: 1 }, name: 'z' })).text, /ملف صوت/);
  assert.match((await b.slash('sound', { _sub: 'trim', name: 'طويل', from: '0:01', to: '0:02' }, b.member)).text, /1\.0/);
  await b.stop();
});
test('play, cooldown, panel, favourites, rights, delete', async () => {
  const b = await setup(); await b.add('واحد'); const s = find(b.ctx, b.guild.id, 'واحد');
  assert.equal((await b.act('soundboard.play', { name: 'واحد' }, b.member)).ok, true);
  assert.equal(b.voice.calls.at(-1)[2].kind, 'sfx');
  assert.equal((await b.act('soundboard.play', { name: 'واحد' }, b.member)).code, 'cooldown');
  assert.equal((await b.act('soundboard.play', { name: 'واحد' }, b.owner)).ok, true);
  const n = plays(b); await b.button(`soundboard:p:${s.id}`, b.owner); assert.equal(plays(b), n + 1);
  await b.act('soundboard.fav', { name: 'واحد' }, b.member);
  assert.match(panelView(b.ctx, b.guild.id, { fav: b.member.id }).content, /1/); assert.match(panelView(b.ctx, b.guild.id, { fav: b.owner.id }).content, /مفيش/);
  const x = fakeMember(b.guild, {});
  assert.equal((await b.act('soundboard.play', { name: 'واحد' }, x)).code, 'no_voice');
  assert.equal((await b.act('soundboard.edit', { name: 'واحد', volume: 50 }, x)).code, 'denied');
  for (let k = 0; k < 22; k++) b.db.prepare("INSERT INTO soundboard_sounds (guild_id,key,name,file,duration,added_at) VALUES (?,?,?,'f',1,1)").run(b.guild.id, `k${k}`, `k${k}`);
  const v = panelView(b.ctx, b.guild.id); assert.equal(v.components.length, 5); assert.ok(v.components.every((r) => r.components.length <= 5));
  assert.equal((await b.act('soundboard.delete', { name: 'واحد' }, b.member)).ok, true); assert.equal(fs.existsSync(s.file), false);
  await b.stop();
});
test('entrance sound, native copy, forget', async () => {
  const b = await setup(); await b.add('دخلة', { to: '0:03' }); await b.add('طويل');
  assert.equal((await b.act('soundboard.entrance', { name: 'طويل' }, b.member)).code, 'too_long');
  assert.equal((await b.act('soundboard.entrance', { name: 'دخلة' }, b.member)).ok, true);
  const enter = () => b.event('voiceStateUpdate', { channelId: null, guild: b.guild }, { channelId: b.room.id, guild: b.guild, member: b.member });
  await enter(); assert.equal(plays(b), 0);                       // Jarvis is not in the room: nothing happens
  await b.voice.join(b.room, 'music'); await enter(); await enter(); assert.equal(plays(b), 1);
  let sent; b.guild.soundboardSounds = { create: async (o) => { sent = o; return { soundId: '5' }; } };
  assert.equal((await b.act('soundboard.native', { name: 'طويل' })).code, 'too_long');
  assert.equal((await b.act('soundboard.native', { name: 'دخلة' })).ok, true); assert.ok(sent.file.length < 512 * 1024); assert.equal(sent.name, 'دخلة');
  assert.equal((await b.act('soundboard.native', { name: 'دخلة' }, b.member)).code, 'denied');
  await b.core.forget(b.member.id);
  assert.equal(b.db.prepare('SELECT COUNT(*) n FROM soundboard_entrance').get().n, 0); assert.equal(find(b.ctx, b.guild.id, 'دخلة').added_by, null);
  await b.stop();
});
