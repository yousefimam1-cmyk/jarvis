import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestBot } from '../../core/testkit.js';
import mod, { factsOf, isSecret, toYou } from './index.js';
import community from '../community/index.js';

test('secrets are refused, ordinary facts are not', () => {
  for (const s of ['my password is hunter2', 'my pin is 4 4 1 2', 'my card number is 4111 1111 1111 1111', 'i use 4111111111111111', 'my number is 010 1234 5678', 'my iban is x', 'my passport is A123', 'الباسورد بتاعي كلب', 'الرقم القومي بتاعي', 'my code is one two three four five six', 'mail me at someone@example.com', 'my key is sk-abcdef1234567890abcd', 'my home address is there', 'رقم التليفون بتاعي']) assert.equal(isSecret(s), true, s);
  for (const s of ['my main is jinx', 'i was born in 1999', 'i peaked at 1200 lp in 2024', 'i play five games a day', 'i like pineapple on pizza', 'my birthday is 5 may', 'i hate the number seven', 'بحب الكشري']) assert.equal(isSecret(s), false, s);
  assert.equal(toYou("i'm good and my main is mine, not for me"), 'you are good and your main is yours, not for you');
});
test('remember, list, forget: only for the speaker, only about the speaker, nothing passive', async () => {
  const b = await createTestBot({ modules: [mod, community] }); const V = { source: 'voice' };
  assert.equal((await b.act('community.remember', { quote: 'my main is jinx' }, b.member, V)).say_en, 'Got it. Your main is jinx.');
  assert.deepEqual(factsOf(b.ctxOf('community'), b.guild.id, b.member.id), ['my main is jinx']); assert.deepEqual(factsOf(b.ctx, b.guild.id, b.owner.id), []);
  assert.match((await b.act('community.remember', { quote: 'mesho said the tower was a bush' }, b.owner, V)).say_en, /^Saved \(#1/);          // still a quote for everybody
  assert.equal((await b.act('memory.remember', { text: 'mesho is afraid of cats' }, b.owner)).ok, false); assert.equal((await b.act('memory.remember', { text: 'my duo is mesho' }, b.owner)).ok, true);
  assert.equal((await b.act('memory.remember', { text: 'my password is abc' }, b.owner)).ok, false); assert.equal(factsOf(b.ctx, b.guild.id, b.owner.id).length, 1);
  await b.act('memory.remember', { text: 'i hate losing' }, b.member); assert.match((await b.act('memory.list', {}, b.member, V)).say_en, /Your main is jinx\. You hate losing\./);
  const i = await b.slash('memory', { _sub: 'list' }, b.member); assert.equal(i.ephemeral, true); assert.match(i.text, /my main is jinx/);
  assert.equal((await b.act('memory.forget', { text: 'main' }, b.member)).say_en, 'Forgotten: Your main is jinx.'); assert.equal((await b.act('memory.forget', {}, b.member)).say_en, 'Forgotten: You hate losing.');
  assert.match((await b.act('memory.list', {}, b.member)).say_en, /Nothing yet/); assert.equal(factsOf(b.ctx, b.guild.id, b.owner.id).length, 1); await b.stop();
});
test('"forget it" long after does not delete; clear asks first; /forgetme deletes; there is a limit', async () => {
  const b = await createTestBot({ modules: [mod] }); await b.act('memory.remember', { text: 'i like tea' }); b.db.prepare('UPDATE memory_docs SET ts = 1').run();
  assert.equal((await b.act('memory.forget')).ok, false); b.autoConfirm = false; assert.equal((await b.act('memory.clear')).ok, false); assert.equal(factsOf(b.ctx, b.guild.id, b.owner.id).length, 1); b.autoConfirm = true; assert.equal((await b.act('memory.clear')).ok, true); assert.equal(factsOf(b.ctx, b.guild.id, b.owner.id).length, 0);
  for (let i = 0; i < 31; i++) await b.act('memory.remember', { text: `i like tea number ${i}` }); assert.equal(factsOf(b.ctx, b.guild.id, b.owner.id).length, 30); await b.core.forget(b.owner.id); assert.equal(factsOf(b.ctx, b.guild.id, b.owner.id).length, 0); await b.stop();
});
