import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createTestBot } from '../../core/testkit.js';
import mod, { deps } from './index.js';
import watch from '../watch/index.js';
import { match } from '../assistant/matcher.js';
import * as S from './sources.js';
import * as M from './more.js';
import * as R from './radio.js';
import { openUrl } from './lib/net.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const st = (name, more = {}) => ({ stationuuid: `${name}-id`, name, url_resolved: `http://radio.test/${encodeURIComponent(name)}`, homepage: '', country: 'Egypt', countrycode: 'EG', tags: '', hls: 0, clickcount: 50, ...more });
const file = (type, body = 'x') => () => ({ res: Readable.from([Buffer.from(body)]), headers: { 'content-type': type } });
/** files: address -> file(). Anything else is refused, as a private address would be. */
const opener = (files, seen = []) => async (u) => { seen.push(u); const f = files[u] ?? (u.startsWith('http://radio.test/') && !(u in files) ? file('audio/mpeg') : null); if (!f) throw Object.assign(new Error('PRIVATE'), { code: 'PRIVATE' }); return { url: u, ...f() }; };
const net = (f) => ({ fetchFn: async (u) => { const x = f(new URL(u)); if (x === undefined) throw new Error(`no network in tests: ${u}`); if (x?.status) return { ok: false, status: x.status, headers: new Map() }; return { ok: true, json: async () => x }; } });
const stations = (list) => net((u) => (u.pathname === '/json/servers' ? [{ name: 'de1.api.radio-browser.info' }, { name: 'evil.test' }] : u.hostname === 'de1.api.radio-browser.info' && u.pathname === '/json/stations/search' ? (typeof list === 'function' ? list(u.searchParams) : list) : undefined));

test('radio: names, countries and kinds; nothing that is only similar', async () => {
  const go = async (q, list, o = {}) => (await R.radioSearch(q, { ...stations(list), ...o }))[0]?.title ?? null;
  const all = [st('Megarock Radio', { clickcount: 900 }), st('Nogoum Cairo FM', { clickcount: 800 }), st('Nogoum FM'), st('La Mega 97.9'), st('SomaFM Nogoum FM', { url_resolved: 'https://ice1.somafm.com/x' }), st('BBC', { hls: 1 })];
  assert.equal(await go('Nogoum FM', all), 'Nogoum FM');
  assert.equal(await go('نجوم اف ام', all), 'Nogoum FM');
  assert.equal(await go('mega fm', all), null);
  assert.equal(await go('radio bbc', all), null);
  assert.equal(await go('bbc radio 1', [st('BBC Radio 1 Dance')]), null);
  assert.equal(await go('Nogoum', all, { exact: true }), 'Nogoum FM');
  assert.equal(await go('Nogoum', [st('Nogoum FM', { clickcount: 2 })], { exact: true }), null);
  assert.deepEqual(R.wish('radio egypt'), { code: 'EG', tag: null, rest: '' });
  assert.deepEqual(R.wish('راديو السعودية'), { code: 'SA', tag: null, rest: '' });
  assert.deepEqual(R.wish('saudi quran radio'), { code: 'SA', tag: 'quran', rest: 'quran' });
  assert.equal(await go('radio egypt', (p) => (p.get('countrycode') === 'EG' ? all : [])), 'Megarock Radio');
  assert.equal(await go('saudi quran radio', (p) => (p.get('countrycode') === 'SA' ? [st('MBC'), st('إذاعة القرآن الكريم')] : [])), 'إذاعة القرآن الكريم');
  assert.equal(await go('radio jazz', (p) => (p.get('tag') === 'jazz' ? [st('Classic Vinyl', { clickcount: 999 }), st('101 Smooth Jazz')] : [])), '101 Smooth Jazz');
  assert.equal((await R.radioSearch('radio quran', stations([st('Quran Radio')])))[0].quran, true);
  for (const q of ['radio egypt', 'egyptian radio', 'jazz radio', 'Nogoum FM', 'راديو مصر', 'إذاعة القرآن']) assert.ok(S.wantsRadio(q), q);
  for (const q of ['on the radio', 'video killed the radio', 'kant change', 'egypt', 'jazz']) assert.ok(!S.wantsRadio(q), q);
  assert.equal(S.findStation('radio egypt', { exact: false }), null);
  assert.equal(S.findStation('quran radio').stationId, 'quran');
});
test('radio: only a station that answers now; playlists are opened with the same checks', async () => {
  const two = [st('Nile FM', { clickcount: 90, url_resolved: 'http://radio.test/dead' }), st('Nile FM', { stationuuid: 'b', url_resolved: 'http://radio.test/live.m3u' })];
  const seen = [];
  const files = { 'http://radio.test/dead': file('text/html'), 'http://radio.test/live.m3u': file('audio/x-mpegurl', '#EXTM3U\nhttp://127.0.0.1/secret\nfile:///etc/passwd\nhttp://radio.test/ok\n'), 'http://radio.test/ok': file('audio/aacp') };
  const [t] = await R.radioSearch('nile fm', { ...stations(two), open: opener(files, seen) });
  assert.equal(t.url, 'http://radio.test/live.m3u');
  assert.ok(seen.includes('http://127.0.0.1/secret') && !seen.some((x) => x.startsWith('file:')));
  const open = opener({ ...files, 'http://radio.test/a.pls': file('audio/x-scpls', '[playlist]\nFile1=http://radio.test/ok\n'), 'http://radio.test/hls': file('application/vnd.apple.mpegurl', '#EXTM3U\n#EXT-X-VERSION:3\nhttp://radio.test/ok\n'), 'http://radio.test/loop': file('audio/x-mpegurl', 'http://radio.test/loop\n') });
  assert.equal((await R.openLive('http://radio.test/a.pls', open)).headers['content-type'], 'audio/aacp');
  await assert.rejects(R.openLive('http://radio.test/hls', open), { code: 'HLS' });
  await assert.rejects(R.openLive('http://radio.test/loop', open), { code: 'NOT_AUDIO' });
  await assert.rejects(R.openLive('http://169.254.169.254/x.m3u', openUrl), { code: 'PRIVATE' });
});

