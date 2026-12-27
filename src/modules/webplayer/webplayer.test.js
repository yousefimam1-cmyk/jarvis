import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createTestBot } from '../../core/testkit.js';
import { createAuth, limiter, MIGRATIONS } from './auth.js';
import { openDb } from '../../core/db.js';
import { Here } from './here.js';
import { createYouTube, kindOf, pacificDay, rank, seconds, unescapeHtml, videoId } from './youtube.js';
import mod, { deps, linkFor, publicUrl, refreshSaved } from './index.js';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const until = async (f, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { const x = f(); if (x) return x; await wait(10); } throw new Error(`timeout: ${f}`); };
const A = 'UuADYIYRmA8', B = 'J7p4bzqLvCw', C = 'EgmXTmj62ic';

// ---------- YouTube helpers ----------
test('links of every shape give the video id', () => {
  for (const u of [`https://youtu.be/${A}?si=x`, `https://www.youtube.com/watch?v=${A}&list=1`, `https://music.youtube.com/watch?v=${A}`, `https://m.youtube.com/shorts/${A}`, `<https://www.youtube.com/embed/${A}>`]) assert.equal(videoId(u), A);
  for (const u of ['amr diab', A, `https://evil.com/watch?v=${A}`, `javascript:alert(1)//youtu.be/${A}`, 'https://youtu.be/short', `https://youtube.com.evil.com/watch?v=${A}`]) assert.equal(videoId(u), null);
});
test('songs come before lyric videos and music videos, YouTube order inside a group', () => {
  assert.equal(kindOf({ title: 'Tamally Maak', channel: 'Amr Diab - Topic' }), 'song');
  assert.equal(kindOf({ title: 'Wegz - El Bakht (Official Audio)', channel: 'Wegz' }), 'song');
  assert.equal(kindOf({ title: 'X', channel: 'Y', description: 'Provided to YouTube by Rotana\n' }), 'song');
  assert.equal(kindOf({ title: 'تملي معاك كلمات', channel: 'Y' }), 'lyrics');
  assert.equal(kindOf({ title: 'Audioslave - Like a Stone', channel: 'Y' }), 'video');
  const l = [['1', 'V', 'c'], ['2', 'V lyrics', 'c'], ['3', 'V (Official Audio)', 'c'], ['4', 'V', 'c - Topic'], ['5', 'W', 'c']].map(([v, title, channel]) => ({ v, title, channel, kind: kindOf({ title, channel }) }));
  assert.deepEqual(rank(l).map((x) => x.v), ['4', '3', '2', '1', '5']);
});
test('durations and html entities', () => { assert.equal(seconds('PT4M32S'), 272); assert.equal(seconds('PT1H'), 3600); assert.equal(seconds('x'), 0); assert.equal(unescapeHtml('Don&#39;t &amp; &quot;x&quot; &nope;'), `Don't & "x" &nope;`); });

const kvOf = () => { const m = new Map(); return { get: (k, d) => m.get(k) ?? d, set: (k, v) => m.set(k, v) }; };
const vid = (id, title, channel, more = {}) => ({ id, snippet: { title, channelTitle: channel, description: '' }, contentDetails: { duration: 'PT3M' }, status: { embeddable: true }, ...more });
function fakeApi(calls = []) {
  const db = { [A]: vid(A, 'Tamally Maak', 'Amr Diab - Topic'), [C]: vid(C, 'Tamally Maak | Official Music Video', 'Mazzika'), [B]: vid(B, 'Blocked', 'X', { status: { embeddable: false } }) };
  return async (url) => {
    calls.push(String(url)); const u = new URL(url), ok = (j) => ({ ok: true, status: 200, json: async () => j });
    if (u.pathname.endsWith('/search')) return ok({ items: [C, B, A].map((videoId) => ({ id: { videoId } })) });
    if (u.pathname.endsWith('/videos')) return ok({ items: u.searchParams.get('id').split(',').map((x) => db[x]).filter(Boolean) });
    if (u.pathname === '/oembed') { const v = new URL(u.searchParams.get('url')).searchParams.get('v'); if (v === B) return { ok: false, status: 401 }; if (!db[v]) return { ok: false, status: 404 }; return ok({ title: db[v].snippet.title, author_name: db[v].snippet.channelTitle }); }
    throw new Error('unexpected');
  };
}
test('search: songs first, blocked ones left out, cached, daily limit counted on Pacific days', async () => {
  const calls = []; let t = Date.UTC(2026, 11, 26, 12);
  const y = createYouTube({ key: 'K', kv: kvOf(), fetchFn: fakeApi(calls), now: () => t, dailyLimit: 2 });
  const l = await y.search('Tamally  maak');
  assert.deepEqual(l.map((x) => [x.v, x.kind, x.d]), [[A, 'song', 180], [C, 'video', 180]]);
  assert.match(calls[0], /videoEmbeddable=true/); assert.equal(calls.length, 2);
  await y.search('tamally maak'); assert.equal(calls.length, 2); assert.equal(y.left(), 1);
  await y.search('b'); await assert.rejects(y.search('c'), { code: 'QUOTA' });
  t += 86_400_000; assert.equal(y.left(), 2);
  assert.equal(pacificDay(Date.UTC(2026, 11, 26, 7)), '2026-12-25');
});
test('without a key a pasted link still works and a blocked song is refused', async () => {
  const y = createYouTube({ key: undefined, kv: kvOf(), fetchFn: fakeApi() });
  await assert.rejects(y.search('x'), { code: 'NO_KEY' });
  assert.equal((await y.one(A)).kind, 'song');
  await assert.rejects(y.one(B), { code: 'NO_EMBED' }); await assert.rejects(y.one('aaaaaaaaaaa'), { code: 'NOT_FOUND' });
});

