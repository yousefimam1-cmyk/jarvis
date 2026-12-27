import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createTestBot, fakeMember, fakeMessage } from '../../core/testkit.js';
import mod from './index.js';
import music, { libraryOf, playerOf } from '../music/index.js';
import { deps, fresh, songHit, songsFor } from './games.js';
import { right, choice, chainWord, lastNumber, plain } from './judge.js';
import { TRIVIA, RIDDLES, RATHER } from './questions.js';
import { tableOf } from './table.js';

const tick = (ms = 5) => new Promise((r) => { setTimeout(r, ms); });
const until = async (f, ms = 4000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`waited too long: ${f}`); await tick(3); } return f(); };
/** A call with Slade, Mesho and a third friend, Jarvis listening, and a mouth that needs `speakMs` for a line. */
async function call({ modules = [mod], config = {}, voice = true, speakMs = 1, mute = false } = {}) {
  const b = await createTestBot({ modules, config: { modules: { party: { pace: 0.02, settle_ms: 900, ...config } } }, quiet: !process.env.LOUD });
  b.third = fakeMember(b.guild, { name: 'Wakeel' }); b.people = [b.owner, b.member, b.third];
  for (const m of b.people) { m.voice.channelId = b.room.id; b.consent.set(m.id, 'listen', true); }
  b.said = []; b.armed = [];
  b.bus.on('speech:say', (e) => { b.said.push(e.text); setTimeout(() => e.done?.(!mute), speakMs); }); b.bus.on('speech:arm', (e) => b.armed.push(e)); b.bus.on('speech:hush', () => b.said.push('<hush>'));
  if (voice) await b.voice.join(b.room, 'speech');
  b.passed = []; b.bus.on('speech:heard', (e) => { if (!e.taken) b.passed.push(e.text); });
  b.speak = (who, text, { woke = false, end = Date.now() } = {}) => { const e = { guildId: b.guild.id, userId: who.id, channelId: b.room.id, text, woke, t: { end } }; b.bus.emit('speech:heard', e); return e; };
  b.start = (name, args = {}, by = b.owner, o = {}) => b.act(`party.${name}`, args, by, { source: 'voice', channel: b.room, ...o });
  b.open = () => until(() => tableOf(b.guild.id)?.window);
  b.table = () => tableOf(b.guild.id);
  b.log = () => b.room.sent.map((m) => m.content).join('\n');
  b.idle = () => until(() => !tableOf(b.guild.id));
  b.answer = () => { const q = b.room.sent.map((m) => m.content).filter((c) => /^❓/.test(c)).at(-1).replace(/^❓ \*\*.*?\*\* /, ''); return TRIVIA.find((x) => x.q === q); };
  return b;
}

