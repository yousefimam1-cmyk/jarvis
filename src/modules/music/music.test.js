import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { PermissionsBitField } from 'discord.js';
import { Mixer } from '../../core/mixer.js';
import { createTestBot, fakeMember, fakeChannel } from '../../core/testkit.js';
import mod, { deps, libraryOf, playerOf } from './index.js';
import watch, { deps as wdeps, videoId } from '../watch/index.js';
import * as S from './sources.js';
import * as T from './lib/text.js';
import { expand } from './lib/aliases.js';
import { isPublicIp, openUrl } from './lib/net.js';
import { FILTERS, IcyStripper, measureGain, openPcm, probe } from './lib/audio.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jm-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const tone = (name, { sec = 2, hz = 440, vol = 0.5, meta = {}, args = [] } = {}) => {
  const f = path.join(tmp, name);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${sec}`, '-af', `volume=${vol}`, ...Object.entries(meta).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]), ...args, f]);
  return f;
};
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const until = async (f, ms = 3000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timeout'); await wait(10); } };
const opened = [];
const song = (n, more = {}) => ({ source: 'direct', title: n, artist: null, duration: 100, url: `https://x.test/${n}.mp3`, ...more });

async function setup(o = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'd-'));
  opened.length = 0;
  Object.assign(deps, { timing: { panelMs: 5, retryMs: 10, settleMs: 0, idleMs: 60_000, aloneMs: 60_000, ...o.timing }, openTrack: async (t, x) => { opened.push([t.title, x.seek, x.filter]); if (t.bad) throw new Error('broken'); return { stream: Readable.from([]), kill() {}, error: null }; } });
  deps.api = { fetchFn: async (u) => { const f = o.net?.(String(u)); if (f === undefined) throw new Error(`no network in tests: ${u}`); return { ok: true, json: async () => f }; } };
  deps.open = async (u) => ({ res: fs.createReadStream(o.files[u]), headers: {} });
  wdeps.api = async (u) => { if (u.includes('oembed')) return { title: 'A video', author_name: 'Somebody' }; return { items: [{ id: { videoId: 'dQw4w9WgXcQ' }, snippet: { title: 'Yeat &amp; co', channelTitle: 'Yeat', thumbnails: {} } }, { id: { videoId: 'aaaaaaaaaaa' }, snippet: { title: 'Other', channelTitle: 'X', thumbnails: {} } }] }; };
  const b = await createTestBot({ modules: [mod, watch], config: { data_dir: dir, modules: { music: { scan_minutes: 0, ...o.config } } }, env: o.env, db: o.db });
  b.room.createInvite = async (x) => { b.invite = x; return { code: 'abc' }; };
  b.dir = dir;
  for (const m of [b.owner, b.member]) m.voice.channelId = b.room.id;
  return b;
}
const lib = async (b, name, meta, o = {}) => libraryOf(b.ctx).add(tone(name, { sec: 1, hz: 200 + Math.random() * 2000, meta }), { guildId: b.guild.id, name, ...o });

