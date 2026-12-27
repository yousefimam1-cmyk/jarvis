import { test } from 'node:test';
import assert from 'node:assert/strict';
import logs, { tick } from './index.js';
import { setup } from '../utility/testutil.js';

test('entries go to the channel and are deleted after retention or forgetme', async () => {
  const b = await setup([logs]);
  const ch = b.textRoom('logs');
  const gone = [];
  ch.messages.delete = async (id) => { gone.push(id); };
  assert.equal((await b.act('log.channel', { channel: ch.id }, b.member)).ok, false);
  await b.act('log.channel', { channel: ch.id, days: 2 }, b.owner);
  await b.event('guildMemberAdd', b.member);
  await b.event('guildMemberAdd', b.mod);
  assert.equal(ch.sent.length, 2);
  assert.deepEqual(ch.sent[0].allowedMentions, { parse: [] });
  await b.core.forget(b.member.id);
  assert.deepEqual(gone, [ch.sent[0].id]);
  await tick(b.ctx, Date.now() + 86_400_000);
  assert.equal(gone.length, 1);
  await tick(b.ctx, Date.now() + 3 * 86_400_000);
  assert.equal(gone.length, 2);
  await b.stop();
});
