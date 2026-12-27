import { test } from 'node:test';
import assert from 'node:assert/strict';
import rooms, { splitTeams, tick } from './index.js';
import { setup } from '../utility/testutil.js';

async function withPeople() {
  const b = await setup([rooms]);
  const two = b.voiceRoom('Room 2');
  const people = ['ali', 'bassem', 'camel', 'dina'].map((n) => b.person(n, { voiceChannel: b.room }));
  b.mod.voice.channelId = b.room.id;
  return { b, two, people };
}

test('move by name; refused without Move Members', async () => {
  const { b, two, people } = await withPeople();
  const no = await b.act('rooms.move', { user: 'ali', channel: 'Room 2' }, b.member);
  assert.equal(no.ok, false);
  assert.equal(people[0].voice.channelId, b.room.id);
  const yes = await b.act('rooms.move', { user: 'ali', channel: 'room 2' }, b.mod);
  assert.equal(yes.ok, true);
  assert.equal(people[0].voice.channelId, two.id);
  await b.stop();
});

test('moving everyone needs the button, and back undoes it', async () => {
  const { b, two, people } = await withPeople();
  b.autoConfirm = false;
  assert.equal((await b.act('rooms.all', { channel: two.id }, b.mod)).ok, false);
  assert.equal(people[0].voice.channelId, b.room.id);
  b.autoConfirm = true;
  assert.equal((await b.act('rooms.all', { channel: two.id }, b.mod)).ok, true);
  assert.ok(people.every((p) => p.voice.channelId === two.id));
  await b.act('rooms.back', {}, b.mod);
  assert.ok(people.every((p) => p.voice.channelId === b.room.id));
  await b.stop();
});

test('teams are even, draft keeps turn order', async () => {
  const t = splitTeams(['1', '2', '3', '4', '5'], 2);
  assert.deepEqual(t.map((x) => x.length).sort(), [2, 3]);
  assert.equal(new Set(t.flat()).size, 5);
  const { b, people: [ali, bassem, camel] } = await withPeople();
  assert.equal((await b.act('rooms.draft', { captains: 'ali, bassem' }, b.mod)).ok, true);
  assert.equal((await b.act('rooms.pick', { user: 'camel' }, bassem)).ok, false);
  assert.equal((await b.act('rooms.pick', { user: camel.id }, ali)).ok, true);
  assert.equal((await b.act('rooms.pick', { user: 'dina' }, bassem)).ok, true);
  await b.stop();
});

test('match night splits into team rooms; ending returns everyone', async () => {
  const { b, people } = await withPeople();
  let ended;
  b.bus.on('match.ended', (e) => { ended = e; });
  assert.equal((await b.act('rooms.matchnight', {}, b.mod)).ok, true);
  assert.ok(people.every((p) => p.voice.channelId !== b.room.id));
  assert.equal((await b.act('rooms.endmatch', {}, b.mod)).ok, true);
  assert.ok(people.every((p) => p.voice.channelId === b.room.id));
  assert.equal(ended.players.length, 5);
  await b.stop();
});

test('temporary room: create, only the owner controls it, deleted when empty', async () => {
  const b = await setup([rooms]);
  const hub = b.voiceRoom('اعمل روم');
  await b.act('rooms.hub', { channel: hub.id }, b.owner);
  b.member.voice.channelId = hub.id;
  await b.event('voiceStateUpdate', { channelId: null }, { guild: b.guild, member: b.member, channelId: hub.id, channel: hub });
  const roomId = b.member.voice.channelId;
  assert.notEqual(roomId, hub.id);
  const other = b.person('zed', { voiceChannel: b.guild.channels.cache.get(roomId) });
  assert.equal((await b.act('vc.limit', { count: 2 }, other)).ok, false);
  assert.equal((await b.act('vc.limit', { count: 2 }, b.member)).ok, true);
  b.member.voice.channelId = null; other.voice.channelId = null;
  await b.event('voiceStateUpdate', { channelId: roomId }, { guild: b.guild, member: b.member, channelId: null });
  assert.equal(b.guild.channels.cache.has(roomId), false);
  await b.stop();
});

test('deafened people go to AFK after the set time', async () => {
  const b = await setup([rooms]);
  const afk = b.voiceRoom('AFK');
  await b.act('rooms.afk', { channel: afk.id, minutes: 5 }, b.owner);
  b.member.voice.channelId = b.room.id;
  await b.event('voiceStateUpdate', { channelId: b.room.id }, { guild: b.guild, member: b.member, channelId: b.room.id, selfDeaf: true });
  await tick(b.ctx, Date.now() + 60_000);
  assert.equal(b.member.voice.channelId, b.room.id);
  await tick(b.ctx, Date.now() + 6 * 60_000);
  assert.equal(b.member.voice.channelId, afk.id);
  await b.stop();
});
