// The games themselves. Each is a plain async function that uses the table (table.js); stop() makes every await throw Over.
import { randomInt } from 'node:crypto';
import { ask, say, write, pause, point, ranking, scoreLine, nameOf } from './table.js';
import { right, choice, chainWord, plain } from './judge.js';
import { TRIVIA, RIDDLES, RATHER, STARTERS } from './questions.js';
import { coverage } from '../music/lib/text.js';
import { openPcm } from '../music/lib/audio.js';

export const deps = { openPcm };                       // replaced in tests
const mix = (a) => { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = randomInt(i + 1); [x[i], x[j]] = [x[j], x[i]]; } return x; };
const one = (a) => a[randomInt(a.length)];
/** Items that were not used lately on this server. seen: Map(kind -> array of keys), kept in memory. */
const seen = new Map();
export function fresh(guildId, kind, all, n, keyOf = (x) => x) {
  const k = `${guildId}:${kind}`; const old = seen.get(k) ?? []; const news = all.filter((x) => !old.includes(keyOf(x)));
  const pool = news.length >= n ? mix(news) : [...mix(news), ...mix(all.filter((x) => old.includes(keyOf(x))))];
  const out = pool.slice(0, n); seen.set(k, [...old.filter((x) => !out.some((o) => keyOf(o) === x)), ...out.map(keyOf)].slice(-Math.floor(all.length * 0.7) || undefined));
  return out;
}
const and = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
const YES = ['Yes!', 'Correct!', 'That is it!', 'Right!', 'Exactly!'];
const NOBODY = ['Nobody.', 'No one got it.', 'Tough one.', 'Silence.'];
/** Points for everybody who got it, and the two lines about it. */
function reward(t, hits, n, answer) {
  for (const h of hits) point(t, h.member, n);
  const who = and(hits.map((h) => nameOf(h.member)));
  return { spoken: hits.length > 1 ? `Photo finish! ${who} share it. ${answer}.` : `${one(YES)} ${who}. ${answer}.`, written: `✅ **${who}** · ${answer} (+${n})` };
}
/** Final scores. Returns the winners (none when nobody scored). */
export async function finish(t) {
  const r = ranking(t); const best = r[0]?.n ?? 0; const win = r.filter((s) => s.n === best);
  if (!r.length) { await say(t, 'Game over. Nobody scored. I am not angry, only disappointed.', `🏁 **${t.title}**: nobody scored.`); return []; }
  const names = and(win.map((s) => nameOf(s.member)));
  await say(t, win.length > 1 ? `Game over. A tie between ${names}, with ${best}.` : `Game over. ${names} wins with ${best}!`, `🏁 **${t.title}**\n${scoreLine(t)}`);
  return win.map((s) => s.member);
}
const HOW = (t) => (t.joined && t.ctx.voice.current(t.guildId)?.owners.includes('speech') ? 'Just shout the answer, you do not need my name.' : 'Type the answers in the chat.');
const intro = (t, spoken, more = '') => say(t, `${spoken} ${HOW(t)}`, `🎮 **${t.title}** · ${more}\n🎙️ While a question is open I listen to everybody in the room who allowed voice commands, without my name. Typing works too. Say **stop the game** to end it, **skip** to pass.${t.joined && !t.ctx.voice.current(t.guildId)?.owners.includes('speech') ? '\nTo answer by voice, turn on `/listen` first.' : ''}`);

export async function trivia(t, { rounds = 5, topic }) {
  const list = fresh(t.guildId, `trivia:${topic ?? ''}`, topic ? TRIVIA.filter((x) => x.topic === topic) : TRIVIA, rounds, (x) => x.q);
  await intro(t, `Trivia. ${list.length} questions.`, `${list.length} questions, first right answer wins, two tries each`);
  for (const [i, x] of list.entries()) {
    await say(t, `${i === list.length - 1 && i ? 'Last one. ' : ''}${x.q}`, `❓ **${i + 1}/${list.length}** ${x.q}`);
    const r = await ask(t, { judge: (s) => right(s, x.a), ms: 14_000, repeat: x.q });
    if (r.hits.length) { const w = reward(t, r.hits, 1, x.a[0]); await say(t, w.spoken, w.written); } else await say(t, `${r.passed ? 'Skipped.' : one(NOBODY)} It was ${x.a[0]}.`, `⌛ It was **${x.a[0]}**`);
    await pause(t, 700);
  }
  return finish(t);
}

