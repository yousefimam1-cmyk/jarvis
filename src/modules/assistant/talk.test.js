// The conversation: bent requests, failed shortcuts, follow-ups.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestBot, fakeMember } from '../../core/testkit.js';
import { PermissionsBitField } from 'discord.js';
import mod, { handle } from './index.js';

const calls = []; let results = {};
const act = (name, props = {}, required = [], extra = {}) => ({ name, description: name, level: 'everyone', danger: 'none', args: { type: 'object', properties: props, required, additionalProperties: false }, async run(a) { calls.push([name, a]); return results[name]?.(a) ?? { ok: true, say_ar: `تم ${name}`, say_en: `did ${name}` }; }, ...extra });
const str = (format) => ({ type: 'string', description: 'x', ...(format && { format }) });
const other = { name: 'other', actions: [act('music.play', { query: str() }, ['query']), act('music.skip'), act('music.pause'), act('music.volume', { percent: { type: 'integer' }, change: { type: 'integer' } }), act('util.translate', { text: str(), to: str() }, ['text']), act('rooms.move', { user: str('user'), channel: str('channel') }, ['user', 'channel']), act('mod.ban', { user: str('user') }, ['user'], { level: 'mod', danger: 'confirm' })] };
const say = (content) => ({ content });
const tool = (name, args, content = null) => ({ content, tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] });
async function make(...answers) {
  calls.length = 0; results = {}; const asked = [];
  const fetchFn = async (_u, o) => { asked.push(JSON.parse(o.body)); const a = answers.length > 1 ? answers.shift() : answers[0]; if (!a) throw new Error('no network expected'); return new Response(JSON.stringify({ choices: [{ message: a }] })); };
  const bot = await createTestBot({ modules: [mod, other], env: { GROQ_API_KEY: 'k' }, config: { modules: { assistant: { fetchFn } } } });
  bot.owner.permissions = new PermissionsBitField(PermissionsBitField.All);
  bot.asked = asked; bot.ask = (text, source = 'voice', member = bot.owner) => handle(bot.ctx, { text, member, guild: bot.guild, channel: bot.channel, source });
  return bot;
}
const room = (b) => { const x = b.messages.filter((m) => m.role === 'user').map((m) => m.content).find((c) => c.startsWith('<room>')); return x ? JSON.parse(x.split('\n')[1]) : {}; };
const names = (b) => (b.tools ?? []).map((t) => t.function.name);

