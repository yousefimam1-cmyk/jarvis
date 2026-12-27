import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionsBitField } from 'discord.js';
import mod, { onJoin } from './index.js';
import { badWord, phishing, inviteCode } from './filters.js';
import { fakeMessage } from '../../core/testkit.js';
import { setup } from '../utility/testutil.js';

test('text filters', () => {
  assert.ok(phishing('claim https://dlscord-nitro.com/x'));
  assert.ok(phishing('https://steam-free-gift.ru'));
  assert.ok(!phishing('https://discord.com/channels/1 https://steamdb.info https://google.com/gift'));
  assert.equal(inviteCode('join discord.gg/abc123'), 'abc123');
  assert.equal(badWord('يا والحماااار', ['حمار']), 'حمار');
  assert.equal(badWord('حمارية', ['حمار']), null);
  assert.equal(badWord('anything', []), null);
});

test('levels, Discord permissions and role hierarchy are all enforced', async () => {
  const b = await setup([mod]);
  assert.equal((await b.act('mod.warn', { user: b.member.id, reason: 'x' }, b.member)).ok, false);
  b.member.roles.highest = { position: 60 };
  assert.equal((await b.act('mod.ban', { user: b.member.id }, b.mod)).ok, false, 'target above actor');
  b.member.roles.highest = { position: 1 };
  b.me.roles.highest = { position: 0 };
  assert.equal((await b.act('mod.ban', { user: b.member.id }, b.mod)).ok, false, 'target above bot');
  b.me.roles.highest = { position: 100 };
  assert.equal((await b.act('mod.kick', { user: b.owner.id }, b.mod)).ok, false, 'server owner');
  assert.equal((await b.act('mod.filter', { name: 'links', on: false }, b.mod)).ok, false, 'needs Manage Server');
  assert.deepEqual(b.member.calls, []);
  await b.stop();
});

test('kick needs the confirm button; active cases are kept', async () => {
  const b = await setup([mod]);
  await b.act('mod.warn', { user: 'Mesho', reason: 'spam' }, b.mod);
  b.autoConfirm = false;
  assert.equal((await b.act('mod.kick', { user: b.member.id }, b.mod)).ok, false);
  assert.ok(!b.member.calls.some(([k]) => k === 'kick'));
  b.autoConfirm = true;
  assert.equal((await b.act('mod.kick', { user: b.member.id }, b.mod)).ok, true);
  assert.match((await b.act('mod.cases', { user: b.member.id }, b.mod)).say_ar, /warn[\s\S]*kick/);
  await b.core.forget(b.member.id);
  assert.match((await b.act('mod.cases', { user: b.member.id }, b.mod)).say_ar, /warn[\s\S]*kick/); // active cases outlive /forgetme (see test/core.test.js)
  await b.stop();
});

test('flood gets deleted and timed out; staff are exempt', async () => {
  const b = await setup([mod]);
  b.channel.permissionsFor = () => new PermissionsBitField();
  const msgs = [];
  for (let n = 0; n < 6; n++) {
    const m = fakeMessage(b.channel, { content: `hi ${n}` }, b.member);
    msgs.push(m);
    await b.event('messageCreate', m);
  }
  assert.ok(msgs.at(-1).deleted);
  assert.ok(b.member.calls.some(([k]) => k === 'timeout'));
  b.channel.permissionsFor = () => new PermissionsBitField(['ManageMessages']);
  const staff = fakeMessage(b.channel, { content: 'https://dlscord.com/nitro' }, b.mod);
  await b.event('messageCreate', staff);
  assert.equal(staff.deleted, false);
  await b.stop();
});

test('raid alert, and timeout only when asked for', async () => {
  const b = await setup([mod]);
  await b.act('mod.setup', { alerts: b.channel.id, raid_action: 'timeout' }, b.owner);
  const people = Array.from({ length: 9 }, (_, n) => b.person(`r${n}`));
  for (const p of people) await onJoin(b.ctx, p, 1_000_000);
  assert.ok(b.channel.sent.some((m) => m.content.includes('ريد')));
  assert.deepEqual(people[0].calls, []);
  assert.ok(people[8].calls.some(([k]) => k === 'timeout'));
  await b.stop();
});