const FEED = `<rss><channel><title>Serial</title>
<item><title>Trailer</title><pubDate>Thu, 24 Dec 2026 10:00:00 GMT</pubDate><itunes:episodeType>trailer</itunes:episodeType><enclosure url="https://cdn.test/t.mp3" type="audio/mpeg"/></item>
<item><title><![CDATA[Ep 2: Salt & Sand]]></title><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate><itunes:episode>2</itunes:episode><itunes:duration>1:02:03</itunes:duration><link>https://serial.test/2</link><enclosure length="1" type="audio/mpeg" url="https://cdn.test/2.mp3?a=1&amp;b=2"/></item>
<item><title>Ep 1: The Alibi</title><pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate><itunes:duration>120</itunes:duration><enclosure url="https://cdn.test/1.mp3" type="audio/mpeg"/></item>
<item><title>Video</title><pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate><enclosure url="https://cdn.test/v.mp4" type="video/mp4"/></item>
<item><title>Bad</title><pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate><enclosure url="file:///etc/passwd" type="audio/mpeg"/></item>
<item><title>cut off`;
const SHOWS = { results: [{ collectionName: 'Wormwood: A Serial Mystery', feedUrl: 'https://f.test/w' }, { collectionName: 'Serial', feedUrl: 'https://f.test/serial' }, { collectionName: 'Serial Killers', feedUrl: 'https://f.test/k' }] };
test('podcasts: what was asked, the right show, the right episode', async () => {
  const p = (q) => { const x = M.special(q); return x && [x.kind, x.show, x.n, x.about]; };
  assert.deepEqual(p('the latest episode of Serial'), ['podcast', 'Serial', null, null]);
  assert.deepEqual(p('latest episode of the daily podcast'), ['podcast', 'the daily', null, null]);
  assert.deepEqual(p('podcast serial'), ['podcast', 'serial', null, null]);
  assert.deepEqual(p('episode 12 of serial'), ['podcast', 'serial', 12, null]);
  assert.deepEqual(p('serial podcast episode 3'), ['podcast', 'serial', 3, null]);
  assert.deepEqual(p('serial podcast episode about the alibi'), ['podcast', 'serial', null, 'the alibi']);
  assert.deepEqual(p('آخر حلقة من بودكاست فنجان'), ['podcast', 'فنجان', null, null]);
  assert.deepEqual(p('الحلقة ١٢ من فنجان'), ['podcast', 'فنجان', 12, null]);
  for (const q of ['kant change', 'last christmas', 'episode', 'podcast', 'https://x.test/podcast.mp3', 'the last of us']) assert.equal(p(q), null, q);
  assert.equal(M.bestShow('serial', SHOWS.results).feedUrl, 'https://f.test/serial');
  assert.equal(M.bestShow('joe rogan', [{ collectionName: 'The Joe Rogan Experience', feedUrl: 'https://f.test/j' }]).feedUrl, 'https://f.test/j');
  assert.equal(M.bestShow('joe rogan', [{ collectionName: 'A Fan Talks About Joe Rogan And Many Other Things', feedUrl: 'https://f.test/j' }]), null);
  const list = M.episodes(FEED);
  assert.deepEqual(list.map((e) => e.title), ['Trailer', 'Ep 2: Salt & Sand', 'Ep 1: The Alibi']);
  assert.equal(M.pickEpisode(list, {}).duration, 3723);
  assert.equal(M.pickEpisode(list, { n: 1 }).title, 'Ep 1: The Alibi');
  assert.equal(M.pickEpisode(list, { n: 9 }), null);
  assert.equal(M.pickEpisode([{ title: 'Preview - Ep. 1', at: 9, kind: 'bonus' }, { title: 'Ep. 1', at: 1, kind: 'full' }], { n: 1 }).title, 'Ep. 1');
  assert.equal(M.pickEpisode(list, { about: 'alibi' }).title, 'Ep 1: The Alibi');
  const o = { ...net((u) => (u.hostname === 'itunes.apple.com' ? SHOWS : undefined)), open: opener({ 'https://f.test/serial': file('application/rss+xml', FEED) }) };
  const [t] = await M.openSpecial(M.special('latest episode of serial'), o);
  assert.equal(t.url, 'https://cdn.test/2.mp3?a=1&b=2');
  assert.equal(t.artist, 'Serial');
  assert.deepEqual(await M.openSpecial(M.special('podcast nobody made this'), o), []);
});
test('surahs and audiobooks', async () => {
  for (const [q, n] of [['surah al kahf', 18], ['سورة الكهف', 18], ['سوره يس', 36], ['surat yaseen', 36], ['سورة ياسين', 36], ['surah al-baqarah', 2], ['surah alfatiha', 1], ['surah an nas', 114], ['surah an nisa', 4], ['surah rahman', 55], ['سورة آل عمران', 3], ['surah 112', 112], ['سورة الناس', 114], ['سورة النساء', 4], ['surah al mulk', 67], ['surah al alaq', 96], ['سورة ق', 50], ['surah quraish', 106], ['surah al ala', 87], ['quran surah maryam', 19]]) assert.equal(M.special(q)?.n, n, q);
  for (const q of ['surah 115', 'surah blinding lights']) assert.equal(M.special(q).n, null, q);
  assert.equal(M.special('sura'), null);
  const [t] = await M.openSpecial(M.special('سورة الكهف بصوت عبد الباسط'), {});
  assert.match(t.url, /^https:\/\/cdn\.islamic\.network\/.*abdulbasitmurattal\/18\.mp3$/); assert.equal(t.quran, true);
  assert.deepEqual(await M.openSpecial(M.special('surah kahf by somebody else'), {}), []);
  assert.deepEqual(M.special('audiobook art of war chapter 2'), { kind: 'book', title: 'art of war', by: null, n: 2 });
  const o = net((u) => (u.searchParams.get('id') ? { books: [{ sections: [{ section_number: '2', title: 'Two', listen_url: 'https://www.archive.org/2.mp3', playtime: '60' }, { section_number: '1', title: 'One', listen_url: 'https://www.archive.org/1.mp3', playtime: '50' }] }] } : { books: [{ id: 1, title: 'Art of War in the Middle Ages', num_sections: '3' }, { id: 2, title: 'Art of War (version 2)', num_sections: '2', authors: [{ first_name: 'Sun', last_name: 'Tzu' }] }] }));
  assert.deepEqual((await M.openSpecial(M.special('audiobook the art of war by sun tzu'), o)).map((x) => x.title), ['One', 'Two']);
  assert.deepEqual((await M.openSpecial(M.special('audiobook art of war chapter 2'), o)).map((x) => x.title), ['Two']);
  assert.deepEqual(await M.openSpecial(M.special('audiobook art'), o), []);
  assert.deepEqual(await M.openSpecial(M.special('audiobook art of war by jane austen'), o), []);
});
test('free music: licensed files only, and never a namesake', async () => {
  const page = (title, more = {}, cat = 'Piano music') => ({ index: 1, title: `File:${title}`, imageinfo: [{ mime: 'application/ogg', duration: 300, url: 'https://upload.wikimedia.org/a.ogg', descriptionurl: 'https://commons.wikimedia.org/wiki/a', extmetadata: { LicenseShortName: { value: 'Public domain' }, Categories: { value: cat }, Artist: { value: '<a href="x">Beethoven</a>' } }, ...more }] });
  const commons = async (q, ...pages) => (await M.commonsSearch(q, net(() => ({ query: { pages } })))).map((t) => t.title);
  assert.deepEqual(await commons('moonlight sonata', page('Beethoven_Moonlight_Sonata.ogg'), page('Moonlight sonata.mid', { mime: 'audio/midi' }), page('Moonlight sonata short.ogg', { duration: 9 }), page('Moonlight sonata x.ogg', {}, 'Birds'), page('Moonlight sonata y.ogg', { url: 'https://evil.test/a.ogg' }), page('Moonlight sonata remix.ogg')), ['Beethoven Moonlight Sonata']);
  assert.deepEqual(await commons('hello', page('Hello.ogg')), []);
  let calls = 0; // a service that says "too many" is left alone
  const busy = net(() => { calls++; return { status: 429 }; });
  await assert.rejects(M.commonsSearch('moonlight sonata', busy));
  assert.deepEqual(await M.commonsSearch('moonlight sonata', busy), []); assert.equal(calls, 1);
});
test('/play and the voice phrases reach the new sources; a slow or broken site does not hold it up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jm2-')), old = { ...deps }, played = [], hang = [];
  test.after(() => { hang.forEach(clearTimeout); Object.assign(deps, old); fs.rmSync(dir, { recursive: true, force: true }); });
  const answer = (u) => (u.hostname === 'itunes.apple.com' ? SHOWS : u.pathname === '/json/stations/search' ? [st('Nogoum FM')] : undefined);
  const f = net(answer).fetchFn;
  Object.assign(deps, { timing: { panelMs: 5, idleMs: 60_000, aloneMs: 60_000 }, openTrack: async (t) => { played.push(t.title); return { stream: Readable.from([]), kill() {}, error: null }; }, open: opener({ 'https://f.test/serial': file('application/rss+xml', FEED) }), api: { fetchFn: (u) => (String(u).includes('audius') ? new Promise((ok) => { hang.push(setTimeout(ok, 60_000)); }) : f(u)) } });
  const b = await createTestBot({ modules: [mod, watch], config: { data_dir: dir, modules: { music: { scan_minutes: 0 } } } });
  for (const m of [b.owner, b.member]) m.voice.channelId = b.room.id;
  const c = { members: [], channels: [] };
  for (const [say, want] of [['play nogoum fm', 'Nogoum FM'], ['play quran radio', 'إذاعة القرآن الكريم من القاهرة'], ['play the latest episode of serial', 'Ep 2: Salt & Sand'], ['play podcast serial', 'Ep 2: Salt & Sand'], ['شغل سورة الكهف', 'سورة الكهف'], ['play surah al kahf', 'سورة الكهف'], ['play nogoum', 'Nogoum FM']]) {
    const h = match(say, c)?.calls?.[0];
    assert.equal(h?.name, 'music.play', say);
    played.length = 0; const at = Date.now();
    const r = await b.act('music.play', h.args, b.member);
    assert.ok(r.ok, `${say}: ${r.say_en}`); assert.match(r.say_en, new RegExp(want.replace(/[&:]/g, '.')), say); assert.ok(Date.now() - at < 4000, say);
    await b.act('music.stop', {}, b.owner);
  }
  const no = await b.act('music.play', { query: 'a song that nobody has' }, b.member);
  assert.equal(no.code, 'missing');
  hang.forEach(clearTimeout);
});
