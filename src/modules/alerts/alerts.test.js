import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestBot } from '../../core/testkit.js';
import mod, { checkTwitch, checkYoutube, flushSummaries, inRecording } from './index.js';
import * as X from './providers.js';

const MIN = 60_000, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const UC = 'UC_x5XG1OV2P6uZZ5FSM9Ttw', env = { TWITCH_CLIENT_ID: 'a', TWITCH_CLIENT_SECRET: 'b', YOUTUBE_API_KEY: 'k' };
const entry = (id, at) => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><title>V &amp; ${id}</title><link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/><published>${new Date(at).toISOString()}</published></entry>`;
async function setup(e = env) {
  const w = { live: [], feed: [], videos: {}, calls: [], tokenBad: 0 };
  X.resetToken();
  X.deps.api = async (u, o) => {
    w.calls.push(u);
    if (u.includes('oauth2/token')) return { access_token: 't', expires_in: 5000 };
    if (u.includes('helix/users')) return { data: u.includes('sladewilson') ? [{ id: '7', login: 'sladewilson', display_name: 'Slade' }] : [] };
    if (u.includes('helix/streams')) { if (w.tokenBad-- > 0) throw Object.assign(new Error('401'), { status: 401 }); assert.equal(o.headers.authorization, 'Bearer t'); return { data: w.live }; }
    if (u.includes('feeds/videos.xml')) return `<feed><title>Slade YT</title>${w.feed.join('')}</feed>`;
    if (u.includes('/videos?')) return { items: Object.entries(w.videos).filter(([id]) => u.includes(id)).map(([id, v]) => ({ id, snippet: { title: id, liveBroadcastContent: v.b }, liveStreamingDetails: v.l })) };
    throw new Error(u);
  };
  const b = await createTestBot({ modules: [mod], env: e, config: { data_dir: fs.mkdtempSync(path.join(tmp, 'd-')) } });
  b.shield = []; b.bus.on('stream.live', (x) => b.shield.push(x.live));
  b.role = await b.guild.roles.create({ name: 'fans' });
  return Object.assign(b, { w });
}
const stream = (id, viewers, now) => ({ id, user_id: '7', user_login: 'sladewilson', title: 'Minecraft مع الشلة', game_name: 'Minecraft', viewer_count: viewers, started_at: new Date(now).toISOString(), thumbnail_url: 'https://x/{width}x{height}.jpg' });

test('twitch: one alert, one ping, short drop is the same stream, summary, shield', async () => {
  const b = await setup(), t = Date.now(), sent = b.channel.sent;
  assert.match((await b.act('alerts.add', { platform: 'twitch', account: 'https://twitch.tv/sladewilson', role_id: b.role.id })).say_ar, /Slade/);
  assert.equal((await b.act('alerts.add', { platform: 'twitch', account: 'nobody_here' })).code, 'missing');
  await checkTwitch(b.ctx, t); assert.equal(sent.length, 0);
  b.w.live = [stream('s1', 10, t)]; b.w.tokenBad = 1; await checkTwitch(b.ctx, t);
  assert.equal(sent.length, 1); assert.deepEqual(sent[0].allowedMentions, { roles: [b.role.id] }); assert.deepEqual(b.shield, [true]);
  b.w.live = [stream('s1', 30, t)]; await checkTwitch(b.ctx, t + MIN); assert.equal(sent.length, 1);
  await b.act('alerts.clip', { note: 'الكريبر' }, b.member);
  b.w.live = []; await checkTwitch(b.ctx, t + 2 * MIN); assert.deepEqual(b.shield, [true]);
  await checkTwitch(b.ctx, t + 5 * MIN); assert.deepEqual(b.shield, [true, false]);
  b.w.live = [stream('s2', 20, t)]; await checkTwitch(b.ctx, t + 6 * MIN); assert.equal(sent.length, 1); assert.deepEqual(b.shield, [true, false, true]);
  b.w.live = []; await checkTwitch(b.ctx, t + 60 * MIN); await flushSummaries(b.ctx, t + 61 * MIN);
  const e = sent.at(-1).embeds[0].data; assert.equal(sent.length, 2); assert.equal(e.title, 'ملخص الستريم');
  const f = Object.fromEntries(e.fields.map((x) => [x.name, x.value])); assert.equal(f['أعلى مشاهدة'], '30'); assert.equal(f['المتوسط'], '20'); assert.equal(f['لحظات متعلمة'], '1');
  assert.match(sent[0].content, /كان لايف/);
  b.w.live = [stream('s3', 1, t + 90 * MIN)]; await checkTwitch(b.ctx, t + 90 * MIN);
  assert.equal(sent.length, 3); assert.equal(sent[2].allowedMentions, undefined);                 // ping cooldown
  await b.stop();
});
test('youtube: old videos are quiet, new video, live, end; feed only without key', async () => {
  const b = await setup(), t = Date.now(), sent = b.channel.sent;
  b.w.feed = [entry('oldvideo001', t - MIN)]; b.w.videos.oldvideo001 = { b: 'none' };
  assert.equal((await b.act('alerts.add', { platform: 'youtube', account: `https://youtube.com/channel/${UC}` })).ok, true);
  await checkYoutube(b.ctx, t); assert.equal(sent.length, 0);
  b.w.feed.unshift(entry('newvideo001', t)); b.w.videos.newvideo001 = { b: 'none' };
  await checkYoutube(b.ctx, t); await checkYoutube(b.ctx, t); assert.equal(sent.length, 1); assert.match(sent[0].content, /newvideo001/);
  b.w.feed.unshift(entry('livevideo01', t)); b.w.videos.livevideo01 = { b: 'upcoming', l: {} };
  await checkYoutube(b.ctx, t); assert.equal(sent.length, 1);
  b.w.videos.livevideo01 = { b: 'live', l: { actualStartTime: new Date(t).toISOString(), concurrentViewers: '12' } };
  await checkYoutube(b.ctx, t + MIN); await checkYoutube(b.ctx, t + 2 * MIN); assert.equal(sent.length, 2); assert.deepEqual(b.shield, [true]);
  b.w.videos.livevideo01 = { b: 'none', l: { actualStartTime: new Date(t).toISOString(), actualEndTime: new Date(t + 9 * MIN).toISOString() } };
  await checkYoutube(b.ctx, t + 10 * MIN); await flushSummaries(b.ctx, t + 30 * MIN); assert.equal(sent.length, 3); assert.deepEqual(b.shield, [true, false]);
  await b.stop();
  const n = await setup({}); n.w.feed = [entry('oldvideo001', t)];
  assert.match((await n.act('alerts.add', { platform: 'youtube', account: UC })).say_ar, /من غير مفتاح/);
  assert.equal((await n.act('alerts.add', { platform: 'youtube', account: '@slade' })).code, 'no_key');
  assert.equal((await n.act('alerts.add', { platform: 'twitch', account: 'sladewilson' })).code, 'no_key');
  await checkYoutube(n.ctx, t); n.w.feed.unshift(entry('newvideo001', t)); await checkYoutube(n.ctx, t); assert.equal(n.channel.sent.length, 1);
  await n.stop();
});
test('live by hand, rights, and links', async () => {
  const b = await setup({});
  assert.equal((await b.act('alerts.live_start', { link: 'https://www.tiktok.com/@x/live' }, b.member)).code, 'denied');
  assert.equal((await b.act('alerts.live_start', { link: 'javascript:alert(1)' })).code, 'bad_args');
  await b.act('alerts.add', { platform: 'tiktok', account: '@sladewilsontv' });
  assert.equal((await b.slash('live', { _sub: 'start', title: 'تعالوا' })).replies.length, 1);
  assert.equal(b.channel.sent[0].embeds[0].data.url, 'https://www.tiktok.com/@sladewilsontv/live'); assert.deepEqual(b.shield, [true]);
  assert.equal((await b.act('alerts.live_start', {})).code, 'exists');
  assert.match((await b.act('alerts.status', {}, b.member)).say_ar, /TikTok/);
  assert.equal((await b.act('alerts.live_end')).ok, true); assert.deepEqual(b.shield, [true, false]); assert.match(b.channel.sent.at(-1).content, /خلص/);
  await b.stop();
});
test('clip markers: file, seconds ago, many at once, match with a recording, forget', async () => {
  const b = await setup({}), t = Date.now();
  await Promise.all(Array.from({ length: 20 }, (_, k) => b.act('alerts.clip', { note: `n${k}`, back: 30 }, k ? b.member : b.owner)));
  const dir = path.join(b.core.config.data_dir, 'markers'), [f] = fs.readdirSync(dir), j = JSON.parse(fs.readFileSync(path.join(dir, f)));
  assert.match(f, /^\d{4}-\d\d-\d\d\.json$/); assert.equal(j.markers.length, 20); assert.deepEqual(j.markers.map((m) => m.id), Array.from({ length: 20 }, (_, k) => k + 1));
  assert.ok(Math.abs(j.markers[0].utc_ms - (t - 30_000)) < 3000);
  const [m] = inRecording(j.markers, j.markers[0].utc_ms - 3_723_000); assert.equal(m.timecode, '01:02:03');
  assert.equal(inRecording(j.markers, t + 1e6).length, 0);
  assert.equal((await b.slash('clips', { _sub: 'export' })).replies.at(-1).files.length, 1);
  assert.equal((await b.act('alerts.clip_delete', { id: 1 })).ok, true);
  await b.core.forget(b.member.id);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, f))).markers.length, 0);
  await b.stop();
});