export async function whoami(t, { rounds = 3 }) {
  const list = fresh(t.guildId, 'riddle', RIDDLES, rounds, (x) => x.a[0]);
  await intro(t, `Who am I? ${list.length} rounds. The earlier you get it, the more points.`, `${list.length} rounds, 4 points on the first clue, 1 on the last`);
  for (const [i, x] of list.entries()) {
    let got = null;
    for (const [k, clue] of x.clues.entries()) {
      const start = k ? '' : `Round ${i + 1}. I am ${x.kind}. `;
      await say(t, start + clue, `${k ? '' : `🕵️ **${i + 1}/${list.length}** I am **${x.kind}**.\n`}💡 ${clue}`);
      const r = await ask(t, { judge: (s) => right(s, x.a), ms: 8000, repeat: clue });
      if (r.hits.length) { got = { r, n: x.clues.length - k }; break; }
    }
    if (got) { const w = reward(t, got.r.hits, got.n, x.a[0]); await say(t, `${w.spoken}${got.n > 1 ? ` ${got.n} points.` : ''}`, w.written); } else await say(t, `${one(NOBODY)} I was ${x.a[0]}.`, `⌛ It was **${x.a[0]}**`);
    await pause(t, 700);
  }
  return finish(t);
}

export async function rather(t, { rounds = 3 }) {
  const list = fresh(t.guildId, 'rather', RATHER, rounds, (x) => x[0]);
  await intro(t, `Would you rather. ${list.length} rounds. Say first or second.`, `${list.length} rounds, everybody answers once: **first** or **second**`);
  for (const [i, [a, b, wa, wb]] of list.entries()) {
    const q = `Would you rather ${a}, or ${b}?`;
    await say(t, q, `🤔 **${i + 1}/${list.length}** Would you rather\n1️⃣ ${a}\n2️⃣ ${b}`);
    const r = await ask(t, { judge: (s) => choice(s, wa, wb), ms: 13_000, first: false, tries: 3, repeat: q });
    const side = [0, 1].map((n) => r.hits.filter((h) => h.value === n).map((h) => nameOf(h.member))); const [x, y] = side.map((s) => s.length);
    const board = `1️⃣ ${and(side[0]) || 'nobody'}\n2️⃣ ${and(side[1]) || 'nobody'}`;
    let line;
    if (!r.hits.length) line = 'No answers. Cowards, all of you.';
    else if (!x || !y) line = r.hits.length === 1 ? `${side[x ? 0 : 1][0]} picks the ${x ? 'first' : 'second'}. Bold.` : `Everybody picks the ${x ? 'first' : 'second'}. Suspicious.`;
    else if (x === y) line = `${x} against ${y}. The room is split.`;
    else line = Math.min(x, y) === 1 ? `Only ${side[x < y ? 0 : 1][0]} picks the ${x < y ? 'first' : 'second'}. Explain yourself.` : `${Math.max(x, y)} against ${Math.min(x, y)} for the ${x > y ? 'first' : 'second'}.`;
    await say(t, line, board); await pause(t, i < list.length - 1 ? 4000 : 500);
  }
  await write(t, '🏁 That was **Would you rather**.');
  return null;
}

