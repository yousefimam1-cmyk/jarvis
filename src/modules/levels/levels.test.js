import { test } from 'node:test';
import assert from 'node:assert/strict';
import levels, { xpFor, levelOf, onMessage, tick } from './index.js';
import { setup } from '../utility/testutil.js';

test('level maths', () => {
  assert.equal(levelOf(0), 0);
  assert.equal(levelOf(xpFor(3)), 3);
  assert.equal(levelOf(xpFor(3) - 1), 2);
});

test('text XP has a cooldown; voice XP needs company; opt-out stops it', async () => {
  const b = await setup([levels]);
  const msg = { guild: b.guild, author: b.member.user, member: b.member };
  const rank = async (who) => (await b.act('level.top')).say_ar.split('\n').find((l) => l.includes(who.id));
  await onMessage(b.ctx, msg, 1000);
  const first = await rank(b.member);
  await onMessage(b.ctx, msg, 2000);
  assert.equal(await rank(b.member), first);
  b.mod.voice.channelId = b.room.id;
  await tick(b.ctx);
  assert.equal(await rank(b.mod), undefined, 'alone in voice earns nothing');
  b.member.voice.channelId = b.room.id;
  await tick(b.ctx);
  assert.ok(await rank(b.mod));
  await b.act('level.optout', { off: true }, b.member);
  await onMessage(b.ctx, msg, 10_000_000);
  assert.match(await rank(b.member), /ليفل 0 \(0\)/);
  assert.equal((await b.act('level.reset', { user: b.mod.id }, b.member)).ok, false);
  await b.stop();
});
