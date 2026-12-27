// Action registry: the only door the assistant and voice commands have to the features.
// Level and Discord permissions of the asking member are checked here on every call.
import { PermissionsBitField } from 'discord.js';
import { validate } from './schema.js';
import { langOf } from './lang.js';
import { LEVELS } from './permissions.js';

export function createActions({ can, confirm, i18n, log, moduleCtx, bus }) {
  const map = new Map();
  const t = i18n.for('core');
  const fail = (code, key, vars) => ({ ok: false, code, say_ar: t(key, vars, 'ar'), say_en: t(key, vars, 'en') });

  function register(action, moduleName) {
    const { name, description, level, danger = 'none', run } = action;
    if (!/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(name ?? '')) throw new Error(`action name "${name}" must look like module.verb`);
    if (map.has(name)) throw new Error(`action ${name} is registered twice`);
    if (!description || typeof run !== 'function') throw new Error(`action ${name} needs description and run()`);
    if (!LEVELS.includes(level)) throw new Error(`action ${name}: level must be ${LEVELS.join(', ')}`);
    if (!['none', 'confirm'].includes(danger)) throw new Error(`action ${name}: danger must be none or confirm`);
    map.set(name, { args: { type: 'object', properties: {} }, permissions: [], ...action, danger, module: moduleName });
  }

  /** Fresh roles from Discord for anything above "everyone": a cached member can be out of date. */
  async function fresh(member, action) {
    if (action.level === 'everyone' && !action.permissions.length && action.danger === 'none') return member;
    return member.guild.members.fetch({ user: member.id, force: true });
  }
  const allowed = (member, a) => can(member, a.level)
    && (!a.permissions.length || Boolean(member.permissions?.has(new PermissionsBitField(a.permissions))));

  async function invoke(name, args, { member, guild = member?.guild, channel, interaction, source = 'slash' } = {}) {
    const action = map.get(name);
    if (!action) return fail('unknown', 'unknown_action');
    if (!member?.id || !guild || member.guild?.id !== guild.id || member.user?.bot) return fail('denied', 'not_allowed');
    const bad = validate({ type: 'object', ...action.args }, args ?? {});
    if (bad) return fail('bad_args', 'bad_args', { why: bad });
    try {
      let who = await fresh(member, action);
      if (!allowed(who, action)) return fail('denied', 'not_allowed');
      if (action.danger === 'confirm') {
        const text = action.confirmText ? await action.confirmText(args ?? {}, { member: who, guild, channel }) : `${action.description} ${JSON.stringify(args ?? {})}`;
        const yes = await confirm(interaction ?? channel, text, who);
        if (yes !== true) return fail('cancelled', 'cancelled');
        who = await fresh(member, action);          // roles may have changed while waiting
        if (!allowed(who, action)) return fail('denied', 'not_allowed');
      }
      const r = await action.run(args ?? {}, { member: who, guild, channel, interaction, source }, moduleCtx(action.module));
      log.info(`action ${name} by ${member.id} (${source}): ${r?.ok === false ? 'failed' : 'ok'}`);
      bus?.emit('action', { name, ok: r?.ok !== false, guildId: guild.id, userId: member.id, source });
      return { ok: true, say_ar: t('done', {}, 'ar'), say_en: t('done', {}, 'en'), ...r };
    } catch (e) {
      log.error(`action ${name} failed:`, e);
      return fail('error', 'error');
    }
  }

  /** For slash commands: run an action and answer the interaction in the user's language. */
  async function slash(interaction, name, args, { ephemeral = true } = {}) {
    if (!interaction.deferred && !interaction.replied) await interaction.deferReply(ephemeral ? { flags: 64 } : {});
    const r = await invoke(name, args, { member: interaction.member, guild: interaction.guild, channel: interaction.channel, interaction });
    const en = langOf(interaction.guild?.id, interaction.user?.id) === 'en';
    const text = (en ? r.say_en : r.say_ar) || r.say_ar || r.say_en;
    await interaction.editReply({ content: text || t('done', {}, en ? 'en' : 'ar'), components: [], allowedMentions: { parse: [] } });
    return r;
  }

  return {
    register, invoke, slash,
    get: (name) => map.get(name),
    has: (name) => map.has(name),
    /** Actions this member may use, in a shape ready for an LLM tool list. */
    list: (member) => [...map.values()].filter((a) => !member || can(member, a.level))
      .map(({ name, description, args, level, danger }) => ({ name, description, args, level, danger })),
    removeModule: (m) => { for (const [k, a] of map) if (a.module === m) map.delete(k); },
  };
}