export async function chain(t, { ids }) {
  let alive = ids.map((id) => t.guild.members.cache.get(id)); const all = alive.length;
  const used = new Set(); let word = one(STARTERS); used.add(word); let turn = randomInt(all); let round = 0;
  await intro(t, `Word chain. Your word starts with the last letter of the word before. English words, three letters or more. Miss once and you are out.`, `${and(alive.map(nameOf))} · one miss and you are out`);
  await say(t, `I start: ${word}.`, `🔗 **${word}**`);
  while (alive.length > (all > 1 ? 1 : 0) && round++ < 60) {
    const m = alive[turn % alive.length]; const letter = word.at(-1); const here = !t.roomId || m.voice?.channelId === t.roomId;
    const seconds = Math.max(6, 12 - Math.floor(round / alive.length));
    let r = { hits: [] };
    if (here) {
      await say(t, `${nameOf(m)}, ${letter.toUpperCase()}.`, `👉 **${nameOf(m)}**: a word with **${letter.toUpperCase()}** (${seconds} s)`);
      r = await ask(t, { judge: (s) => chainWord(s, letter, used), ms: seconds * 1000, only: [m.id], tries: 3 });
    }
    if (r.hits.length) { word = r.hits[0].value; used.add(word); point(t, m); await write(t, `🔗 **${word}**`); turn++; continue; }
    alive = alive.filter((x) => x !== m); if (alive.length) turn %= alive.length;
    await say(t, here ? `${nameOf(m)} is out.` : null, `💥 **${nameOf(m)}** is out${here ? '' : ' (left the room)'}.`);
  }
  const win = all > 1 ? alive[0] : null; const n = used.size - 1;
  await say(t, win ? `${nameOf(win)} wins! ${n} words.` : `The end. You made ${n} words.`, `🏁 **Word chain**: ${n} words${win ? `, **${nameOf(win)}** wins` : ''}`);
  return win ? [win] : [];
}

const HOLY = /(?:سور[هة]|قرآن|قران|القران|تلاو|اذان|أذان|دعاء|ادعي|أدعي|رقي[هة]|surah|sura\b|quran|koran|adhan|azan\b|ruqya)/i;
/** Songs of the own library that fit the game: named, long enough, and no recitation. */
export const songsFor = (library, guildId) => library.rows(guildId).map((x) => x.r).filter((r) => r.title && r.duration >= 40 && r.duration <= 1200 && !HOLY.test(`${r.artist ?? ''} ${r.title} ${r.album ?? ''} ${r.aliases ?? ''}`));
export function songHit(said, r) {
  const s = plain(said); if (!s || s.split(' ').length > 14) return null;
  const title = r.title.replace(/[([].*?[)\]]/g, ' ').replace(/\b(?:feat|ft)\b.*$/i, ' ').trim() || r.title;
  if (coverage(title, s) >= 0.75) return 2;
  return r.artist && coverage(r.artist, s) >= 0.75 ? 1 : null;
}
export async function song(t, { rounds = 5, songs }) {
  const list = fresh(t.guildId, 'song', songs, rounds, (r) => r.id);
  await intro(t, `Guess the song. ${list.length} songs from our own library.`, `${list.length} songs · title 2 points, artist 1`);
  for (const [i, r] of list.entries()) {
    await say(t, i ? null : 'Here is the first one.', `🎵 **${i + 1}/${list.length}** What is this song?`);
    const src = deps.openPcm({ file: r.file }, { seek: Math.floor(r.duration * (0.2 + randomInt(30) / 100)), gain: r.gain ?? 0 });
    let h = null; t.clip = () => { t.clip = null; h?.stop(); src.kill(); };
    let res; try { h = t.ctx.voice.play(t.guildId, src.stream, { kind: 'sfx', type: 'raw', volume: t.ctx.config.clip_volume ?? 0.5 }); res = await ask(t, { judge: (s) => songHit(s, r), ms: 20_000, tries: 4 }); } finally { t.clip?.(); }
    const name = r.artist ? `${r.title}, by ${r.artist}` : r.title;
    if (res.hits.length) { for (const x of res.hits) point(t, x.member, x.value); const who = and(res.hits.map((x) => nameOf(x.member))); await say(t, `${one(YES)} ${who}. ${name}.`, `✅ **${who}** · ${name} (+${res.hits[0].value})`); } else await say(t, `${res.passed ? 'Skipped.' : one(NOBODY)} It was ${name}.`, `⌛ It was **${name}**`);
    await pause(t, 700);
  }
  return finish(t);
}