test('Arabic, Franco and stylised names meet', () => {
  const yes = [['3amr diab tamaly ma3ak', 'عمرو دياب تملي معاك'], ['kant change', 'Yeat Kant changë'], ['yeat better off', 'Yeat Bëttr 0ff'], ['should i b', 'Lil Yachty sHouLd i B?'], ['habibi leh', 'TUL8TE حبيبي ليه'], ['شفت كلام', 'Marwan Pablo Shoft Kalam'], ['دخول خروج', 'Marwan Moussa DKHOOL\\KHROOG'], ['قصة حزينة', 'Mousv QESA HAZENA'], ['ff uzi', 'Lil Uzi Vert F.F.'], ['أُمّ كُلثوم', 'ام كلثوم']];
  for (const [q, t] of yes) assert.ok(T.coverage(q, t) >= 0.7, `${q} / ${t}: ${T.coverage(q, t)}`);
  for (const [q, t] of [['blinding lights', 'عمرو دياب تملي معاك'], ['shape of you', 'اليسا اجمل احساس'], ['محمد رمضان', 'محمد منير']]) assert.ok(T.coverage(q, t) < 0.6, `${q} / ${t}`);
  assert.equal(expand('يوزي ff'), 'lil uzi vert ff');
  assert.equal(expand('lil uzi vert ff'), 'lil uzi vert ff');
  assert.equal(T.fixMojibake('ÚãÑæ ÏíÇÈ'), 'عمرو دياب');
  assert.equal(T.fixMojibake('Beyoncé'), 'Beyoncé');
  assert.deepEqual(T.fromFilename('03 - Amr_Diab - Tamally Maak (Official Video).mp3'), { artist: 'Amr Diab', title: 'Tamally Maak' });
  assert.equal(T.parseTime('١:٣٠'), 90); assert.equal(T.parseTime('abc'), null);
});
test('links are recognised; only the real song counts as a match', () => {
  assert.equal(S.classify('https://music.youtube.com/watch?v=dQw4w9WgXcQ').kind, 'youtube');
  assert.equal(S.classify('https://open.spotify.com/track/x').kind, 'spotify');
  assert.equal(S.classify('https://on.soundcloud.com/x').kind, 'soundcloud');
  assert.equal(S.classify('https://evil.test/youtube.com').kind, 'direct');
  const t = (title, artist) => ({ source: 'audius', title, artist });
  assert.ok(S.best('Porter Robinson Flicker', [t('Flicker', 'Porter Robinson')]));
  for (const x of [t('Porter Robinson - Flicker (Remix)', 'DJ X'), t('Porter Robinson Flicker', 'random'), t('Flicker cover', 'Porter Fan'), t('Something else', 'Porter Robinson')]) assert.equal(S.best('Porter Robinson Flicker', [x]), null, x.title);
  assert.equal(S.findStation('راديو 9090').stationId, '9090');
  assert.equal(S.findStation('lofi').stationId, 'lofi');
  assert.equal(S.findStation('Kant change'), null);
  assert.equal(videoId('https://youtu.be/dQw4w9WgXcQ?t=3'), 'dQw4w9WgXcQ'); assert.equal(videoId('https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ'), null);
});
test('links cannot reach private addresses', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '2002:7f00:1::']) assert.equal(isPublicIp(ip), false, ip);
  assert.equal(isPublicIp('8.8.8.8'), true); assert.equal(isPublicIp('2606:4700::1111'), true);
  for (const u of ['http://127.0.0.1/', 'http://[::1]/', 'http://2130706433/', 'http://localhost/', 'file:///etc/passwd', 'http://u:p@example.com/']) await assert.rejects(openUrl(u), (e) => ['PRIVATE', 'BAD_URL'].includes(e.code), u);
});
test('real sound: decode, seek, filters, loudness, station titles, no playlists as songs', async () => {
  const f = tone('a.mp3', { sec: 3, vol: 0.05, meta: { title: 'T', artist: 'A' } });
  const len = async (h) => { let n = 0; for await (const c of h.stream) n += c.length; return n / 192000; };
  assert.ok(Math.abs(await len(openPcm({ file: f })) - 3) < 0.15);
  assert.ok(Math.abs(await len(openPcm({ file: f }, { seek: 2 })) - 1) < 0.15);
  assert.ok(Math.abs(await len(openPcm({ readable: fs.createReadStream(f) }, { seek: 1 })) - 2) < 0.15);
  for (const [name, x] of Object.entries(FILTERS)) { const got = await len(openPcm({ file: f }, { filter: name })); assert.ok(Math.abs(got - 3 / x.rate) < 0.3, `${name}: ${got}`); }
  assert.ok(await measureGain(f) > 5);
  assert.equal((await probe(f)).tags.artist, 'A');
  const list = path.join(tmp, 'list.mp3'); fs.writeFileSync(list, `ffconcat version 1.0\nfile '${f}'\n`);
  await assert.rejects(probe(list));
  fs.writeFileSync(list, `#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\n${f}\n#EXT-X-ENDLIST\n`);
  await assert.rejects(probe(list));
  const titles = [], meta = Buffer.concat([Buffer.from("StreamTitle='عمرو دياب';"), Buffer.alloc(16)]).subarray(0, 48), data = Buffer.from('abcdefgh');
  const mixed = Buffer.concat([data, Buffer.from([Math.ceil(meta.length / 16)]), meta, data, Buffer.from([0]), data]);
  const s = new IcyStripper(8, (x) => titles.push(x)); let out = '';
  s.on('data', (d) => { out += d; });
  for (const b of mixed) s.write(Buffer.from([b])); s.end(); await wait(5);
  assert.equal(out, 'abcdefgh'.repeat(3)); assert.deepEqual(titles, ['عمرو دياب']);
});
test('the real mixer of the core plays what this module decodes', async () => {
  const m = new Mixer(), src = openPcm({ file: tone('mix.mp3', { sec: 1, vol: 1 }) }, { filter: 'bass' });
  const h = m.add(src.stream, { kind: 'music', type: 'raw', volume: 0.6 });
  let peak = 0, why = null; h.on('end', (r) => { why = r; });
  for (let i = 0; i < 400 && !why; i++) { const f = m.frame(); if (f) for (let k = 0; k < f.length; k += 40) peak = Math.max(peak, Math.abs(f.readInt16LE(k))); await wait(4); }
  assert.equal(why, 'finished'); assert.ok(peak > 1000); assert.ok(Math.abs(h.positionMs - 1000) < 120, String(h.positionMs));
});
test('a web server answers: audio plays, a page is refused, a station is stripped', async () => {
  const f = tone('w.mp3', { sec: 1 });
  const srv = http.createServer((q, r) => { if (q.url === '/r') { r.writeHead(302, { location: '/a.mp3' }); r.end(); return; } r.writeHead(200, { 'content-type': q.url === '/a.mp3' ? 'audio/mpeg' : 'text/html' }); fs.createReadStream(f).pipe(r); }).listen(0, '127.0.0.1');
  await new Promise((r) => { srv.once('listening', r); });
  const open = (u, o) => openUrl(u, { ...o, lookup: (h, x, cb) => dns.lookup(h, x, cb) }), base = `http://127.0.0.1:${srv.address().port}`;
  let n = 0; for await (const c of (await S.openTrack({ url: `${base}/r` }, { open })).stream) n += c.length;
  assert.ok(n > 150_000);
  await assert.rejects(S.openTrack({ url: `${base}/page` }, { open }), { code: 'NOT_AUDIO' });
  srv.close();
});