// ---------- login ----------
test('a login link works once, not after its time, and a new one replaces the old one', () => {
  const db = openDb(':memory:'); db.migrate('webplayer', MIGRATIONS); let t = 1000;
  const a = createAuth(db, { linkMs: 300, sessionMs: 5000, now: () => t });
  const one = a.link('u', 'g'), two = a.link('u', 'g');
  assert.equal(a.login(one), null);
  const s = a.login(two); assert.equal(s.userId, 'u'); assert.equal(a.login(two), null);
  assert.equal(a.session(s.secret).guild_id, 'g'); assert.equal(a.session('x'), null); assert.equal(a.login({}), null);
  const late = a.link('u', 'g'); t += 400; assert.equal(a.login(late), null);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM webplayer_sessions').all()).includes(s.secret));
  t += 6000; assert.equal(a.session(s.secret), null);
});
test('limiter', () => { let t = 0; const l = limiter({ burst: 2, perSec: 1, now: () => t }); assert.ok(l('a') && l('a') && !l('a') && l('b')); t = 1000; assert.ok(l('a') && !l('a')); });

// ---------- the personal list ----------
test('list: play now, next, ended, loop, remove, one player only', () => {
  const out = []; const h = new Here((p, m) => out.push([p, m])); const x = (v) => ({ v, title: v, channel: '', d: 1, kind: 'song' });
  const loads = () => out.filter(([, m]) => m.t === 'do' && m.c === 'load').map(([p, m]) => p + m.value);
  h.open('pc'); h.open('phone'); h.claim('pc');
  h.add([x('a')], { play: true }); h.add([x('b'), x('c')]); assert.deepEqual(loads(), ['pca']);
  h.event('phone', { seq: h.seq, s: 'ended' }); assert.equal(h.i, 0);            // only the page with the player counts
  h.event('pc', { seq: h.seq - 1, s: 'ended' }); assert.equal(h.i, 0);           // late report about an older song
  h.event('pc', { seq: h.seq, s: 'ended' }); assert.equal(h.cur.v, 'b');
  h.claim('phone'); assert.deepEqual(out.at(-1), ['pc', { t: 'do', c: 'drop' }]);
  assert.ok(!h.remove(1, 'zzz')); h.remove(0, 'a'); assert.equal(h.cur.v, 'b'); h.remove(0, 'b'); assert.equal(h.cur.v, 'c');
  h.next(); assert.equal(h.s, 'idle'); h.loop = 'queue'; h.next(); assert.equal(h.cur.v, 'c'); assert.equal(h.s, 'playing');
  h.close('phone'); assert.equal(h.s, 'paused');
});
test('list: a song that may not be embedded is skipped, three in a row stop', () => {
  const h = new Here(() => {}); h.open('p'); h.add(['a', 'b', 'c', 'd'].map((v) => ({ v })), { play: false }); h.claim('p'); h.go(0);
  assert.equal(h.event('p', { seq: h.seq, s: 'error', code: 150 }).bad, 'embed'); assert.equal(h.cur.v, 'b');
  h.event('p', { seq: h.seq, s: 'error', code: 100 }); h.event('p', { seq: h.seq, s: 'error', code: 101 });
  assert.equal(h.s, 'idle'); assert.equal(h.cur.v, 'c');
});

