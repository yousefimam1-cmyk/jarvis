import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import utility, { parseDuration, tick, backupOf } from './index.js';
import rooms from '../rooms/index.js';
import { mcPing } from './net.js';
import { setup } from './testutil.js';

test('durations', () => {
  assert.equal(parseDuration('90'), 90 * 60_000);
  assert.equal(parseDuration('1d 2h30m'), (1440 + 150) * 60_000);
  assert.equal(parseDuration('soon'), null);
});

test('reminder fires once and pings only its owner', async () => {
  const b = await setup([utility]);
  await b.act('util.remind', { when: '10', text: '@everyone tea' }, b.member);
  await tick(b.ctx, Date.now() + 11 * 60_000);
  await tick(b.ctx, Date.now() + 12 * 60_000);
  const fired = b.channel.sent.filter((m) => m.content.startsWith('⏰'));
  assert.equal(fired.length, 1);
  assert.deepEqual(fired[0].allowedMentions, { users: [b.member.id] });
  await b.stop();
});

test('nicknames work for moving people; translate is off without a URL', async () => {
  const b = await setup([utility, rooms]);
  const two = b.voiceRoom('Room 2');
  b.member.voice.channelId = b.room.id;
  await b.act('admin.alias', { nickname: 'العارضة', user: b.member.id }, b.owner);
  await b.act('admin.alias', { nickname: 'المطبخ', channel: two.id }, b.owner);
  assert.equal((await b.act('rooms.move', { user: 'العارضه', channel: 'المطبخ' }, b.owner)).ok, true);
  assert.equal(b.member.voice.channelId, two.id);
  assert.equal((await b.act('util.translate', { text: 'hi' }, b.member)).ok, false);
  await b.stop();
});

test('language choice changes the slash reply; admin tools refused to members', async () => {
  const b = await setup([utility]);
  await b.slash('util', { _sub: 'language', lang: 'en' }, b.member);
  const i = await b.slash('util', { _sub: 'unremind', number: 9 }, b.member);
  assert.equal(i.text, 'Not found.');
  assert.equal((await b.act('admin.backup', {}, b.member)).ok, false);
  assert.equal((await b.act('admin.backup', {}, b.mod)).ok, false);
  assert.equal(backupOf(b.guild).members, undefined);
  await b.stop();
});

test('minecraft ping reads the status reply', async () => {
  const body = Buffer.from(JSON.stringify({ players: { online: 2, max: 20 }, version: { name: '1.21' } }));
  const reply = Buffer.concat([Buffer.from([body.length + 2, 0, body.length]), body]);
  const server = net.createServer((s) => s.once('data', () => s.end(reply)));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  assert.deepEqual(await mcPing('127.0.0.1', server.address().port), { online: 2, max: 20, version: '1.21' });
  server.close();
});
