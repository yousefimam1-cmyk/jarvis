import { test } from 'node:test';
import assert from 'node:assert/strict';
import tickets from './index.js';
import { fakeMessage } from '../../core/testkit.js';
import { setup } from '../utility/testutil.js';

test('one private ticket each, strangers cannot close it, transcript on close', async () => {
  const b = await setup([tickets]);
  const log = b.textRoom('transcripts');
  await b.act('ticket.panel', { channel: b.channel.id, transcripts: log.id }, b.owner);
  assert.equal((await b.act('ticket.open', { reason: 'help' }, b.member)).ok, true);
  assert.equal((await b.act('ticket.open', {}, b.member)).ok, false);
  const ch = [...b.guild.channels.cache.values()].find((c) => c.name === 'ticket-1');
  const made = b.guild.calls.find(([k]) => k === 'channel+')[1];
  assert.equal(made.permissionOverwrites[0].id, b.guild.id);
  ch.onSend = (q) => { const id = q.components?.[0]?.components[0].data.custom_id; if (id?.startsWith('core:confirm:')) setImmediate(() => b.button(id, b.member)); };
  const m = fakeMessage(ch, { content: 'my problem' }, b.member);
  ch.messages.cache.set(m.id, m);
  assert.equal((await b.act('ticket.close', {}, b.person('x'), { channel: ch })).ok, false);
  assert.equal((await b.act('ticket.close', {}, b.member, { channel: ch })).ok, true);
  assert.match(log.sent[0].files[0].attachment.toString(), /my problem/);
  assert.equal(ch.deleted, true);
  await b.stop();
});