// ---------- the server ----------
function fakeMusic() {
  const p = { current: { source: 'library', title: 'أغنية', artist: 'مغني', duration: 200, by: 'Slade' }, queue: Array.from({ length: 70 }, (_, i) => ({ title: `Q${i}`, artist: 'x', duration: 60 })), paused: false, volume: 60, loop: 'off', nowTitle: null, channelId: null, position: () => 12 };
  const rows = Array.from({ length: 120 }, (_, i) => ({ r: { id: i, title: `Song ${i}`, artist: 'A', duration: 100 } }));
  const library = { rows: () => rows, search: (_g, q) => rows.map((x) => x.r).filter((r) => r.title.includes(q)), playlists: () => [{ name: 'P', shared: true, count: 3 }], requests: () => [{ id: 1, text: 'wish', votes: 2 }], vote: (id) => id === 1 };
  return { p, playerOf: () => p, libraryOf: () => library, stationList: () => [{ title: 'نجوم', live: true }] };
}
async function setup(t, { key = 'K', config = {} } = {}) {
  const music = fakeMusic(), log = [], calls = [];
  deps.music = async () => music; deps.fetchFn = fakeApi(calls);
  const action = (name, properties = {}) => ({ name: `music.${name}`, description: name, level: 'everyone', danger: 'none', args: { type: 'object', properties }, run: async (a, who) => { log.push([name, a, who.member.id, who.source]); return { ok: true, say_ar: '**تمام** \\*', say_en: 'ok' }; } });
  const fakeMod = { name: 'music', commands: [], actions: [action('play', { query: { type: 'string' }, next: { type: 'boolean' } }), action('skip'), action('volume', { percent: { type: 'integer' } }), action('remove', { position: { type: 'integer' } })] };
  const bot = await createTestBot({ modules: [mod, fakeMod], config: { modules: { webplayer: { port: 0, allow_localhost: true, ...config } } }, env: key ? { YOUTUBE_API_KEY: key } : {} });
  const opens = []; bot.bus.on('webplayer.open', (x) => opens.push(x));
  t.after(() => bot.stop());
  const base = linkFor(bot.ctx, bot.owner).split('/#')[0];
  const login = async (member) => {
    const token = linkFor(bot.ctx, member).split('#k=')[1];
    const r = await fetch(`${base}/login`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    assert.equal(r.status, 204); const c = r.headers.get('set-cookie');
    for (const x of ['__Host-jarvis=', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(c.includes(x), x);
    return c.split(';')[0];
  };
  const page = async (cookie, origin = base) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie }, origin }); const got = []; let n = 0;
    ws.on('message', (d) => got.push(JSON.parse(d))); const closed = new Promise((r) => { ws.on('close', r); ws.on('error', () => r('error')); });
    return { ws, got, closed, last: (type) => got.findLast((m) => m.t === type), ask: async (o, a = {}) => { const id = ++n; ws.send(JSON.stringify({ ...a, o, n: id })); return until(() => got.find((m) => m.t === 're' && m.n === id)); } };
  };
  return { bot, music, log, calls, opens, base, login, page };
}
test('http: strict headers, no secrets in the files, login guards', async (t) => {
  const { base, bot } = await setup(t);
  const r = await fetch(`${base}/`); const csp = r.headers.get('content-security-policy');
  assert.equal(r.status, 200); assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'self' https:\/\/www\.youtube\.com;/); assert.ok(!/unsafe/.test(csp)); assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  for (const f of ['/', '/app.js', '/privacy']) { const x = await (await fetch(base + f)).text(); assert.ok(!/AIza|YOUTUBE_API_KEY|DISCORD_TOKEN/.test(x)); assert.ok(!/ style="| on\w+="/.test(x), f); }
  assert.equal((await fetch(`${base}/`, { headers: { 'if-none-match': r.headers.get('etag') } })).status, 304);
  for (const p of ['/../package.json', '/.env', '/config.json', '/%2e%2e/.env']) assert.equal((await fetch(base + p)).status, 404);
  const post = (h, body = '{"token":"x"}') => fetch(`${base}/login`, { method: 'POST', headers: h, body }).then((x) => x.status);
  const token = linkFor(bot.ctx, bot.owner).split('#k=')[1];
  assert.equal(await post({ 'content-type': 'application/json' }, JSON.stringify({ token })), 403);                                  // no origin
  assert.equal(await post({ 'content-type': 'application/json', origin: 'https://evil.com' }, JSON.stringify({ token })), 403);
  assert.equal(await post({ 'content-type': 'text/plain', origin: base }, JSON.stringify({ token })), 403);
  const ok = { 'content-type': 'application/json', origin: base }; const seen = [];
  for (let i = 0; i < 12; i++) seen.push(await post(ok)); assert.equal(seen[0], 401); assert.ok(seen.includes(429));
});
test('wrong Host is refused (DNS rebinding)', async (t) => {
  const { base } = await setup(t); const http = await import('node:http'); const u = new URL(base);
  const code = await new Promise((r) => { http.get({ host: '127.0.0.1', port: u.port, path: '/', headers: { host: 'evil.com' } }, (x) => { x.resume(); r(x.statusCode); }); });
  assert.equal(code, 421);
});
test('websocket: needs a session and our own origin; roles come from the bot', async (t) => {
  const { login, page, bot } = await setup(t);
  assert.equal(await (await page('x=1')).closed, 4401);
  const cookie = await login(bot.member);
  assert.equal(await (await page(cookie, 'https://evil.com')).closed, 'error');
  const p = await page(cookie); await until(() => p.last('here'));
  assert.deepEqual([p.last('hi').level, p.last('hi').name, p.last('hi').terms], ['everyone', 'Mesho', false]);
  assert.equal(p.last('call').n, 70); assert.equal(p.last('call').cur.t, 'أغنية');
  const o = await page(await login(bot.owner)); await until(() => o.last('hi')); assert.equal(o.last('hi').level, 'owner');
});
test('call: goes through the actions as that member; pages of 50; queue changes are noticed', async (t) => {
  const { login, page, bot, log, music } = await setup(t);
  const p = await page(await login(bot.member)); await until(() => p.last('here'));
  assert.equal((await p.ask('call.play', { q: 'عمرو دياب' })).say, 'تمام *');
  assert.deepEqual(log[0], ['play', { query: 'عمرو دياب' }, bot.member.id, 'web']);
  await p.ask('call.vol', { x: 999 }); assert.deepEqual(log[1][1], { percent: 150 });
  const q = await p.ask('call.queue', { at: 50 }); assert.equal(q.rows.length, 20); assert.equal(q.total, 70);
  assert.equal((await p.ask('call.remove', { i: 0, title: 'other' })).code, 'changed'); assert.equal((await p.ask('call.remove', { i: 0, title: 'Q0' })).ok, true);
  assert.equal((await p.ask('call.library', { at: 100 })).rows.length, 20);
  for (const bad of ['call.constructor', 'call.__proto__', 'x.y', 'here.toString']) assert.equal((await p.ask(bad)).code, 'unknown');
  music.p.paused = true; const n = p.got.length; bot.bus.emit('music.state', { guildId: bot.guild.id }); bot.bus.emit('music.state', { guildId: bot.guild.id });
  await until(() => p.got.length > n); await wait(200); assert.equal(p.got.length, n + 1); assert.equal(p.last('call').paused, true);
});
test('here: terms first, titles only from YouTube, Jarvis can start and stop it', async (t) => {
  const { login, page, bot, opens } = await setup(t);
  const p = await page(await login(bot.member)); await until(() => p.last('here'));
  assert.equal((await p.ask('here.find', { q: 'tamally' })).code, 'terms'); assert.equal(opens.length, 0);
  await p.ask('terms'); await p.ask('here.saved'); assert.equal(opens.at(-1).open, true);
  const r = await p.ask('here.find', { q: 'tamally' }); assert.equal(r.rows[0].kind, 'song');
  await p.ask('here.play', { v: A, title: 'fake title' }); const load = await until(() => p.last('do'));
  assert.deepEqual([load.c, load.value], ['load', A]); assert.equal(p.last('here').list[0].title, 'Tamally Maak'); assert.equal(p.last('here').mine, true);
  assert.equal((await p.ask('here.play', { v: B })).code, 'NO_EMBED');
  bot.bus.emit('music.web', { guildId: bot.guild.id, userId: bot.member.id, cmd: 'pause' }); await until(() => p.last('do').c === 'pause');
  bot.bus.emit('music.web', { guildId: bot.guild.id, userId: bot.member.id, cmd: 'play', query: 'tamally' }); await until(() => p.got.filter((m) => m.c === 'load').length === 2);
  bot.bus.emit('music.web', { guildId: bot.guild.id, userId: bot.member.id, cmd: 'stop' }); await until(() => p.last('do').c === 'stop');
  assert.equal((await p.ask('here.save', { v: A })).ok, true); assert.equal((await p.ask('here.saved')).rows[0].v, A);
  p.ws.close(); await until(() => opens.at(-1).open === false);
});
test('no key: a search from Jarvis explains itself, a pasted link plays', async (t) => {
  const { login, page, bot } = await setup(t, { key: null });
  const p = await page(await login(bot.member)); await until(() => p.last('here')); await p.ask('terms');
  bot.bus.emit('music.web', { guildId: bot.guild.id, userId: bot.member.id, cmd: 'play', query: 'x' }); await until(() => p.last('say')?.q === 'x');
  const r = await p.ask('here.find', { q: `https://music.youtube.com/watch?v=${A}` }); assert.equal(r.rows[0].v, A);
});
test('too fast, broken and oversized messages', async (t) => {
  const { login, page, bot } = await setup(t); const cookie = await login(bot.member);
  const p = await page(cookie); await until(() => p.last('here')); const all = await Promise.all(Array.from({ length: 40 }, () => p.ask('call.stations'))); assert.ok(all.some((x) => x.code === 'fast'));
  p.ws.send('{nope'); assert.equal(await p.closed, 1003);
  const b = await page(cookie); await until(() => b.last('here')); b.ws.send('x'.repeat(5000)); assert.equal(await b.closed, 1009);
});
test('leaving the server, /web logout and /forgetme end every session', async (t) => {
  const { login, page, bot } = await setup(t);
  const p = await page(await login(bot.member)); await until(() => p.last('here')); await p.ask('terms');
  await bot.event('guildMemberRemove', bot.member); assert.equal(await p.closed, 4401);
  const c = await login(bot.member), b = await page(c); await until(() => b.last('here')); await bot.slash('web', { logout: true }, bot.member); assert.equal(await b.closed, 4401); assert.equal(await (await page(c)).closed, 4401);
  const d = await page(await login(bot.member)); await until(() => d.last('here')); await d.ask('here.save', { v: A }); await bot.core.forget(bot.member.id); await d.closed;
  for (const x of ['saved', 'terms', 'sessions', 'links']) assert.equal(bot.db.prepare(`SELECT COUNT(*) AS n FROM webplayer_${x} WHERE user_id = ?`).get(bot.member.id).n, 0);
});
test('/web answers privately; without an address it says so', async (t) => {
  const { bot } = await setup(t, { config: { public_url: 'https://music.example.com' } });
  const i = await bot.slash('web', {}, bot.member); assert.equal(i.replies[0].flags, 64); assert.match(i.replies[0].components[0].components[0].data.url, /^https:\/\/music\.example\.com\/#k=[\w-]{43}$/);
  const r = await bot.act('webplayer.link', {}, bot.member); assert.equal(r.ok, true); assert.match(bot.member.user.dms[0].content, /#k=/); assert.ok(!r.say_ar.includes('http'));
  bot.ctx.config.public_url = 'http://not-secure.example.com'; bot.ctx.config.allow_localhost = false; assert.equal(publicUrl(bot.ctx), null);
  assert.match((await bot.slash('web', {}, bot.member)).text, /HOSTING/);
});
test('saved YouTube data is read again after 25 days and gone after 30', async (t) => {
  const { bot } = await setup(t); const now = Date.now(), day = 86_400_000, add = (v, age) => bot.db.prepare('INSERT INTO webplayer_saved VALUES (?,?,?,?,?,?,?,?)').run('u', v, 'old', 'c', 0, 'song', now, now - age * day);
  add(A, 26); add('gone1234567', 26); add(C, 2); await refreshSaved(bot.ctx, now);
  assert.deepEqual(bot.db.prepare('SELECT video, title FROM webplayer_saved ORDER BY video').all().map((x) => [x.video, x.title]), [[C, 'old'], [A, 'Tamally Maak']]);
});
