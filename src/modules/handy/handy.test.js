import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestBot } from '../../core/testkit.js';
import mod, { currency } from './index.js';
import { calc, tidy } from './calc.js';
import utility, { tick } from '../utility/index.js';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
test('calculator', () => {
  for (const [s, v] of [['12 * 8', 96], ['15% of 240', 36], ['15 percent of 240', 36], ['2 + 3 * 4', 14], ['(2+3)*4', 20], ['2^3^2', 512], ['-2^2', -4], ['sqrt(81)', 9], ['1,000 + 1', 1001], ['7 x 6 =', 42], ['0.1+0.2', 0.3], ['٣ + ٤', 7], ['10 / 4', 2.5], ['3 times 4 plus 1', 13]]) assert.equal(Number(tidy(calc(s))), v, s);
  for (const s of ['', 'hello', '2 +', '1/0', 'process.exit()', '(((', '('.repeat(100), '9'.repeat(200), '2 3']) assert.equal(calc(s), null, s);
});
test('currency names', () => { for (const [s, c] of [['dollars', 'USD'], ['Riyals', 'SAR'], ['egyptian pounds', 'EGP'], ['pounds', 'EGP'], ['ريال', 'SAR'], ['chf', 'CHF'], ['bananas', null]]) assert.equal(currency(s), c, s); });
const answers = { geo: { results: [{ id: 1, name: 'Cairo', latitude: 30, longitude: 31 }] }, rates: { result: 'success', rates: { USD: 1, SAR: 3.75, EGP: 50 } }, now: { current: { temperature_2m: 21.4, apparent_temperature: 25, weather_code: 1 }, daily: { temperature_2m_max: [27], temperature_2m_min: [15], precipitation_probability_max: [40] } } };
test('weather and money: right hosts, timeouts, cached, kind words when a service is down', async () => {
  const seen = []; let down = false; const fetchFn = async (u, o) => { seen.push(u); assert.ok(o.signal); if (down) throw new Error('down'); return { ok: true, json: async () => (/geocoding/.test(u) ? (/Nowhere/.test(u) ? {} : answers.geo) : /er-api/.test(u) ? answers.rates : answers.now) }; };
  const b = await createTestBot({ modules: [mod], config: { modules: { handy: { fetchFn } } } });
  assert.equal((await b.act('handy.weather', { city: 'cairo today' })).say_en, 'Cairo: 21 degrees and partly cloudy, feels like 25. Today between 15 and 27, 40 percent chance of rain.'); assert.match(seen[0], /name=cairo$/); await b.act('handy.weather', { city: 'cairo' }); assert.equal(seen.length, 2);
  assert.match((await b.act('handy.weather', { city: 'Nowhere' })).say_en, /cannot find/); await b.act('handy.weather'); assert.match(seen.at(-1), /name=Riyadh$/);
  assert.equal((await b.act('handy.convert', { amount: 100, from: 'dollars', to: 'riyals' })).say_en, '100 dollars is about 375 riyals.'); assert.equal((await b.act('handy.convert', { amount: 100, from: 'SAR', to: 'EGP' })).ok, true); assert.equal(seen.filter((x) => /er-api/.test(x)).length, 1); assert.match((await b.act('handy.convert', { amount: 1, from: 'bananas', to: 'riyals' })).say_en, /bananas/);
  await b.stop(); down = true; const c = await createTestBot({ modules: [mod], config: { modules: { handy: { fetchFn } } } }); assert.match((await c.act('handy.weather')).say_en, /not answering/); assert.match((await c.act('handy.convert', { amount: 1, from: 'usd', to: 'sar' })).say_en, /not answering/); await c.stop();
});
test('math by voice arguments; what can you do: three examples aloud, the list in the chat', async () => {
  const b = await createTestBot({ modules: [mod] }); assert.equal((await b.act('handy.math', { a: 15, op: 'percent', b: 240 })).say_en, '36.'); assert.match((await b.act('handy.math', { a: 1, op: 'over', b: 0 })).say_en, /zero/);
  const r = await b.act('handy.commands', {}, b.member, { source: 'voice' }); assert.match(r.say_en, /^Quite a lot\. Try: .+, .+, or .+\. The full list is in the chat\.$/); assert.ok(r.say_en.length < 190); assert.match(b.channel.sent[0].content, /\/party/); assert.ok(b.channel.sent[0].content.length < 1900);
  const i = await b.slash('handy', { _sub: 'commands' }); assert.match(i.text, /What I can do/); assert.equal(b.channel.sent.length, 1); assert.match((await b.slash('handy', { _sub: 'convert', amount: 2, from: 'x1', to: 'y' })).text, /x1/); await b.stop();
});
test('timer: the alarm is said in the call, but only when its owner is there; private reminders are not read out', async () => {
  const b = await createTestBot({ modules: [utility] }); const said = []; b.bus.on('speech:say', (e) => said.push(e.text)); await b.voice.join(b.room, 'speech'); b.member.voice.channelId = b.room.id;
  assert.equal((await b.act('util.timer', { minutes: 2 }, b.member)).say_en, 'Timer set for 2 minutes.'); await b.act('util.remind', { when: '1', text: 'secret gift' }, b.member); await b.act('util.remind', { when: '1', text: 'drink water' }, b.member, { source: 'voice' }); await b.act('util.timer', { minutes: 1 }, b.owner);
  await tick(b.ctx, Date.now() + 180_000); assert.deepEqual(said.sort(), ['Mesho, a reminder: drink water', 'Mesho, your 2 minute timer is done.']); assert.equal(b.channel.sent.length, 4); await wait(5); await b.stop();
});
test('everything new is reachable by voice, and near misses are not', async () => {
  const { match } = await import('../assistant/matcher.js'); const ctx = { members: [{ id: 'mesho', names: ['Mesho', 'ميشو'] }, { id: 'slade', names: ['Slade'] }], channels: [], speaker: 'slade', spoken: true };
  const run = (s) => { const r = match(s, ctx); return r?.calls ? `${r.calls[0].name} ${JSON.stringify(r.calls[0].args)}` : null; };
  for (const [s, want] of [['trivia', 'game.trivia {}'], ['play ten question trivia', 'party.trivia {"rounds":10}'], ['league trivia', 'party.trivia {"topic":"league"}'], ['who am I', 'party.whoami {}'], ['would you rather', 'party.rather {}'], ["let's play word chain", 'party.chain {}'], ['guess the song', 'party.song {}'], ['خمن الأغنية', 'party.song {}'],
    ['roast Mesho', 'hype.roast {"user":"mesho"}'], ['هزر على ميشو', 'hype.roast {"user":"mesho"}'], ['hype me up', 'hype.hype {"user":"slade"}'], ["don't roast me", 'hype.optout {}'], ['introduce the players', 'hype.intro {}'], ['count down from five', 'hype.countdown {"from":5}'], ['flip a coin', 'hype.coin {}'], ['roll two dice', 'hype.dice {"count":2}'], ['who goes first', 'hype.pick {}'], ['random champion', 'hype.champion {}'], ['give us a challenge', 'hype.challenge {}'],
    ['remember that my main is Jinx', 'community.remember {"quote":"my main is jinx"}'], ['what do you remember about me', 'memory.list {}'], ['forget that', 'memory.forget {}'], ['forget everything about me', 'memory.clear {}'], ["what's the weather", 'handy.weather {}'], ['weather in Cairo', 'handy.weather {"city":"cairo"}'], ['how much is 100 dollars in riyals', 'handy.convert {"amount":100,"from":"dollars","to":"riyals"}'], ["what's 15 percent of 240", 'handy.math {"op":"percent","a":15,"b":240}'], ['what can you do', 'handy.commands {}'], ['set a timer for ten minutes', 'util.timer {"minutes":10}']]) assert.equal(run(s), want, s);
  for (const s of ['he roasted me yesterday', 'that roast was good', 'the game was good', 'what do you do for work', 'remember when we lost', 'I forgot everything', 'the weather was bad so we lost', 'who are you']) assert.equal(run(s), null, s);
});
