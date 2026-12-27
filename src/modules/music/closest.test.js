// /radio, no Quran stations, and the closest thing instead of "I do not have it".
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestBot } from '../../core/testkit.js';
import mod, { deps, libraryOf, playerOf } from './index.js';
import watch from '../watch/index.js';
import { match } from '../assistant/matcher.js';
import { STATIONS } from './stations.js';
import { CLEAR, closest } from './closest.js';
import * as S from './sources.js';
import * as R from './radio.js';

const row = (artist, title, i) => ({ r: { id: i, artist, title, aliases: '', plays: 0 } });
const SONGS = [['Eminem, Juice WRLD', 'Godzilla (feat. Juice WRLD)'], ['Yeat', 'Kant r\u00eblax'], ['Post Malone, Swae Lee', 'Sunflower - Spider-Man: Into the Spider-Verse'], ['Imagine Dragons', 'Demons'], ['Coldplay', 'Yellow'], ['Lil Uzi Vert', 'Celebration Station'], ['Lil Uzi Vert', 'Lotus']];
const rows = SONGS.map(([a, t], i) => row(a, t, i));
const st = (name, more = {}) => ({ stationuuid: `${name}-id`, name, url_resolved: `http://radio.test/${encodeURIComponent(name)}`, homepage: '', country: 'Egypt', countrycode: 'EG', tags: '', hls: 0, clickcount: 50, ...more });
const net = (f) => ({ fetchFn: async (u) => { const x = await f(new URL(u)); if (x === undefined) throw new Error('no network in tests'); return { ok: true, json: async () => x }; } });
const dir = (list) => net((u) => (u.pathname === '/json/servers' ? [{ name: 'de1.api.radio-browser.info' }] : u.pathname === '/json/stations/search' ? (typeof list === 'function' ? list(u.searchParams) : list) : undefined));

test('closest: heard wrongly, other alphabet, wrong singer, part of the title, same singer', () => {
  for (const [q, want] of [['god zilla', 'Godzilla'], ['got zilla eminem', 'Godzilla'], ['sun flower post malone', 'Sunflower'], ['يلو كولدبلاي', 'Yellow'], ['كانت ريلاكس', 'Kant'], ['yelow', 'Yellow']]) {
    const c = closest(rows, q); assert.ok(c.how === 'title' && c.row.title.startsWith(want), `${q}: ${c.row.title} ${c.score}`);
  }
  const d = closest(rows, 'demons by drake'); assert.equal(d.row.title, 'Demons'); assert.ok(d.score < CLEAR, 'another singer is said');
  const a = closest(rows, 'lil uzi just wanna rock', () => 0); assert.equal(a.how, 'artist'); assert.equal(a.row.artist, 'Lil Uzi Vert');
  assert.equal(closest(rows, 'blinding lights').how, null);
  assert.deepEqual(closest([], 'x'), { row: null, score: 0, how: null });
});
test('no Quran radio: list, search, autocomplete; a surah still is one', async () => {
  assert.ok(!STATIONS.some((s) => R.QURAN.test([s.id, s.name, s.en, ...s.alias].join(' '))));
  const list = [st('Quran Radio'), st('Nile Station', { tags: 'coran,islam' }), st('إذاعة القرآن الكريم'), st('Koran FM'), st('Coran Mp3'), st('إذاعة ياسر الدوسري', { url_resolved: 'https://qurango.net/radio/yasser' }), st('القارئ علي الحذيفي'), st('Nile FM')];
  assert.deepEqual((await R.radioSearch('radio egypt', dir(list))).map((s) => s.title), ['Nile FM']);
  assert.deepEqual((await R.suggest('quran fm test', dir(list))).map((s) => s.name), []);
  for (const q of ['Corante', 'Nogoum FM', 'Securano']) assert.ok(!R.QURAN.test(q) || q === 'Securano', q);
});
test('requests without a name', () => {
  for (const q of ['some music', 'a song', 'music', 'something good', 'random song', 'اغنية', 'مزيكا حلوة']) assert.ok(S.anyMusic(q), q);
  for (const q of ['something just like this', 'music sounds better with you', 'fien']) assert.ok(!S.anyMusic(q), q);
  for (const q of ['some radio', 'radio', 'the radio', 'راديو', '']) assert.ok(S.anyRadio(q), q);
  for (const q of ['radio egypt', 'on the radio', 'radio ga ga']) assert.ok(!S.anyRadio(q), q);
  assert.ok(S.asksRadio('nogoum radio')); assert.ok(!S.asksRadio('video killed the radio'));
});
test('voice phrases for the radio', () => {
  const c = { members: [], channels: [], spoken: true };
  for (const [say, want] of [['play nogoum radio', 'nogoum'], ['radio egypt', 'egypt'], ['play radio jazz', 'jazz'], ['put on some radio', undefined], ['play some radio', undefined], ['شغل راديو نجوم', 'نجوم'], ['شغل راديو', undefined]]) {
    const h = match(say, c)?.calls?.[0]; assert.equal(h?.name, 'music.radio', say); assert.equal(h.args.station, want, say);
  }
  assert.equal(match('stop the radio', c).calls[0].name, 'music.stop');
  assert.equal(match('what radio stations do you have', c).calls[0].name, 'music.stations');
});

