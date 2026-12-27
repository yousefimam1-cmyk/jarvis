import { test } from 'node:test';
import assert from 'node:assert/strict';
import ev, { toUtc, bothTimes, tick } from './index.js';
import { setup } from '../utility/testutil.js';

test('Riyadh and Cairo wall clock, including Egyptian summer time', () => {
  assert.equal(new Date(toUtc('2027-01-10', '21:00', 'Asia/Riyadh')).toISOString(), '2027-01-10T18:00:00.000Z');
  assert.equal(new Date(toUtc('2027-01-10', '21:00', 'Africa/Cairo')).toISOString(), '2027-01-10T19:00:00.000Z');
  assert.equal(new Date(toUtc('2027-07-10', '21:00', 'Africa/Cairo')).toISOString(), '2027-07-10T18:00:00.000Z');
  assert.equal(toUtc('2027-02-30', '21:00', 'Asia/Riyadh'), null);
  assert.equal(bothTimes(Date.parse('2027-01-10T18:00:00Z')), 'الرياض 21:00 · القاهرة 20:00');
});

test('RSVP, one reminder per stage, weekly repeat, only host or staff cancel', async () => {
  const b = await setup([ev]);
  const at = toUtc('2030-01-10', '21:00', 'Asia/Riyadh');
  assert.equal((await b.act('event.create', { title: 'TFT', date: '2030-01-10', time: '21:00', repeat: 'weekly' }, b.member)).ok, true);
  await b.button('events:rsvp:1:maybe', b.mod);
  await tick(b.ctx, at - 59 * 60_000);
  await tick(b.ctx, at - 58 * 60_000);
  assert.equal(b.channel.sent.filter((m) => m.content.startsWith('⏰')).length, 1);
  await tick(b.ctx, at + 1000);
  assert.match((await b.act('event.list')).say_ar, new RegExp(`<t:${(at + 7 * 86_400_000) / 1000}:F>`));
  assert.equal((await b.act('event.cancel', { number: 1 }, b.person('x'))).ok, false);
  assert.equal((await b.act('event.cancel', { number: 1 }, b.member)).ok, true);
  await b.stop();
});
