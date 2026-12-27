// All modules together: every privileged action is tried by people who may not use it, and against people above them.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PermissionsBitField, PermissionFlagsBits as P } from 'discord.js';
import { discover } from '../src/core/loader.js';
import { createTestBot, fakeMember, silent } from '../src/core/testkit.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const found = await discover(path.join(root, 'src/modules'), { config: { modules: {} }, log: silent() });
const all = () => createTestBot({ modules: found.filter((f) => f.def).map((f) => f.def), config: { data_dir: `/tmp/jarvis-sec-${process.pid}` }, confirmTimeoutMs: 300 });
/** Arguments that pass the schema, so that the refusal comes from the permission check and not from a missing value. */
function sample(schema, b, target) {
  const out = {};
  for (const [k, p] of Object.entries(schema.properties ?? {})) {
    if (!(schema.required ?? []).includes(k) && !(p.format === 'user' || k === 'user' || k === 'users')) continue;
    const type = [].concat(p.type)[0];
    if (p.enum) out[k] = p.enum[0];
    else if (type === 'integer' || type === 'number') out[k] = p.minimum ?? 1;
    else if (type === 'boolean') out[k] = true;
    else if (type === 'array') out[k] = [p.items?.type === 'integer' ? 1 : target.id].slice(0, 1);
    else if (p.format === 'channel' || /channel|^[ab]$/.test(k)) out[k] = b.room.id;
    else if (p.format === 'role' || /role/.test(k)) out[k] = '100000000000009999';
    else if (p.format === 'user' || /user/.test(k)) out[k] = target.id;
    else out[k] = 'test';
  }
  return out;
}
const effects = (b) => [...b.guild.members.cache.values()].flatMap((m) => m.calls.filter((c) => !['nick'].includes(c[0]))).concat(b.guild.calls);
const privileged = (b) => b.actions.list().map((a) => b.actions.get(a.name)).filter((a) => a.level !== 'everyone' || a.danger === 'confirm');

test('every module loads together, without double names', async () => {
  assert.deepEqual(found.filter((f) => f.failed), []);
  const b = await all();
  const names = b.core.active().flatMap((m) => (m.def.commands ?? []).map((c) => c.data.toJSON().name));
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
  assert.ok(names.length <= 100);
  for (const a of b.actions.list()) assert.ok(b.actions.get(a.name).args.type === 'object', a.name);
  await b.stop();
});

test('an ordinary member is refused by every mod/owner action, and nothing happens', async () => {
  const b = await all(); let n = 0;
  for (const a of privileged(b).filter((x) => x.level !== 'everyone')) {
    const r = await b.act(a.name, sample(a.args, b, b.owner), b.member);
    assert.equal(r.code, 'denied', `${a.name}: ${JSON.stringify(r)}`); n++;
  }
  assert.ok(n > 30, String(n)); assert.deepEqual(effects(b), []);
  await b.stop();
});

test('a mod role alone is not enough: the Discord permission of the action is needed too', async () => {
  const b = await all(); const role = { id: '100000000000008888', name: 'mod', position: 5 };
  b.core.config.mod_role_ids.push(role.id);
  const m = fakeMember(b.guild, { name: 'RoleOnly', roles: [role] });
  for (const a of privileged(b).filter((x) => x.permissions.length)) {
    const r = await b.act(a.name, sample(a.args, b, b.member), m);
    assert.equal(r.code, 'denied', `${a.name}: ${JSON.stringify(r)}`);
  }
  assert.deepEqual(effects(b), []); await b.stop();
});

test('danger "confirm": without the press nothing happens; a member with rights was really asked', async () => {
  const b = await all(); b.autoConfirm = false; let asked = 0;
  for (const a of privileged(b).filter((x) => x.danger === 'confirm')) {
    const before = b.channel.sent.length;
    const r = await b.act(a.name, sample(a.args, b, b.member), b.owner);
    if (r.code === 'denied') { assert.ok(a.permissions.length, a.name); b.owner.permissions = new PermissionsBitField(PermissionsBitField.All); }
    const again = r.code === 'denied' ? await b.act(a.name, sample(a.args, b, b.member), b.owner) : r;
    assert.equal(again.code, 'cancelled', `${a.name}: ${JSON.stringify(again)}`);
    assert.ok(b.channel.sent.length > before); asked++;
  }
  assert.ok(asked >= 10, String(asked)); assert.deepEqual(effects(b), []); await b.stop();
});

test('role hierarchy: a mod cannot touch the owner, a higher or equal role, themselves or the bot; the bot must be above the target', async () => {
  const b = await all();
  const mk = (name, position, perms) => { const m = fakeMember(b.guild, { name, permissions: perms ?? [] }); m.roles.highest = { position }; m.voice.channelId = b.room.id; return m; };
  const mod = mk('ModX', 10, Object.keys(P).filter((k) => k !== 'Administrator'));
  const higher = mk('Higher', 20); const equal = mk('Equal', 10); const low = mk('Low', 1); b.me.roles.highest = { position: 30 }; b.owner.roles.highest = { position: 1 };
  const withTarget = ['mod.warn', 'mod.timeout', 'mod.untimeout', 'mod.kick', 'mod.ban'];
  for (const name of withTarget) {
    const a = b.actions.get(name); assert.ok(a, name);
    for (const t of [b.owner, higher, equal, mod, b.me]) {
      const r = await b.act(name, sample(a.args, b, t), mod);
      assert.equal(r.ok, false, `${name} on ${t.displayName}: ${JSON.stringify(r)}`);
    }
  }
  assert.deepEqual(effects(b), []);
  b.me.roles.highest = { position: 1 };
  assert.equal((await b.act('mod.kick', { user: low.id }, mod)).ok, false); assert.deepEqual(effects(b), []);
  b.me.roles.highest = { position: 30 };
  assert.equal((await b.act('mod.kick', { user: low.id }, mod)).ok, true); assert.equal(low.calls.at(-1)[0], 'kick');
  await b.stop();
});

test('nobody can hand out a role above themselves or with staff powers', async () => {
  const b = await all();
  const mod = fakeMember(b.guild, { name: 'ModY', permissions: Object.keys(P).filter((k) => k !== 'Administrator') }); mod.roles.highest = { position: 10 }; b.me.roles.highest = { position: 30 };
  const roles = [await b.guild.roles.create({ name: 'high', position: 20, permissions: new PermissionsBitField() }), await b.guild.roles.create({ name: 'staff', position: 2, permissions: new PermissionsBitField([P.BanMembers]) })];
  for (const role of roles) for (const a of privileged(b).filter((x) => /role/.test(Object.keys(x.args.properties ?? {}).join()) && x.permissions.map(String).includes(String(P.ManageRoles)))) {
    const args = sample(a.args, b, b.member); for (const k of Object.keys(args)) if (/role/.test(k)) args[k] = role.id;
    const r = await b.act(a.name, args, mod);
    assert.equal(r.ok, false, `${a.name} with ${role.name}: ${JSON.stringify(r)}`);
  }
  await b.stop();
});

test('a person from another server, a bot and a stranger object are refused', async () => {
  const b = await all(); const o = await createTestBot();
  for (const who of [o.owner, b.me, { id: '1' }, null]) assert.equal((await b.act('mod.warn', { user: b.member.id, reason: 'x' }, who, { guild: b.guild })).code, 'denied');
  await b.stop(); await o.stop();
});