test('own questions: well formed, short enough to be read aloud, no doubles', () => {
  assert.ok(TRIVIA.length >= 90 && RIDDLES.length >= 24 && RATHER.length >= 28);
  assert.equal(new Set(TRIVIA.map((x) => x.q)).size, TRIVIA.length);
  for (const x of TRIVIA) { assert.ok(x.q.length <= 120, x.q); assert.ok(right(x.a[0], x.a), x.a[0]); for (const a of x.a) assert.ok(right(a, x.a), `${x.q} ${a}`); }
  for (const x of RIDDLES) { assert.equal(x.clues.length, 4); for (const c of x.clues) assert.ok(!right(c, x.a) || x.a[0] === 'Fall Guys', `${x.a[0]}: ${c}`); }
  for (const [a, b, wa, wb] of RATHER) { assert.equal(choice(`I would ${a}`, wa, wb), 0, a); assert.equal(choice(`I would ${b}`, wa, wb), 1, b); assert.ok(`Would you rather ${a}, or ${b}?`.length <= 190); }
});
test('judge: bent speech, Arabic, numbers; wrong answers and lists do not count', () => {
  const J = ['Jupiter', 'المشتري', 'جوبيتر'];
  for (const s of ['jupiter', 'I think it is Jupiter!', 'jupitar', 'ju piter', 'المشتري', 'جوبيتر']) assert.ok(right(s, J), s);
  for (const s of ['saturn', 'mercury', '', 'jump', 'mars venus earth saturn uranus neptune pluto mercury sun moon star comet dust jupiter gas']) assert.ok(!right(s, J), s);
  assert.equal(lastNumber('two hundred and six'), 206); assert.equal(lastNumber('fifty six'), 56); assert.equal(lastNumber('سته وخمسين'), 56); assert.equal(lastNumber('one hundred twenty'), 120); assert.equal(lastNumber('seven no eight'), 8); assert.equal(lastNumber('nothing'), null);
  assert.ok(right("it's eight", ['Eight', '8'])); assert.ok(!right('eighty', ['Eight', '8'])); assert.ok(!right('one', ['Eight', '8'])); assert.ok(right('seven, no, eight', ['Eight', '8']));
  assert.ok(!right('red', ['Reynolds'])); assert.ok(!right('credit', ['Red']));
  assert.equal(choice('the first one', 'ping', 'phone'), 0); assert.equal(choice('B', 'ping', 'phone'), 1); assert.equal(choice('التاني', 'ping', 'phone'), 1); assert.equal(choice('both', 'ping', 'phone'), null); assert.equal(choice('ping or phone', 'ping', 'phone'), null);
  const used = new Set(['nose']); assert.equal(chainWord('uh, night', 'n', used), 'night'); assert.equal(chainWord('nose', 'n', used), null); assert.equal(chainWord('no', 'n', used), null); assert.equal(chainWord('tiger', 'n', used), null);
});
test('questions are not repeated until most of them were used', () => {
  const all = Array.from({ length: 10 }, (_, i) => i); const a = fresh('g', 'k', all, 4); const b = fresh('g', 'k', all, 3); assert.equal(new Set([...a, ...b]).size, 7); assert.equal(fresh('g', 'k', all, 10).length, 10);
});

