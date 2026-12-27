import { test } from 'node:test';
import assert from 'node:assert/strict';
import games from './index.js';
import { TRIVIA } from './questions.js';
import { riotClient } from './riot.js';
import { setup } from '../utility/testutil.js';

test('question bank is well formed', () => {
  for (const q of TRIVIA) {
    assert.equal(new Set(q.slice(1)).size, 4, q[0]);
    assert.ok(q.slice(1).every((o) => o.length <= 80));
  }
});

test('play coins: daily once, no overdraft, bots excluded', async () => {
  const b = await setup([games]);
  assert.equal((await b.act('game.daily', {}, b.member)).ok, true);
  assert.equal((await b.act('game.daily', {}, b.member)).ok, false);
  assert.equal((await b.act('game.give', { user: b.mod.id, amount: 500 }, b.member)).ok, false);
  assert.equal((await b.act('game.give', { user: b.me.id, amount: 1 }, b.member)).ok, false);
  assert.equal((await b.act('game.give', { user: b.mod.id, amount: 40 }, b.member)).ok, true);
  assert.match((await b.act('game.balance', {}, b.mod)).say_ar, /40/);
  await b.stop();
});

test('trivia: one try each, first right answer is paid', async () => {
  const b = await setup([games]);
  await b.act('game.trivia', {}, b.member);
  const msg = b.channel.sent[0];
  const q = TRIVIA.find((x) => msg.content.includes(x[0]));
  const buttons = msg.components[0].components.map((c) => c.data);
  const right = buttons.find((c) => c.label === q[1]).custom_id;
  const wrong = buttons.find((c) => c.label !== q[1]).custom_id;
  assert.match((await b.button(wrong, b.member)).text, /غلط/);
  assert.match((await b.button(right, b.member)).text, /واحدة/);
  assert.match((await b.button(right, b.mod)).text, /صح/);
  await b.stop();
});

test('Riot stats are off without a key; URLs are escaped', async () => {
  const b = await setup([games]);
  assert.match((await b.act('game.lol', { riot_id: 'Slade#EUW' }, b.member)).say_en, /off/);
  await b.stop();
  const seen = [];
  const api = riotClient('k', { fetchFn: async (url, o) => { seen.push([url, o.headers['X-Riot-Token']]); return { ok: true, json: async () => ({}) }; } });
  await api.account('a/b c', 'EG1');
  assert.deepEqual(seen[0], ['https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/a%2Fb%20c/EG1', 'k']);
});