async function setup(answer, { songs = SONGS, dead = [] } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jm3-')), old = { ...deps };
  test.after(() => { Object.assign(deps, old); fs.rmSync(tmp, { recursive: true, force: true }); });
  Object.assign(deps, { timing: { panelMs: 5, idleMs: 60_000, aloneMs: 60_000, suggestMs: 60 }, random: () => 0, openTrack: async () => ({ stream: Readable.from([]), kill() {}, error: null }), api: net(answer),
    open: async (u) => { if (dead.some((d) => u.includes(d))) throw new Error('dead'); return { res: Readable.from([Buffer.from('x')]), headers: { 'content-type': 'audio/mpeg' } }; } });
  const b = await createTestBot({ modules: [mod, watch], config: { data_dir: tmp, modules: { music: { scan_minutes: 0 } } } });
  for (const m of [b.owner, b.member]) m.voice.channelId = b.room.id;
  const L = libraryOf(b.ctx), g = b.guild.id;
  const list = songs.map(([artist, title], i) => ({ id: i + 1, artist, title, aliases: '', plays: 0, duration: 100, file: `/x/${i}.mp3`, gain: 0 }));
  const { tokens } = await import('./lib/text.js');
  L.cache.set(g, list.map((r) => ({ r, title: tokens(r.title), all: tokens(`${r.artist} ${r.title}`) })));
  return { b, p: playerOf(b.ctx, g), say: async (q, action = 'play') => { const r = await b.act(`music.${action}`, action === 'play' ? { query: q } : q === null ? {} : { station: q }, b.member, { source: 'voice' }); return r; } };
}
const DIRECTORY = (p) => {
  if (p.get('countrycode') === 'EG') return [st('Nogoum FM', { clickcount: 900 }), st('Quran Cairo', { clickcount: 9999 }), st('Nile FM')];
  if (p.get('tag') === 'jazz') return [st('Smooth Jazz', { tags: 'jazz' })];
  return [st('Nogoum FM'), st('Quran Radio')].filter((s) => s.name.toLowerCase().includes(p.get('name') ?? '-'));
};
const audius = (list) => (u) => (u.hostname === 'api.audius.co' ? { data: list } : u.pathname === '/json/servers' ? [] : u.pathname === '/json/stations/search' ? DIRECTORY(u.searchParams) : undefined);
const song = (title, name) => ({ id: title, title, user: { name }, permalink: '/x', duration: 100, play_count: 5, is_streamable: true });