test('library: tags, file names, duplicates, bad files, search, scan, wish list, forget', async () => {
  const b = await setup(), L = libraryOf(b.ctx), g = b.guild.id;
  const r = await lib(b, 'x1.mp3', { title: 'Kant changë', artist: 'Yeat' }, { by: b.member.id });
  assert.equal(r.title, 'Kant changë'); assert.ok(fs.existsSync(r.file)); assert.ok(r.gain !== 0);
  await lib(b, 'TUL8TE - حبيبي ليه (Official Audio).mp3', {});
  await lib(b, 'x3.mp3', { title: 'OKZOBA', artist: 'ZIAD ZAZA' });
  await lib(b, 'x4.mp3', { title: 'ضد الكون', artist: 'ZIAD ZAZA' });
  assert.equal(L.pick(g, 'kant change').title, 'Kant changë');
  assert.equal(L.pick(g, 'habibi leh').artist, 'TUL8TE');
  assert.equal(L.pick(g, 'توليت حبيبي ليه').artist, 'TUL8TE');
  assert.equal(L.pick(g, 'didd el kon').title, 'ضد الكون');
  assert.equal(L.pick(g, 'blinding lights'), null);
  await assert.rejects(L.add(r.file, { guildId: g, name: 'again.mp3' }), { code: 'DUPLICATE' });
  const junk = path.join(tmp, 'junk.mp3'); fs.writeFileSync(junk, 'not a song'.repeat(100));
  await assert.rejects(L.add(junk, { guildId: g, name: 'junk.mp3' }), { code: 'NOT_AUDIO' });
  assert.equal(L.pick('999999999999999999', 'kant change'), null);          // another server sees nothing
  // wish list: same song in another spelling is one wish, and a new file fulfils it
  assert.match((await b.act('music.request', { song: 'Marwan Pablo Shoft Kalam' }, b.member)).say_ar, /الطلبات/);
  assert.match((await b.act('music.request', { song: 'مروان بابلو شفت كلام' }, b.owner)).say_ar, /2 صوت/);
  fs.copyFileSync(tone('n.mp3', { sec: 1, hz: 900 }), path.join(L.folder(g), 'Marwan Pablo - Shoft Kalam.mp3'));
  assert.match((await b.act('music.library_scan')).say_ar, /ضفت 1/);
  assert.equal(L.requests(g).length, 0);
  assert.match(b.channel.sent.at(-1).content, /مطلوبة/);
  fs.rmSync(path.join(L.folder(g), 'Marwan Pablo - Shoft Kalam.mp3'));
  assert.match((await b.act('music.library_scan')).say_ar, /شلت 1/);
  assert.equal((await b.act('music.library_delete', { id: r.id }, b.member)).code, 'denied');
  await b.core.forget(b.member.id);
  assert.equal(L.get(r.id, g).added_by, null);
  assert.equal((await b.act('music.library_delete', { id: r.id })).ok, true);
  assert.equal(fs.existsSync(r.file), false);
  await b.stop();
});
test('upload by command and by channel', async () => {
  const f = tone('up.mp3', { sec: 1, hz: 777 }), u = 'https://cdn.discordapp.com/attachments/1/2/up.mp3';
  const b = await setup({ files: { [u]: f } });
  assert.match((await b.slash('library', { _sub: 'upload', file1: { name: 'up.mp3', url: u, size: 10 } }, b.member)).text, /للأدمن/);
  const i = await b.slash('library', { _sub: 'upload', file1: { name: 'up.mp3', url: u, size: 10 }, title: 'مطر', artist: 'فلان', file2: { name: 'x.exe', url: u, size: 1 } });
  assert.match(i.text, /✅/); assert.match(i.text, /مش ملف صوت/);
  await b.act('music.library_channel', { on: true });
  const msg = { guild: b.guild, member: b.owner, author: b.owner.user, channelId: b.channel.id, attachments: new Map([['1', { name: 'up.mp3', url: u, size: 5 }]]), react: async () => {}, async reply(x) { msg.answer = x; } };
  await b.event('messageCreate', msg);
  assert.match(msg.answer.content, /موجودة أصلا/);
  await b.stop();
});

