import test from 'node:test';
import assert from 'node:assert/strict';
import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { createTestBot, fakeMember } from '../src/core/testkit.js';
import { redact, addSecret } from '../src/core/log.js';
import { parseEnv, merge } from '../src/core/config.js';
import { inviteUrl } from '../src/core/permissions.js';
import { setPrefs, resetPrefs } from '../src/core/lang.js';
import { validate } from '../src/core/schema.js';

const demo = (over = {}) => ({
  name: 'demo', permissions: [PermissionFlagsBits.Connect], strings: { ar: { hi: 'أهلا {who}' }, en: { hi: 'Hi {who}' } }, defaults: { a: { b: 1, c: 2 } }, env: ['KEY'],
  commands: [{ data: new SlashCommandBuilder().setName('demo').setDescription('d'), level: 'mod', async run(i, ctx) { await i.reply(ctx.t('hi', { who: 'x' }, i.locale)); } },
    { data: new SlashCommandBuilder().setName('viaaction').setDescription('d'), level: 'everyone', run: (i, ctx) => ctx.actions.slash(i, 'demo.kick', { id: '1' }) }],
  actions: [
    { name: 'demo.kick', description: 'kick', level: 'mod', danger: 'confirm', permissions: [PermissionFlagsBits.KickMembers], args: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, async run(a, w, ctx) { ctx.ran = (ctx.ran ?? 0) + 1; return { say_ar: 'اتطرد', say_en: 'kicked' }; } },
    { name: 'demo.hi', description: 'hi', level: 'everyone', danger: 'none', async run() { return { ok: true, say_ar: 'أهلا', say_en: 'hi' }; } },
  ], ...over,
});

test('levels: everyone, mod, owner; bots and unknown levels are refused', async () => {
  const b = await createTestBot({ modules: [demo()] });
  const { can } = b.core;
  assert.equal(can(b.member, 'everyone'), true);
  assert.equal(can(b.member, 'mod'), false);
  assert.equal(can(b.mod, 'mod'), true);
  assert.equal(can(b.mod, 'owner'), false);
  assert.equal(can(b.owner, 'owner'), true);
  assert.equal(can(b.owner, 'root'), false);
  assert.match((await b.slash('demo', {}, b.member)).text, /مش متاح/);
  assert.equal((await b.slash('demo', {}, b.mod, { locale: 'en-US' })).text, 'أهلا x');   // Discord's locale is not used
  setPrefs({ lang: (_g, u) => (u === b.mod.id ? 'en' : null) });                            // Jarvis's own setting is
  assert.equal((await b.slash('demo', {}, b.mod)).text, 'Hi x');
  assert.equal((await b.slash('viaaction', {}, b.mod)).text, 'kicked');
  const en = b.ctx.confirm(b.channel, 'x', b.mod); await en; assert.match(b.channel.sent.at(-1).content, /Are you sure/);
  assert.match((await b.button('core:consent:listen:no', b.mod)).text, /not listen/); assert.match((await b.button('core:consent:listen:no', b.member)).text, /مش هسمعك/);
  resetPrefs();
  assert.equal(b.ctx.config.a.c, 2);
  await b.stop();
});

