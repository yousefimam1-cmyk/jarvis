import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestBot } from '../../core/testkit.js';
import mod, { champions, onVoice } from './index.js';
import { ROASTS, HYPES, LOL, TFT } from './lines.js';

const tick = (ms = 5) => new Promise((r) => { setTimeout(r, ms); });
async function make(config = {}) {
  const b = await createTestBot({ modules: [mod], config: { modules: { hype: { greet_delay_ms: 1, fetchFn: async () => { throw new Error('offline'); }, ...config } } } });
  b.said = []; b.bus.on('speech:say', (e) => b.said.push(e.text)); for (const m of [b.owner, b.member]) m.voice.channelId = b.room.id; return b;
}
test('lines: friendly topics only, short enough for the voice', () => {
  for (const l of [...ROASTS, ...HYPES]) { assert.match(l, /\{n\}/); assert.ok(l.length < 130, l); }
  const BAD = /\b(?:ugly|fat|skinny|short|bald|face|skin|god|allah|church|mosque|muslim|christian|jew|black|white|arab|egyptian|mother|mom|father|sister|brother|wife|sick|disease|cancer|crazy|retard|stupid|idiot|die|kill yourself|poor|gay)\b/i;
  for (const l of [...ROASTS, ...HYPES, ...LOL, ...TFT]) assert.doesNotMatch(l, BAD, l);
});
test('roast and hype: the right name, no repeats, opt out is respected for everybody, bots are left alone', async () => {
  const b = await make(); const a = await b.act('hype.roast', { user: b.member.id }); assert.match(a.say_en, /Mesho/); assert.notEqual((await b.act('hype.roast', { user: b.member.id })).say_en, a.say_en);
  assert.equal((await b.act('hype.optout', {}, b.member)).ok, true); for (const n of ['roast', 'hype']) { const r = await b.act(`hype.${n}`, { user: b.member.id }); assert.equal(r.ok, false); assert.match(r.say_en, /opted out/); }
  assert.doesNotMatch((await b.act('hype.intro')).say_en, /Mesho/);
  await b.act('hype.optout', { off: false }, b.member); assert.equal((await b.act('hype.hype', {}, b.member)).ok, true);
  assert.match((await b.act('hype.roast', { user: b.me.id }, b.mod)).say_en, /Roast me/); let last; for (let i = 0; i < 7; i++) last = await b.act('hype.roast'); assert.equal(last.ok, false); await b.stop();
});
test('typed in a call: said aloud too; asked by voice: only the normal answer, not twice', async () => {
  const b = await make(); await b.act('hype.coin'); assert.equal(b.said.length, 0); await b.voice.join(b.room, 'speech');
  const r = await b.act('hype.coin'); assert.deepEqual(b.said, [r.say_en]); await b.act('hype.coin', {}, b.owner, { source: 'voice' }); assert.equal(b.said.length, 1);
  b.member.voice.channelId = null; await b.act('hype.coin', {}, b.member); assert.equal(b.said.length, 1); const i = await b.slash('hype', { _sub: 'dice', count: 3 }); assert.match(i.text, /That is \d+/); await b.stop();
});
test('dice, countdown, pick, champions, challenge', async () => {
  const b = await make(); assert.match((await b.act('hype.dice', { count: 1, sides: 2 })).say_en, /[12]\./); assert.equal((await b.act('hype.dice', { count: 7 })).ok, false);
  assert.equal((await b.act('hype.countdown', { from: 4 })).say_en, 'Four. Three. Two. One. Go!'); assert.match((await b.act('hype.pick')).say_en, /Slade|Mesho/); assert.match((await b.act('hype.pick', { options: 'pizza or burger' })).say_en, /pizza|burger/); assert.equal((await b.act('hype.pick', { options: 'pizza' })).ok, false); assert.equal((await b.act('hype.pick', {}, b.mod)).ok, false);
  assert.match((await b.act('hype.champion', { kind: 'tank' })).say_en, /Your champion is/); assert.match((await b.act('hype.champion', { everyone: true })).say_en, /Slade: .*Mesho: /); assert.match((await b.act('hype.challenge', { game: 'tft' })).say_en, /^Challenge: /); await b.stop();
});
test('champion list: from Data Dragon once a day, the short list when it does not answer', async () => {
  let n = 0; const data = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`C${i}`, { name: `Champ ${i}`, tags: ['Mage'] }]));
  const b = await make({ fetchFn: async (u, o) => { n++; assert.ok(o.signal); assert.match(u, /^https:\/\/ddragon\.leagueoflegends\.com\//); return { ok: true, json: async () => (/versions/.test(u) ? ['16.1.1'] : { data }) }; } });
  assert.equal(Object.keys(await champions(b.ctx)).length, 60); await champions(b.ctx); assert.equal(n, 2); await b.stop();
  const c = await make(); assert.ok('Ahri' in await champions(c.ctx)); await c.stop();
});
test('greeting: off by default, only a moderator switches it on, once per person, not for people who opted out', async () => {
  const b = await make(); await b.voice.join(b.room, 'speech'); const join = async (m) => { onVoice(b.ctx, { channelId: null, guild: b.guild }, { channelId: b.room.id, guild: b.guild, member: m, id: m.id }); await tick(10); };
  await join(b.member); assert.equal(b.said.length, 0); assert.equal((await b.act('hype.greet', { on: true }, b.member)).ok, false); assert.equal((await b.act('hype.greet', { on: true })).ok, true);
  await join(b.member); assert.match(b.said[0], /Mesho/); await join(b.member); assert.equal(b.said.length, 1); await join(b.me); assert.equal(b.said.length, 1);
  await b.act('hype.optout', {}, b.owner); await join(b.owner); assert.equal(b.said.length, 1); await b.core.forget(b.owner.id); await join(b.owner); assert.equal(b.said.length, 2); await b.stop();
});
test('intro: uses the two teams of the last split', async () => {
  const { default: rooms } = await import('../rooms/index.js'); const b = await createTestBot({ modules: [rooms, mod] }); for (const m of [b.owner, b.member]) m.voice.channelId = b.room.id;
  assert.match((await b.act('hype.intro')).say_en, /^Ladies and gentlemen/); assert.equal((await b.act('rooms.split', { teams: 2 })).ok, true); assert.match((await b.act('hype.intro')).say_en, /on one side: (?:Slade|Mesho).*On the other side: (?:Slade|Mesho)/); await b.stop();
});