test('songs from the PC: only the owner gets the link, only that webhook is believed, the text is the file name', async () => {
  const u = 'https://cdn.discordapp.com/attachments/1/2/s.mp3', b = await setup({ files: { [u]: tone('pc.mp3', { sec: 1, hz: 555 }) } }); let made = 0; const gone = [];
  b.channel.createWebhook = async () => { made++; return { id: `h${made}`, url: `https://discord.com/api/webhooks/${made}/secret` }; };
  b.guild.fetchWebhooks = async () => new Map([['h1', { id: 'h1', delete: async () => gone.push('h1') }]]);
  assert.match((await b.slash('library', { _sub: 'sync', on: true }, b.member)).text, /owner/); assert.equal(made, 0);
  const i = await b.slash('library', { _sub: 'sync', on: true }); const last = i.replies.at(-1); assert.equal(String(last.files[0].attachment).trim(), 'https://discord.com/api/webhooks/1/secret'); assert.doesNotMatch(last.content, /secret/);
  assert.ok(!JSON.stringify(b.ctx.db.kv('music').get(`settings:${b.guild.id}`)).includes('secret'));
  const post = async (webhookId) => { const m = { guild: b.guild, webhookId, author: { bot: true }, channelId: b.channel.id, content: '101. جديدة.mp3', attachments: new Map([['1', { name: '101._.mp3', url: u, size: 5 }]]), did: [], async react(e) { m.did.push(e); }, async reply(x) { m.did.push(x.content); } }; await b.event('messageCreate', m); return m.did; };
  assert.deepEqual(await post('other'), []); assert.deepEqual(await post('h1'), ['✅']); assert.deepEqual(await post('h1'), ['♻️']);
  assert.match(libraryOf(b.ctx).get(1, b.guild.id).title, /جديدة/);
  await b.slash('library', { _sub: 'sync', on: false }); assert.deepEqual(gone, ['h1']); assert.deepEqual(await post('h1'), []); await b.stop();
});
test('play: library first, queue, controls, card, votes', async () => {
  const b = await setup({ net: () => ({ data: [] , response: { docs: [] } }) }), g = b.guild.id;
  await lib(b, 'a1.mp3', { title: 'Kant changë', artist: 'Yeat' }); await lib(b, 'a2.mp3', { title: 'Poland', artist: 'Lil Yachty' });
  const i = await b.slash('play', { song: 'kant change' }, b.member);
  assert.match(i.text, /شغلت \*\*Yeat - Kant changë/);
  const p = playerOf(b.ctx, g);
  assert.equal(p.current.title, 'Kant changë');
  assert.match((await b.slash('play', { song: 'بولاند yachty' }, b.member)).text, /Poland.*رقم 1/);
  await until(() => b.channel.sent.some((m) => m.embeds?.[0]?.data?.title === 'Kant changë'));
  assert.equal((await b.button('music:b:toggle', b.member)).text, 'وقفتها مؤقتا.'); assert.equal(p.paused, true);
  await b.button('music:b:toggle', b.member); assert.equal(p.paused, false);
  assert.equal((await b.act('music.volume', { change: 20 }, b.member)).ok, true); assert.equal(p.volume, 80);
  p.h.positionMs = 10_000; assert.equal(p.position(), 10);
  await b.act('music.filter', { name: 'nightcore' }, b.member); assert.deepEqual(opened.at(-1), ['Kant changë', 10, 'nightcore']);
  assert.equal((await b.act('music.seek', { time: '0:00' }, b.member)).ok, true);
  assert.equal((await b.act('music.seek', { time: '9:99' }, b.member)).ok, false);
  // vote: the person who asked may skip alone, others vote
  const m2 = fakeMember(b.guild, { voiceChannel: b.room }), m3 = fakeMember(b.guild, { voiceChannel: b.room });
  fakeMember(b.guild, { voiceChannel: b.room, bot: true });          // the other music bot does not count
  assert.match((await b.act('music.skip', {}, m2)).say_ar, /1 من 2/);
  assert.match((await b.act('music.skip', {}, m2)).say_ar, /1 من 2/);
  assert.equal((await b.act('music.stop', {}, m2)).code, 'denied');
  assert.match((await b.act('music.skip', {}, m3)).say_ar, /Poland/);
  assert.equal(p.current.title, 'Poland');
  b.voice.music.positionMs = 5000; b.voice.music.finish(); await wait(5);
  assert.equal(p.current, null);
  const out = fakeMember(b.guild, {});
  assert.equal((await b.act('music.play', { query: 'poland' }, out)).code, 'no_voice');
  await b.stop();
});
test('play never ends in nothing: YouTube, Spotify, SoundCloud, unknown songs', async () => {
  const b = await setup({ net: (u) => (u.includes('soundcloud.com/oembed') ? { title: 'Flickermood by Forss' } : { data: [], response: { docs: [] } }), env: { YOUTUBE_API_KEY: 'k' } });
  const ids = (i) => i.replies.at(-1).components.flatMap((r) => r.components.map((c) => c.data.custom_id ?? c.data.url));
  let i = await b.slash('play', { song: 'https://youtu.be/dQw4w9WgXcQ' });
  assert.equal(b.invite.targetApplication, '880218394199220334'); assert.equal(b.invite.targetType, 2);
  assert.ok(ids(i).includes('https://discord.gg/abc')); assert.match(i.replies.at(-1).embeds[0].data.description, /watch\?v=dQw4w9WgXcQ/);
  i = await b.slash('play', { song: 'some unknown song' });
  assert.match(i.replies.at(-1).embeds[0].data.title, /Yeat & co/);
  const wish = ids(i).find((x) => x.startsWith('music:wish:'));
  assert.match((await b.button(wish, b.member)).text, /some unknown song/);
  assert.equal((await b.button('watch:pick', b.member, { values: ['aaaaaaaaaaa'] })).replies.length, 1);
  i = await b.slash('play', { song: 'https://soundcloud.com/forss/flickermood' });
  assert.match(i.replies.at(-1).embeds[0].data.description, /ساوند كلاود/);
  i = await b.slash('play', { song: 'https://open.spotify.com/track/abc' });
  assert.ok(ids(i).includes('music:ask'));
  assert.ok((await b.button('music:ask', b.member)).modal);
  b.room.permissionsFor = () => new PermissionsBitField(['Connect', 'Speak']);
  i = await b.slash('watch', { video: 'x y' }); assert.match(i.replies.at(-1).embeds[0].data.description, /صلاحية/);
  assert.equal(b.voice.calls.some((c) => c[0] === 'play'), false);          // nothing of YouTube went through the bot
  await b.stop();
});
test('web player gets the song and the controls when its page is open', async () => {
  const b = await setup({ net: () => ({ data: [], response: { docs: [] } }) }), got = [];
  b.bus.on('music.web', (x) => got.push(x));
  b.bus.emit('webplayer.open', { guildId: b.guild.id, userId: b.member.id, open: true });
  b.member.voice.channelId = null;
  assert.equal((await b.act('music.play', { query: 'Yeat Outside' }, b.member)).web, true);
  assert.equal((await b.act('music.skip', {}, b.member)).web, true);
  assert.equal((await b.act('music.volume', { percent: 30 }, b.member)).web, true);
  assert.deepEqual(got.map((x) => [x.cmd, x.query ?? x.value]), [['play', 'Yeat Outside'], ['skip', null], ['volume', 30]]);
  b.bus.emit('webplayer.open', { guildId: b.guild.id, userId: b.member.id, open: false });
  assert.equal((await b.act('music.skip', {}, b.member)).code, 'idle');
  await b.stop();
});
test('radio: 24/7, reconnect, silent room, restart, kicked', async () => {
  const b = await setup(), p = playerOf(b.ctx, b.guild.id);
  assert.equal((await b.act('music.always', { station: '9090' }, b.member)).code, 'denied');
  assert.equal((await b.act('music.always', { station: 'راديو 9090' })).ok, true);
  assert.equal(p.current.stationId, '9090');
  let n = opened.length; b.voice.music.finish(); await until(() => opened.length > n);           // dropped: comes back
  n = opened.length;
  const leave = async (m, to) => { const old = { channelId: m.voice.channelId, guild: b.guild }; m.voice.channelId = to; await b.event('voiceStateUpdate', old, { channelId: to, guild: b.guild, id: m.id }); };
  await leave(b.owner, null); await leave(b.member, null);
  assert.equal(p.paused, true); assert.equal(p.h, null);                                          // nobody there: no download
  await leave(b.member, b.room.id); await until(() => opened.length > n); assert.equal(p.paused, false);
  // a song in between, then the station again
  await p.add([song('one')]); await p.skip(); assert.equal(p.current.title, 'one');
  b.voice.music.positionMs = 9000; b.voice.music.finish(); await until(() => p.current?.stationId === '9090');
  // restart with the same database
  p.save(); const saved = b.ctx.db.kv('music').get(`player:${b.guild.id}`); assert.equal(saved.always.track.stationId, '9090');
  b.bus.emit('voice:left', { guildId: b.guild.id, reason: 'kicked' });
  assert.equal(p.current, null); assert.equal(p.always, null);
  b.ctx.db.kv('music').set(`player:${b.guild.id}`, saved);
  const s = playerOf(b.ctx, b.guild.id); s.saved = saved; s.always = saved.always;
  await b.event('clientReady', b.client);
  assert.equal(s.current.stationId, '9090');
  await b.stop();
});
test('player: loop, broken songs, shuffle, move, playlists, other room, command name', async () => {
  const b = await setup({ config: { command_name: 'jplay', control_name: 'jmusic' } }), p = playerOf(b.ctx, b.guild.id);
  assert.ok(b.core.commandJson().some((c) => c.name === 'jplay')); assert.ok(!b.core.commandJson().some((c) => c.name === 'play'));
  await p.join(b.room);
  await p.add([song('a'), song('bad', { bad: true }), song('c'), song('d')]);
  const end = async () => { b.voice.music.positionMs = 9000; b.voice.music.finish(); await wait(5); };
  await end(); assert.equal(p.current.title, 'c');
  p.loop = 'track'; await end(); assert.equal(p.current.title, 'c');
  p.loop = 'queue'; await end(); assert.equal(p.current.title, 'd'); assert.deepEqual(p.queue.map((t) => t.title), ['c']);
  assert.equal((await b.act('music.playlist_save', { name: 'سهرة' }, b.member)).ok, true);
  await b.act('music.clear'); assert.equal(p.queue.length, 0);
  assert.match((await b.act('music.playlist_play', { name: 'سهره' }, b.member)).say_ar, /2/);
  assert.equal((await b.act('music.playlist_play', { name: 'سهرة' }, b.mod)).code, 'missing');     // private to its owner
  assert.equal(p.move(2, 1).title, 'c'); assert.equal(p.remove(9), null);
  assert.equal((await b.act('music.previous', {}, b.member)).ok, true);
  const other = fakeChannel(b.guild, { type: 2 }), x = fakeMember(b.guild, { voiceChannel: other });
  assert.equal((await b.act('music.pause', {}, x)).code, 'busy');
  p.loop = 'off'; p.queue = []; await p.add([song('z', { bad: true })]); 
  assert.equal((await b.act('music.stop')).ok, true); assert.equal(b.voice.current(b.guild.id), null);
  await b.stop();
});