test('play: exact and clear are not announced, a guess is, never "I do not have it"', async () => {
  const { b, p, say } = await setup(audius([song('FE!N', 'Travis Scott'), song('Night Lights', 'Somebody')]));
  const guess = /^I could not find .+, so here is \*\*/;
  let r = await say('demons'); assert.equal(r.say_en, 'Playing **Imagine Dragons - Demons**');
  await b.act('music.stop', {}, b.owner);
  r = await say('god zilla'); assert.match(r.say_en, /^Playing .*Godzilla/);
  await b.act('music.stop', {}, b.owner);
  r = await say('fien'); assert.match(r.say_en, /^Playing .*FE!N/);
  await b.act('music.stop', {}, b.owner);
  for (const [q, want] of [['demons by drake', /Demons/], ['lil uzi just wanna rock', /Lil Uzi Vert/], ['blinding lights', /Night Lights/], ['zzyzx qwrtp', /\*\*.+ - .+\*\*/], ['some jazz thing nobody knows', /Smooth Jazz/]]) {
    r = await say(q); assert.ok(r.ok, q); assert.match(r.say_en, guess, q); assert.match(r.say_en, want, q); assert.ok(r.say_ar.includes('ملقتش'), q);
    await b.act('music.stop', {}, b.owner);
  }
  assert.equal(p.current, null);
  r = await say('surah 115'); assert.equal(r.ok, false, 'no song instead of a surah');
  r = await say('quran radio'); assert.equal(r.ok, false); assert.match(r.say_en, /surah/); assert.equal(p.current, null);
  await b.stop();
});
test('"play some music" and "play a song" start the mixed library', async () => {
  const { b, p, say } = await setup(audius([]));
  for (const q of ['some music', 'a song', 'اغنية']) {
    const r = await say(q); assert.ok(r.ok, q); assert.match(r.say_en, /^Playing/); assert.equal(p.queue.length, SONGS.length - 1); await b.act('music.stop', {}, b.owner);
  }
  for (const q of ['play some music', 'play a song']) {
    const h = match(q, { members: [], channels: [], spoken: true }).calls[0]; const r = await b.act(h.name, h.args, b.member, { source: 'voice' });
    assert.ok(r.ok, q); assert.ok(p.current, q); await b.act('music.stop', {}, b.owner);
  }
  await b.stop();
});
test('/radio: name, country, kind, closest, popular one that works, a song called station', async () => {
  const { b, p, say } = await setup(audius([]), { dead: ['radiohits882'] });
  for (const [q, want] of [['nogoum', 'Nogoum FM'], ['egypt', 'Nogoum FM'], ['jazz', 'Smooth Jazz'], ['mbcfm', 'إم بي سي إف إم'], ['celebration', 'Celebration Station']]) {
    const r = await say(q, 'radio'); assert.ok(r.ok, q); assert.doesNotMatch(r.say_en, /could not/, q); assert.equal(p.current.title, want === 'إم بي سي إف إم' ? STATIONS.find((s) => s.id === 'mbcfm').name : want, q);
    await b.act('music.stop', {}, b.owner);
  }
  let r = await say(null, 'radio'); assert.ok(r.ok); assert.equal(p.current.stationId, 'mixfm', 'the first one that answers'); await b.act('music.stop', {}, b.owner);
  r = await say('nogom', 'radio'); assert.equal(p.current.title, 'Nogoum FM'); assert.match(r.say_en, /^I could not find nogom, so here is/); await b.act('music.stop', {}, b.owner);
  r = await say('xqzv', 'radio'); assert.match(r.say_en, /^I could not find xqzv, so here is/); await b.act('music.stop', {}, b.owner);
  const i = await b.slash('radio', { station: 'jazz' }, b.member); assert.match(i.text, /Smooth Jazz/);
  const s = await b.act('music.stations', {}, b.member); assert.doesNotMatch(s.say_en, /quran|قرآن/i);
  await b.stop();
});
test('a saved 24/7 Quran station does not come back, a surah in the queue does', async () => {
  const { b } = await setup(audius([])), id = 'other-guild';
  b.ctx.db.kv('music').set(`player:${id}`, { always: { channelId: 'c', track: { title: 'x', stationId: 'quran', live: true } }, current: null, queue: [{ source: 'quran', title: 'سورة الكهف', quran: true, live: false }, { title: 'Quran Radio', live: true }] });
  const p = playerOf(b.ctx, id); assert.equal(p.always, null);
  assert.deepEqual(p.saved?.queue?.map((t) => t.title) ?? p.queue.map((t) => t.title), ['سورة الكهف']);
  await b.stop();
});
test('every answer and command description has its Arabic text', async () => {
  const src = fs.readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  const blank = [...src.matchAll(/\b(?:R|NO)\(\s*(['`])((?:(?!\1).)*)\1\s*,/g)].filter((m) => !/[\u0600-\u06FF]/.test(m[2])).map((m) => m[0]);
  assert.deepEqual(blank, []);
  const { b } = await setup(audius([]));
  for (const c of mod.commands) assert.match(c.data.description, /[\u0600-\u06FF]/, c.data.name);
  assert.match((await b.act('music.leave', {}, b.owner)).say_ar, /[\u0600-\u06FF]/);
  await b.act('music.play', { query: 'demons' }, b.owner);
  b.ctx.voice.kick ??= () => {};        // the test voice has none
  const out = await b.act('music.leave', {}, b.owner); assert.ok(out.ok, JSON.stringify(out)); assert.match(out.say_ar, /[\u0600-\u06FF]/);
  await b.stop();
});
test('/radio autocomplete: own and directory stations, in time, no Quran', async () => {
  let slow = false; const base = audius([]);
  const { b } = await setup((u) => (slow ? new Promise((ok) => { setTimeout(() => ok(base(u)), 300); }) : base(u)));
  const ask = async (v) => (await b.slash('radio', { _value: v, station: v }, b.member, { kind: 'autocomplete' })).responded;
  assert.equal((await ask('')).length, STATIONS.length);
  const one = await ask('nogou'); assert.deepEqual(one.map((x) => x.value), ['rb:Nogoum FM-id']);
  assert.ok((await ask('lofi')).some((x) => x.value === 'lofi'));
  assert.ok(!(await ask('quran')).some((x) => x.value.startsWith('rb:')));
  slow = true; const at = Date.now(); const late = await ask('nile'); assert.ok(Date.now() - at < 250); assert.deepEqual(late, [{ name: 'nile', value: 'nile' }]);
  await b.stop();
});