test('translations go to the LLM, never to the translate action', async () => {
  for (const s of ['how do you say cat', 'what is that in English', 'translate good morning']) {
    const bot = await make(say('Sabah el kheir.')); const r = await bot.ask(s);
    assert.equal(r.via, 'llm', s); assert.equal(calls.length, 0); assert.ok(!names(bot.asked[0]).includes('util__translate')); await bot.stop();
  }
});
test('common commands stay local', async () => {
  const bot = await make(null);
  for (const s of ['pause', 'skip', 'play travis scott', 'pause the music']) assert.equal((await bot.ask(s)).via, 'local', s);
  assert.equal(bot.asked.length, 0); await bot.stop();
});
test('a local command that fails goes to the LLM with the reason, which may try the nearest thing', async () => {
  const bot = await make(tool('music__play', { query: 'Amr Diab' }, 'Amr Diab, I take it.'));
  results['music.play'] = (a) => (a.query === 'Amr Diab' ? { ok: true, say_en: 'Playing Amr Diab.' } : { ok: false, say_en: 'Not found.' });
  const r = await bot.ask('play fimmo zubla'); assert.equal(r.text, 'Amr Diab, I take it. Playing Amr Diab.'); assert.equal(r.ok, true);
  assert.equal(room(bot.asked[0]).last_message.result, 'Not found.'); assert.equal(bot.asked.length, 1); await bot.stop();
});
test('a tool that fails: one more round, with harmless tools only, and no second try of the same call', async () => {
  const bot = await make(tool('music__play', { query: 'fimmo' }), tool('music__play', { query: 'fimmo' }));
  results['music.play'] = () => ({ ok: false, say_en: 'Not found.' });
  const r = await bot.ask('zubla fimmo'); assert.equal(r.ok, false); assert.equal(calls.length, 1); assert.equal(bot.asked.length, 2);
  assert.equal(bot.asked[1].messages.at(-1).role, 'tool'); assert.ok(!names(bot.asked[1]).includes('mod__ban')); await bot.stop();
});
test('yes to his own question reaches the LLM with the question and the tools', async () => {
  const bot = await make(say("Did you want Mesho's song?"), tool('music__play', { query: 'Mesho song' }));
  await bot.ask('zubla fimmo'); const r = await bot.ask('yes'); assert.equal(calls[0][0], 'music.play'); assert.equal(r.ok, true);
  assert.match(JSON.stringify(bot.asked[1].messages), /Did you want Mesho/); assert.ok(names(bot.asked[1]).includes('music__play')); await bot.stop();
});
test('follow-ups see what was really done, also by a local command', async () => {
  const bot = await make(tool('music__play', { query: 'Tamally Maak' }));
  await bot.ask('play amr diab'); await bot.ask('another one'); assert.equal(calls.at(-1)[1].query, 'Tamally Maak');
  assert.match(bot.asked[0].messages.find((m) => m.content.startsWith('<earlier>')).content, /"did":"music\.play/); await bot.stop();
});
test('what did you say: the last answer again, without the LLM', async () => {
  const bot = await make(say('A cat has nine lives, allegedly.'), null); await bot.ask('tell me about cats');
  const r = await bot.ask('what did you say?'); assert.match(r.text, /nine lives/); assert.equal(bot.asked.length, 1); await bot.stop();
});
test('a missing right stays a plain answer and is never worked around', async () => {
  const bot = await make(null); const r = await bot.ask('ban Slade', 'text', bot.member); assert.equal(r.ok, false); assert.equal(calls.length, 0); assert.equal(bot.asked.length, 0); await bot.stop();
});
test('"no" on the button: nothing happens and nobody tries something else', async () => {
  const bot = await make(tool('mod__ban', { user: 'Mesho' })); bot.autoConfirm = false;
  const r = await bot.ask('please get rid of Mesho forever with a ban', 'text'); assert.equal(r.ok, false); assert.equal(calls.length, 0); assert.equal(bot.asked.length, 1); await bot.stop();
});
test('spoken text has no emoji or markup', async () => {
  const bot = await make(say('**Certainly** 🎵 sir.')); assert.equal((await bot.ask('are you well today')).text, 'Certainly sir.'); await bot.stop();
});
test('a guessed name next to move or mute is asked about first, then "yes" does it', async () => {
  const bot = await make(null); const z = fakeMember(bot.guild, { name: 'Mezor' }); await bot.ask('skip'); calls.length = 0;
  const r = await bot.ask('move mezorr to room 1'); if (!calls.length) { assert.match(r.text, /\?$/); await bot.ask('yes'); } assert.equal(calls[0]?.[1].user, z.id); await bot.stop();
});
const say2 = (bot, text, member = bot.owner) => handle(bot.ctx, { text, member, guild: bot.guild, channel: bot.channel, source: 'voice', open: true });
test('without the name: talk among friends gets no answer and is not remembered', async () => {
  const bot = await make(say('SILENT')); await bot.ask('pause');
  for (const s of ['yes', 'Mesho come here', 'bro']) { const r = await say2(bot, s); assert.equal(r.via, 'silent', s); } assert.equal(bot.asked.length, 0);
  const r = await say2(bot, 'did you eat the last slice of pizza'); assert.equal(r.via, 'silent'); assert.equal(r.text, ''); assert.equal(bot.asked.length, 0, 'chat without his name does not even reach the LLM');
  await bot.ask('tell me about cats'); assert.ok(!JSON.stringify(bot.asked[0].messages).includes('pizza')); await bot.stop();
});
test('without the name: a clear command and a real follow-up still work, nothing that touches a person does', async () => {
  const bot = await make(say('Forty two, naturally.')); await bot.ask('pause'); assert.equal((await say2(bot, 'skip this one')).via, 'local');
  assert.equal((await say2(bot, 'and how many is that in total')).via, 'silent'); assert.match((await say2(bot, 'another one')).text, /Forty two/); calls.length = 0;
  assert.ok(!names(bot.asked.at(-1)).includes('mod__ban')); await say2(bot, 'ban him from the server'); assert.equal(calls.length, 0); await bot.stop();
});
test('without the name, but the name was said after all: a normal request', async () => {
  const bot = await make(say('Indeed.')); await say2(bot, 'Jarvis yes'); assert.doesNotMatch(bot.asked[0].messages[0].content, /SILENT/); await bot.stop();
});
test('the last turns say who spoke', async () => {
  const bot = await make(say('Noted.')); await bot.ask('I like cats a lot', 'voice', bot.member); await bot.ask('what did he tell you about animals');
  const e = JSON.parse(bot.asked[1].messages.find((m) => m.content.startsWith('<earlier>')).content.split('\n')[1]); assert.equal(e[0].who, 'someone else'); assert.equal(e[0].name, bot.member.displayName); await bot.stop();
});
test('"play that one" is understood from the last turns', async () => {
  const bot = await make(say('I would pick Moonlight.'), tool('music__play', { query: 'Moonlight' })); await bot.ask('which song is better for the night');
  await bot.ask('play that one'); assert.deepEqual(calls, [['music.play', { query: 'Moonlight' }]]); await bot.stop();
});
test('spoken, without the name and not for him: no answer goes to the speech module', async () => {
  const bot = await make(say('SILENT')); bot.consent.set(bot.owner.id, 'listen', true); let n = 0; bot.bus.on('assistant:reply', () => { n++; });
  const e = { guildId: bot.guild.id, userId: bot.owner.id, channelId: bot.room.id, text: 'pass me the salt over there' };
  bot.bus.emit('speech:command', { ...e, open: true }); await new Promise((r) => { setTimeout(r, 60); }); assert.equal(n, 0);
  bot.bus.emit('speech:command', { ...e, text: 'pause' }); await new Promise((r) => { setTimeout(r, 60); }); assert.equal(n, 1); await bot.stop();
});
test('an action that speaks for itself: Jarvis adds nothing', async () => {
  const bot = await make(tool('music__play', { query: 'x' }, 'A game, then.')); results['music.play'] = () => ({ ok: true, say_ar: '', say_en: '' });
  assert.equal((await bot.ask('let us have some fun with that tune')).text, ''); await bot.stop();
});
test('an unexpected error is not silence, unless nobody called him', async () => {
  const bot = await make(null); bot.consent.set(bot.owner.id, 'listen', true); const got = []; bot.bus.on('assistant:reply', (r) => got.push(r));
  const e = { guildId: bot.guild.id, userId: bot.owner.id, channelId: bot.room.id, text: 'pause' }; bot.ctx.actions.invoke = async () => { throw new Error('test'); };
  bot.bus.emit('speech:command', { ...e, open: true }); await new Promise((r) => { setTimeout(r, 60); }); assert.equal(got.length, 0);
  bot.bus.emit('speech:command', e); await new Promise((r) => { setTimeout(r, 60); }); assert.equal(got.length, 1); assert.equal(got[0].ok, false); assert.match(got[0].text, /once more\?$/); await bot.stop();
});
test('talk without the name does not use up the LLM allowance of sentences with it', async () => {
  const bot = await make(say('SILENT')); for (let i = 0; i < 14; i++) await say2(bot, 'did you eat the last slice of pizza'); assert.equal(bot.asked.length, 0);
  await bot.ask('tell me about cats'); assert.equal(bot.asked.length, 1); await bot.stop();
});

test('brief: a short spoken answer, but never only the greeting', async () => {
  const { brief } = await import('./index.js'); const long = 'Good evening, Slade. Jinx is the strongest champion right now because she scales well and wins late fights. She is fun too. Shall I put on some music?';
  assert.equal(brief(long), 'Jinx is the strongest champion right now because she scales well and wins late fights.'); assert.ok(brief(long, true).length > 100);
  assert.equal(brief('It is 3.5 degrees. Cold.'), 'It is 3.5 degrees. Cold.'); assert.equal(brief('Did you want Mesho\'s song?'), 'Did you want Mesho\'s song?'); assert.equal(brief('Playing it. Anything else?'), 'Playing it.'); assert.equal(brief(''), '');
  assert.ok(brief('word '.repeat(90)).length < 140);
});