test('actions: arguments, level, Discord permission, confirm button', async () => {
  const b = await createTestBot({ modules: [demo()], confirmTimeoutMs: 60 });
  assert.equal((await b.act('demo.nope')).code, 'unknown');
  assert.equal((await b.act('demo.kick', {})).code, 'bad_args');
  assert.equal((await b.act('demo.kick', { id: '1', admin: true })).code, 'bad_args');
  assert.equal((await b.act('demo.kick', { id: '1' }, b.member)).code, 'denied');
  const weak = fakeMember(b.guild, { permissions: ['ModerateMembers'] });
  assert.equal((await b.act('demo.kick', { id: '1' }, weak)).code, 'denied');
  assert.equal((await b.act('demo.hi', {}, b.member)).ok, true);
  assert.equal(b.ctx.ran, undefined);
  assert.equal((await b.act('demo.kick', { id: '1' }, b.mod)).ok, true);
  b.autoConfirm = false;
  assert.equal((await b.act('demo.kick', { id: '1' }, b.mod)).code, 'cancelled');
  b.autoConfirm = null;                                         // nobody presses: time runs out
  assert.equal((await b.act('demo.kick', { id: '1' }, b.mod)).code, 'cancelled');
  const p = b.act('demo.kick', { id: '1' }, b.mod);             // somebody else presses yes
  await new Promise((r) => setTimeout(r, 10));
  const id = b.channel.sent.at(-1).components[0].components[0].data.custom_id;
  assert.match((await b.button(id, b.member)).text, /مش ليك/);
  assert.equal((await p).code, 'cancelled');
  assert.equal(b.ctx.ran, 1);
  b.autoConfirm = true;
  assert.equal((await b.slash('viaaction', {}, b.mod)).text, 'اتطرد');
  assert.match((await b.slash('viaaction', {}, b.member)).text, /مش متاح/);
  await b.stop();
});

test('permission lost while the confirm button waits', async () => {
  const b = await createTestBot({ modules: [demo()] });
  b.autoConfirm = null;
  const p = b.act('demo.kick', { id: '1' }, b.mod);
  await new Promise((r) => setTimeout(r, 10));
  b.mod.permissions = b.member.permissions;
  await b.button(b.channel.sent.at(-1).components[0].components[0].data.custom_id, b.mod);
  assert.equal((await p).code, 'denied');
  await b.stop();
});

test('consent: only the person decides, remembered, revoked, and packets are gated', async () => {
  const b = await createTestBot({ modules: [demo()] });
  const got = [];
  b.voice.onUserOpus(b.guild.id, (u) => got.push(u), { kind: 'listen' });
  b.voice.speak(b.member.id, Buffer.from([1]));
  assert.equal(b.consent.has(b.member.id, 'listen'), false);
  await b.button('core:consent:listen:yes', b.member);
  b.voice.speak(b.member.id, Buffer.from([1]));
  b.voice.speak(b.owner.id, Buffer.from([1]));
  assert.deepEqual(got, [b.member.id]);
  assert.equal(b.consent.has(b.member.id, 'record'), false);
  assert.match(b.db.prepare('SELECT date FROM consent').get().date, /^\d{4}-/);
  await b.button('core:consent:listen:no', b.member);
  assert.equal(b.consent.state(b.member.id, 'listen'), 'no');
  b.consent.revoke(b.member.id);
  assert.equal(b.consent.state(b.member.id, 'listen'), null);
  await assert.rejects(b.consent.ask(Object.assign(b.channel, { failSend: true }), [], 'record'));
  await b.stop();
});

test('/forgetme reaches every module and reports failures; /status and /help', async () => {
  const seen = [];
  const b = await createTestBot({ modules: [demo({ async forget(u) { seen.push(u); } }), { name: 'broken', async forget() { throw new Error('x'); } }] });
  b.consent.set(b.member.id, 'record', true);
  const i = await b.slash('forgetme', {}, b.member);
  assert.match(i.text, /broken/);
  assert.deepEqual(seen, [b.member.id]);
  assert.equal(b.consent.state(b.member.id, 'record'), null);
  assert.match((await b.slash('status')).text, /🟢 demo/);
  const h = (await b.slash('help', {}, b.member)).text;
  assert.match(h, /forgetme/); assert.doesNotMatch(h, /\/demo/);
  await b.stop();
});

test('one failing module does not stop the others', async () => {
  const b = await createTestBot({ modules: [demo()], init: false });
  b.core.add({ name: 'bad', def: { name: 'bad', async init() { throw new Error('boom'); } } });
  b.core.add({ name: 'nokey', def: { name: 'nokey', actions: [{ name: 'nokey.x', description: 'x', level: 'everyone', run() {} }], async init(ctx) { if (!ctx.env.KEY) ctx.disable('KEY is missing'); } } });
  await b.core.init();
  const s = (await b.slash('status')).text;
  assert.match(s, /🔴 bad: boom/); assert.match(s, /⚪ nokey: KEY is missing/); assert.match(s, /🟢 demo/);
  assert.equal(b.actions.has('nokey.x'), false);
  await b.stop();
});

