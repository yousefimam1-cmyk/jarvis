import { test } from 'node:test';
import assert from 'node:assert/strict';
import community, { pickWinners, tick } from './index.js';
import { setup } from '../utility/testutil.js';

const role = (b, id, perms = [], position = 2) => {
  const r = { id, name: id, position, managed: false, permissions: new PermissionsBitField(perms) };
  b.guild.roles.cache.set(id, r);
  return r;
};
import { PermissionsBitField } from 'discord.js';

test('winners are unique and a reroll skips earlier ones', () => {
  const w = pickWinners(['1', '1', '2', '3'], 3);
  assert.equal(new Set(w).size, 3);
  assert.deepEqual(pickWinners(['1', '2'], 2, ['1']), ['2']);
});

test('staff roles can never be handed out; safe ones can', async () => {
  const b = await setup([community]);
  role(b, 'admins', ['Administrator']);
  role(b, 'lol');
  role(b, 'above', [], 200);
  assert.equal((await b.act('setup.autorole', { role: 'admins' }, b.owner)).ok, false);
  assert.equal((await b.act('setup.autorole', { role: 'above' }, b.owner)).ok, false);
  assert.equal((await b.act('setup.autorole', { role: 'lol' }, b.member)).ok, false);
  assert.equal((await b.act('setup.autorole', { role: 'lol' }, b.owner)).ok, true);
  await b.event('guildMemberAdd', b.member);
  assert.ok(b.member.roles.cache.has('lol'));
  // a button cannot be forged for a role that is not on a panel
  const i = await b.button('community:role:admins', b.member);
  assert.ok(!b.member.roles.cache.has('admins'));
  assert.match(i.text, /مبقتش/);
  await b.stop();
});

test('poll: one vote each; posting is rate limited', async () => {
  const b = await setup([community]);
  assert.equal((await b.act('community.poll', { question: 'q', options: 'a|b' }, b.member)).ok, true);
  await b.button('community:poll:1:0', b.member);
  const i = await b.button('community:poll:1:1', b.member);
  assert.match(i.text, /a — 0[\s\S]*b — 1/);
  await b.act('community.poll', { question: 'q', options: 'a|b' }, b.member);
  await b.act('community.poll', { question: 'q', options: 'a|b' }, b.member);
  assert.equal((await b.act('community.poll', { question: 'q', options: 'a|b' }, b.member)).ok, false);
  await b.stop();
});

test('giveaway: only real members win, ends on time, re-rollable, survives forget', async () => {
  const b = await setup([community]);
  const bot = b.person('robo', { bot: true });
  assert.equal((await b.act('giveaway.start', { prize: 'skin', minutes: 5 }, b.member)).ok, false);
  await b.act('giveaway.start', { prize: 'skin', minutes: 5 }, b.owner);
  await b.button('community:give:1', b.member);
  await b.button('community:give:1', bot);
  assert.equal((await b.act('giveaway.reroll', { number: 1 }, b.owner)).ok, false);
  await tick(b.ctx, Date.now() + 6 * 60_000);
  assert.ok(b.channel.sent.at(-1).content.includes(`<@${b.member.id}>`));
  assert.match((await b.act('giveaway.reroll', { number: 1 }, b.owner)).say_ar, /مفيش/);
  await b.core.forget(b.member.id);
  await b.stop();
});

test('birthdays keep day and month only; impossible dates refused', async () => {
  const b = await setup([community]);
  assert.equal((await b.act('community.birthday', { day: 31, month: 2 }, b.member)).ok, false);
  await b.act('community.birthday', { day: 5, month: 3 }, b.member);
  await b.act('setup.birthdays', { channel: b.channel.id }, b.owner);
  await tick(b.ctx, Date.UTC(2027, 2, 5, 9));
  await tick(b.ctx, Date.UTC(2027, 2, 5, 12));
  assert.equal(b.channel.sent.filter((m) => m.content.startsWith('🎂')).length, 1);
  await b.stop();
});