test('a full trivia game by voice: wrong, right, nobody, skip, winner; Jarvis stays with the listener', async () => {
  const b = await call(); const r = await b.start('trivia', { rounds: 4 });
  assert.equal(r.ok, true); assert.equal(r.say_en, '');                                   // the game speaks for itself
  await b.open(); assert.match(b.said[0], /^Trivia\. 4 questions\. Just shout/); assert.match(b.log(), /listen to everybody/);
  assert.deepEqual(b.armed.at(-1).userIds.sort(), b.people.map((m) => m.id).sort()); assert.ok(b.armed.at(-1).ms > 0);
  // 1: Mesho wrong, Slade right
  assert.equal(b.speak(b.member, 'definitely a potato').taken, true); const w1 = b.table().window; b.speak(b.owner, b.answer().a[0]);
  await until(() => b.table().window && b.table().window !== w1); assert.match(b.log(), /✅ \*\*Slade\*\*/);
  // 2: Slade again
  const w2 = b.table().window; b.speak(b.owner, `it is ${b.answer().a[0]}`); await until(() => b.table().window && b.table().window !== w2);
  // 3: skipped
  const w3 = b.table().window; assert.equal(b.speak(b.third, 'skip').taken, true); await until(() => b.table().window && b.table().window !== w3); assert.ok(b.said.some((x) => /^Skipped\. It was/.test(x)));
  // 4: silence until the time is over
  await b.idle(); assert.match(b.said.at(-1), /Slade wins with 2/); assert.match(b.log(), /🥇 Slade: 2/);
  assert.equal(b.armed.at(-1).ms, 0);                                                    // nobody is heard without the name any more
  assert.deepEqual(b.voice.current(b.guild.id).owners, ['speech']); assert.deepEqual(b.passed, []);
  assert.match((await b.act('party.scores')).say_en, /Nobody has won/);                  // alone against nobody: no win is counted
  await b.stop();
});
test('two right answers at once: the one who spoke first gets it, also when written down later; a tie within 150 ms pays both', async () => {
  const b = await call(); await b.start('trivia', { rounds: 2 }); await b.open(); const w = b.table().window; const now = Date.now(); const a = b.answer().a[0];
  b.speak(b.member, a, { end: now - 200 }); b.speak(b.owner, a, { end: now - 900 });       // Slade was earlier; his text came later
  await until(() => b.table().window && b.table().window !== w); assert.match(b.log(), /✅ \*\*Slade\*\*/); assert.doesNotMatch(b.log(), /✅ \*\*.*Mesho/);
  const c = b.answer().a[0]; b.speak(b.member, c, { end: 5000 }); b.speak(b.third, c, { end: 5100 }); b.speak(b.member, c, { end: 5100 });
  await b.idle(); assert.match(b.log(), /✅ \*\*Mesho and Wakeel\*\*/); assert.match(b.said.at(-1), /tie between .*, with 1/); await until(() => /Slade: 1/.test(''.concat(b.log())));
  assert.match((await b.act('party.scores')).say_en, /Mesho: 1/); await b.stop();
});
test('two tries per person; what is no answer goes on to the assistant only when his name was said', async () => {
  const b = await call(); await b.start('trivia', { rounds: 1 }); await b.open(); const a = b.answer().a[0];
  const order = b.speak(b.member, 'turn the music down please', { woke: true }); assert.equal(order.taken, undefined); assert.deepEqual(b.passed, ['turn the music down please']);
  assert.equal(b.speak(b.member, 'potato').taken, true); assert.equal(b.speak(b.member, 'tomato').taken, true); assert.equal(b.speak(b.member, a).taken, true);      // third try: too late
  await b.idle(); assert.match(b.log(), /nobody scored/); assert.equal(b.speak(b.owner, 'hello there').taken, undefined); await b.stop();
});
test('stop: by voice, in the middle of a sentence, by the stop command, by typing; nothing goes on afterwards', async () => {
  for (const how of ['voice', 'named', 'slash stop', 'party stop', 'typed', 'typed name']) {
    const b = await call({ speakMs: how === 'voice' ? 60 : 1 }); await b.start('trivia', { rounds: 5 });
    if (how === 'voice') await until(() => b.said.length); else await b.open();
    if (how === 'voice') assert.equal(b.speak(b.member, 'stop the game').taken, true);
    if (how === 'named') { assert.equal(b.speak(b.member, 'stop').taken, true); assert.ok(b.table(), 'a bare "stop" among friends is no order'); b.speak(b.member, 'stop', { woke: true }); }
    if (how === 'slash stop') b.bus.emit('action', { name: 'music.stop', ok: false, guildId: b.guild.id, userId: b.member.id, source: 'slash' });
    if (how === 'party stop') assert.equal((await b.act('party.stop', {}, b.member)).ok, true);
    if (how === 'typed') await b.event('messageCreate', fakeMessage(b.room, 'stop the game', b.member));
    if (how === 'typed name') await b.event('messageCreate', fakeMessage(b.room, 'jarvis stop the game', b.member));
    assert.equal(b.table(), null, how); assert.ok(b.said.includes('<hush>')); const n = b.room.sent.length; const s = b.said.length; await tick(120);
    assert.ok(b.room.sent.length <= n + 1 && b.said.length <= s + 1, how); assert.match(b.log(), /⏹️ Trivia stopped by Mesho/); assert.deepEqual(b.voice.current(b.guild.id).owners, ['speech']);
    assert.equal((await b.act('party.stop')).ok, false); await b.stop();
  }
});
test('/stop reaches the game through the real music module', async () => {
  const b = await call({ modules: [music, mod] }); await b.start('trivia'); await b.open(); await b.slash('stop', {}, b.owner); assert.equal(b.table(), null); await b.stop();
});
test('everybody leaves, Jarvis is thrown out, or moved: the game ends by itself', async () => {
  for (const how of ['empty', 'kicked', 'moved']) {
    const b = await call(); await b.start('whoami'); await b.open();
    if (how === 'empty') for (const m of b.people) { m.voice.channelId = null; await b.event('voiceStateUpdate', { channelId: b.room.id, guild: b.guild, member: m, id: m.id }, { channelId: null, guild: b.guild, member: m, id: m.id }); }
    if (how === 'kicked') b.bus.emit('voice:left', { guildId: b.guild.id, reason: 'kicked' });
    if (how === 'moved') b.bus.emit('voice:moved', { guildId: b.guild.id, from: b.room.id, to: '1' });
    assert.equal(b.table(), null, how); await b.stop();
  }
});
test('no voice left today (text to speech fails), and no speech module at all: the game goes on in the chat', async () => {
  const b = await call({ mute: true }); await b.start('trivia', { rounds: 1 }); await b.open(); b.speak(b.owner, b.answer().a[0]); await b.idle(); assert.match(b.log(), /Slade: 1/); await b.stop();
  const c = await createTestBot({ modules: [mod], config: { modules: { party: { pace: 0.02 } } } }); assert.equal((await c.act('party.trivia', { rounds: 1 }, c.member)).ok, true);
  await until(() => tableOf(c.guild.id)?.window); const q = TRIVIA.find((x) => c.channel.sent.at(-1).content.endsWith(x.q));
  await c.event('messageCreate', fakeMessage(c.channel, q.a[0], c.member)); await until(() => !tableOf(c.guild.id)); assert.match(c.channel.sent.map((m) => m.content).join('\n'), /Mesho: 1/); assert.equal(c.voice.calls.length, 0); await c.stop();
});
test('one game at a time; busy in another room; slash command answers at once', async () => {
  const b = await call(); const i = await b.slash('party', { _sub: 'rather', rounds: 1 }, b.owner); assert.equal(i.deferred, true); assert.match(i.text, /Would you rather/); assert.match((await b.start('trivia')).say_en, /still running/); await b.stop();
  const c = await call(); c.voice.join = async () => { throw Object.assign(new Error('x'), { code: 'BUSY' }); }; assert.match((await c.start('trivia')).say_en, /another room/); assert.equal(c.table(), null); await c.stop();
});
test('who am I: early answers pay more', async () => {
  const b = await call(); await b.start('whoami', { rounds: 2 }); await b.open(); const R = () => RIDDLES.find((x) => x.clues.includes(b.room.sent.at(-1).content.split('💡 ')[1]));
  const w = b.table().window; const r1 = R(); b.speak(b.member, r1.a[0]); await until(() => b.table().window && b.table().window !== w); assert.match(b.log(), /Mesho\*\* · .*\(\+4\)/);
  await until(() => b.room.sent.at(-1).content.includes(R()?.clues[2])); await b.open(); b.speak(b.owner, R().a[0]); await b.idle(); assert.match(b.log(), /Slade\*\* · .*\(\+2\)/); assert.match(b.said.at(-1), /Mesho wins with 4/); await b.stop();
});
test('would you rather: everybody answers once, the odd one out is named, and it goes on at once when all have answered', async () => {
  const b = await call({ config: { pace: 0.3 } }); const t0 = Date.now(); await b.start('rather', { rounds: 1 }); await b.open();
  b.speak(b.owner, 'the first one'); b.speak(b.member, 'first'); b.speak(b.third, 'hmm'); b.speak(b.third, 'second'); await b.idle();
  assert.ok(Date.now() - t0 < 2500); assert.ok(b.said.some((x) => /Only Wakeel picks the second/.test(x)), b.said.join('|')); await b.stop();
});
test('word chain: turns, wrong letters, used words, out, winner; only the one whose turn it is counts', async () => {
  const b = await call(); await b.start('chain'); const out = new Set(); const pool = {}; for (const w of 'apple ear rope elf fan net top pan nut tap pie egg gate end dog girl lamp pen nap pig gum mat tin nod dot ten nest tea arm mug gas sun son oar owl log ice eel van yes sea ink kit key yard'.split(' ')) (pool[w[0]] ??= []).push(w);
  const used = new Set(); let turns = 0;
  while (b.table() && turns++ < 40) {
    const w = await until(() => b.table()?.window || !b.table()); if (w === true) break;
    const [, who, letter] = /👉 \*\*(.+?)\*\*: a word with \*\*(.)\*\*/.exec(b.room.sent.at(-1).content); const m = b.people.find((x) => x.displayName === who); const l = letter.toLowerCase();
    assert.deepEqual(b.armed.at(-1).userIds, [m.id]); assert.ok(!out.has(who));
    const other = b.people.find((x) => x !== m); b.speak(other, `${l}xxx`); assert.equal(b.table().window, w);           // not his turn
    const word = turns > 6 ? null : pool[l]?.find((x) => !used.has(x)); if (word) { used.add(word); b.speak(m, word); } else { out.add(who); b.speak(m, 'pass'); }
    await until(() => b.table()?.window !== w);
  }
  assert.equal(b.table(), null); assert.match(b.log(), /🏁 \*\*Word chain\*\*: \d+ words, \*\*.+\*\* wins/); assert.match((await b.act('party.scores')).say_en, /: 1/); await b.stop();
});
test('guess the song: own library only, no recitation, title 2 points, artist 1, the clip stops, music pauses and comes back', async () => {
  const b = await call({ modules: [music, mod] }); assert.match((await b.start('song')).say_en, /at least 4 songs/);
  const lib = libraryOf(b.ctxOf('music')); const add = (title, artist, d = 200) => { b.db.prepare("INSERT INTO music_tracks (guild_id,file,title,artist,duration,size,mtime,hash,added_at) VALUES (?,?,?,?,?,1,1,?,1)").run(b.guild.id, `/x/${title}`, title, artist, d, title); lib.changed(); };
  add('Blue Sky', 'The Test Band'); add('Red Moon (Official Video)', 'Somebody'); add('نور الصباح', 'فرقة التجربة'); add('Green Hill', null); add('Surah Al-Mulk', 'Reader'); add('سورة الكهف', 'قارئ'); add('Jingle', 'X', 10);
  assert.equal(songsFor(lib, b.guild.id).length, 4);
  const S = { title: 'Red Moon (Official Video)', artist: 'Somebody' }; assert.equal(songHit('is it red moon', S), 2); assert.equal(songHit('somebody', S), 1); assert.equal(songHit('blue moon', S), null); assert.equal(songHit('دي نور الصباح', { title: 'نور الصباح' }), 2);
  let killed = 0; let opened = 0; deps.openPcm = (i, o) => { opened++; assert.ok(o.seek >= 40 && i.file.startsWith('/x/')); return { stream: Readable.from([]), kill() { killed++; } }; };
  const p = playerOf(b.ctxOf('music'), b.guild.id); p.current = { source: 'library', id: 1, title: 'T', artist: 'A', duration: 100, by: 'Slade', by_id: b.owner.id }; p.h = { pause() {}, resume() {}, stop() {}, positionMs: 0 }; p.channelId = b.room.id; await b.voice.join(b.room, 'music');
  const r = await b.start('song', { rounds: 2 }); assert.equal(r.ok, true, r.say_en); assert.equal(p.paused, true);
  await b.open(); const h = b.voice.calls.filter((c) => c[0] === 'play').at(-1)[2]; assert.equal(h.kind, 'sfx');
  const w = b.table().window; const all = ['blue sky', 'red moon', 'نور الصباح', 'green hill']; for (const [i, x] of all.entries()) b.speak(b.people[i % 3], x);
  await until(() => b.table().window && b.table().window !== w); assert.equal(h.ended, true); assert.equal(killed, 1); assert.match(b.log(), /\(\+2\)/);
  b.speak(b.owner, 'stop the game'); assert.equal(b.table(), null); assert.equal(killed, opened); await until(() => !p.paused); await b.stop();
});
test('forget: wins of a person are deleted; plain() is safe with odd input', async () => {
  const b = await call(); b.db.prepare("INSERT INTO party_docs VALUES ('win', ?, ?, ?, 1, '{\"n\":3}')").run(b.guild.id, b.member.id, b.member.id); assert.match((await b.act('party.scores')).say_en, /Mesho: 3/);
  await b.core.forget(b.member.id); assert.match((await b.act('party.scores')).say_en, /Nobody/); assert.equal(plain('**<@1>** ’'), '1'); await b.stop();
});