test('secrets, env, config, schema, invite link, db', async () => {
  addSecret('supersecretvalue');
  assert.equal(redact('a supersecretvalue b'), 'a [hidden] b');
  const fake = ['A'.repeat(26), 'B'.repeat(6), 'C'.repeat(38)].join('.');
  assert.equal(redact(`x ${fake}`), 'x [hidden]');
  assert.deepEqual(parseEnv('A=1\r\n# c\nB = "x y" \nC=\nD=v # note'), { A: '1', B: 'x y', D: 'v' });
  assert.deepEqual(merge({ a: { b: 1 }, l: [1] }, JSON.parse('{"a":{"c":2},"l":[2],"__proto__":{"z":1}}')), { a: { b: 1, c: 2 }, l: [2] });
  assert.equal(validate({ type: 'object', properties: { n: { type: 'number', maximum: 5 } } }, { n: 6 }), 'args.n: maximum 5');
  const url = new URL(inviteUrl('123', [{ permissions: [PermissionFlagsBits.Connect] }, { permissions: [PermissionFlagsBits.Administrator] }]));
  const bits = BigInt(url.searchParams.get('permissions'));
  assert.equal(bits, PermissionFlagsBits.Connect | PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages);
  const b = await createTestBot({ modules: [demo()] });
  b.db.migrate('demo', ['CREATE TABLE demo_x (a)']); b.db.migrate('demo', ['CREATE TABLE demo_x (a)', 'ALTER TABLE demo_x ADD COLUMN b']);
  const kv = b.db.kv('demo'); kv.set('k', { v: 1 }); assert.deepEqual(kv.get('k'), { v: 1 }); assert.equal(kv.get('z', 5), 5);
  await b.stop();
});

test('/forgetme keeps active moderation cases only, says so, and they expire', async () => {
  const { default: moderation } = await import('../src/modules/moderation/index.js');
  const b = await createTestBot({ modules: [moderation] });
  const put = (id, user, days, data) => b.db.prepare('INSERT INTO moderation_docs VALUES (?,?,?,?,?,?)').run('case', b.guild.id, id, user, Date.now() - days * 86_400_000, JSON.stringify(data));
  put('1', b.member.id, 10, { type: 'timeout', mod: b.mod.id, reason: 'spam', at: 1, minutes: 5, note: 'private' });
  put('2', b.member.id, 200, { type: 'warn', mod: b.mod.id, reason: 'old', at: 1 });
  put('3', b.mod.id, 200, { type: 'warn', mod: b.owner.id, reason: 'other person', at: 1 });
  const i = await b.slash('forgetme', {}, b.member);
  assert.match(i.text, /قرارات الإدارة/); assert.match(i.text, /180/);
  const rows = () => b.db.prepare("SELECT id, data FROM moderation_docs WHERE kind='case' ORDER BY id").all();
  assert.deepEqual(rows().map((r) => r.id), ['1', '3']);
  assert.deepEqual(JSON.parse(rows()[0].data), { type: 'timeout', mod: '0', reason: 'spam', at: 1, kept: true });
  assert.doesNotMatch((await b.slash('forgetme', {}, b.mod)).text, /قرارات الإدارة السارية عليك \(|فضل/);
  b.db.prepare("UPDATE moderation_docs SET ts = ? WHERE id = '1'").run(Date.now() - 181 * 86_400_000);
  await moderation.init(b.ctx); assert.equal(rows().some((r) => r.id === '1'), false);
  await b.stop();
});

test('a command or button of a part that was switched off after Discord got the list is answered', async () => {
  const b = await createTestBot({ modules: [demo], config: {} }); b.core.mods.get('demo').state = 'off';
  const i = await b.slash('demo', {}, b.mod).catch((e) => ({ text: String(e) })); assert.match(i.text ?? '', /مقفول/); await b.stop?.();
});
