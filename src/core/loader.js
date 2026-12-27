// Finds src/modules/*/index.js, gives each its own ctx, and routes commands, buttons and events to them.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import { merge } from './config.js';
import { createActions } from './actions.js';
import { createConfirm } from './confirm.js';
import { createConsent } from './consent.js';
import { createI18n } from './i18n.js';
import { createCan } from './permissions.js';
import { coreModule } from './builtin.js';
import { langOf, setDefaultLang } from './lang.js';

const NAME = /^[a-z][a-z0-9_-]{1,24}$/;

export async function discover(dir, { config, log }) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name, 'index.js');
    if (!NAME.test(name) || name === 'core' || !fs.existsSync(file)) continue;
    if (config.modules[name]?.enabled === false) { out.push({ name, off: 'switched off in config.json' }); continue; }
    try {
      const def = (await import(pathToFileURL(file).href)).default;
      if (def?.name !== name) throw new Error(`module name "${def?.name}" must equal its folder "${name}"`);
      out.push({ name, def });
    } catch (e) { log.error(`module ${name} could not be loaded:`, e); out.push({ name, off: `could not be loaded: ${e.message}`, failed: true }); }
  }
  return out;
}

/** Builds everything that does not need a Discord login. Used by index.js and by the test kit. */
export function createCore({ client, config, db, log, voice: makeVoice, getEnv = () => ({}), confirmTimeoutMs }) {
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  bus.on('error', (e) => log.error('bus:', e));
  setDefaultLang(config.language);
  const i18n = createI18n(config.language);
  const can = createCan(config);
  const { confirm, onButton: onConfirm } = createConfirm({ i18n, timeoutMs: confirmTimeoutMs });
  const consent = createConsent({ db, i18n, bus, log: log.child('consent') });
  const mods = new Map();        // name -> { name, def, ctx, state:'on'|'off'|'failed', reason }
  const actions = createActions({ can, confirm, i18n, log, moduleCtx: (name) => mods.get(name)?.ctx, bus });
  const core = { client, db, bus, i18n, can, confirm, consent, actions, mods, config, log };
  core.voice = makeVoice(core);
  const base = { client, db, voice: core.voice, bus, actions, can, confirm, consent, appConfig: config };

  function makeCtx(def) {
    const ctx = { ...base, name: def.name, core: def.name === 'core' ? core : undefined };
    ctx.config = merge(def.defaults ?? {}, config.modules[def.name] ?? {});
    ctx.log = log.child(def.name);
    ctx.t = i18n.for(def.name);
    ctx.both = i18n.both(def.name);            // Arabic line, then English line
    ctx.langOf = langOf;                       // (guildId, userId) -> 'ar' | 'en', the person's own setting
    ctx.env = Object.freeze(getEnv(def.env ?? []));
    ctx.isEnabled = (name) => mods.get(name)?.state === 'on';
    /** Switch this module (or a part of it) off with a reason that /status shows. */
    ctx.disable = (reason) => { const m = mods.get(def.name); m.state = 'off'; m.reason = String(reason); ctx.log.warn(`off: ${reason}`); };
    return ctx;
  }

  function add(entry) {
    const { name, def } = entry;
    if (!def) { mods.set(name, { name, state: entry.failed ? 'failed' : 'off', reason: entry.off }); return null; }
    const m = { name, def, state: 'on', reason: null };
    mods.set(name, m);
    if (def.strings) i18n.add(name, def.strings);
    m.ctx = makeCtx(def);
    try { for (const a of def.actions ?? []) actions.register(a, name); } catch (e) { fail(m, e); }
    return m;
  }
  function fail(m, e) {
    m.state = 'failed';
    m.reason = e.message;
    actions.removeModule(m.name);
    log.error(`module ${m.name} is off because of an error:`, e);
  }
  async function init() {
    for (const m of mods.values()) {
      if (m.state !== 'on' || !m.def.init) continue;
      try { await m.def.init(m.ctx); } catch (e) { fail(m, e); }
    }
    for (const m of mods.values()) if (m.state === 'off' && m.def) actions.removeModule(m.name);
  }
  async function stop() {
    for (const m of [...mods.values()].reverse()) {
      if (!m.def?.stop) continue;
      try { await Promise.race([m.def.stop(m.ctx), new Promise((r) => { setTimeout(r, 8000).unref(); })]); } catch (e) { log.error(`stopping ${m.name}:`, e); }
    }
    core.voice.stop?.();
  }

  const active = () => [...mods.values()].filter((m) => m.state === 'on');
  const commandMap = () => new Map(active().flatMap((m) => (m.def.commands ?? []).map((c) => [c.data.name, { ...c, module: m }])).reverse());   // the first one wins, as in commandJson
  function commandJson() {
    const seen = new Map();
    for (const m of active()) for (const c of m.def.commands ?? []) {
      const json = c.data.toJSON?.() ?? c.data;
      if (seen.has(json.name)) { log.error(`command /${json.name} exists in ${seen.get(json.name).m} and ${m.name}; the second one is ignored`); continue; }
      seen.set(json.name, { m: m.name, json });
    }
    if (seen.size > 100) log.error('more than 100 slash commands: Discord refuses the rest');
    return [...seen.values()].map((x) => x.json).slice(0, 100);
  }
  const intents = () => [...new Set(active().flatMap((m) => m.def.intents ?? []))];
  const partials = () => [...new Set(active().flatMap((m) => m.def.partials ?? []))];

  async function dispatchEvent(name, ...args) {
    if (name === 'interactionCreate') await handleInteraction(args[0]);
    await Promise.all(active().filter((m) => m.def.events?.[name]).map(async (m) => {
      try { await m.def.events[name](m.ctx, ...args); } catch (e) { log.error(`${m.name} ${name}:`, e); }
    }));
  }
  const eventNames = () => [...new Set(['interactionCreate', ...active().flatMap((m) => Object.keys(m.def.events ?? {}))])];

  async function handleInteraction(i) {
    // Every module uses i.locale for its texts. Discord has no Arabic, so it carries Jarvis's own setting from here on.
    i.discordLocale = i.locale;
    i.locale = langOf(i.guildId, i.user?.id);
    const t = i18n.for('core');
    const say = (key) => (i.deferred || i.replied ? i.followUp : i.reply).call(i, { content: t(key, {}, i.locale), flags: 64 });
    try {
      if (config.guild_ids.length && !config.guild_ids.includes(i.guildId)) return;
      const isCommand = i.isChatInputCommand?.() || i.isContextMenuCommand?.();
      if (isCommand || i.isAutocomplete?.()) {
        const c = commandMap().get(i.commandName);
        if (!c) { if (isCommand) await say('off_now'); else await i.respond([]); return; }   // switched off after Discord got the list
        if (!i.guild || !i.member) { if (isCommand) await say('only_server'); return; }
        const ok = can(i.member, c.level ?? 'owner');
        if (i.isAutocomplete?.()) { if (ok && c.autocomplete) await c.autocomplete(i, c.module.ctx); else await i.respond([]); return; }
        if (!ok) { await say('not_allowed'); return; }
        await c.run(i, c.module.ctx);
        return;
      }
      if (typeof i.customId !== 'string') return;     // buttons, menus and forms: customId "module:anything:..."
      const [scope, ...rest] = i.customId.split(':');
      if (scope === 'core' && rest[0] === 'confirm') { await onConfirm(i, rest.slice(1)); return; }
      if (scope === 'core' && rest[0] === 'consent') { await consent.onButton(i, rest.slice(1)); return; }
      const m = mods.get(scope);
      if (m?.state === 'on' && m.def.onComponent) await m.def.onComponent(i, m.ctx, rest);
      else if (m) await say('off_now');
    } catch (e) {
      log.error(`interaction ${i.commandName ?? i.customId ?? ''}:`, e);
      if (!i.isAutocomplete?.()) await Promise.resolve(say('error')).catch(() => {});
    }
  }

  /** Everything about one user, in every module. A hook may return {kept: {ar, en}}: what stays and why; the user is told. */
  async function forget(userId) {
    const failed = []; const kept = [];
    consent.revoke(userId);                            // first, so nothing new is stored
    for (const m of mods.values()) {
      if (!m.def?.forget) continue;
      try { const r = await m.def.forget(userId, m.ctx); if (r?.kept) kept.push(r.kept); } catch (e) { failed.push(m.name); log.error(`forget in ${m.name}:`, e); }
    }
    return { failed, kept };
  }

  add({ name: 'core', def: coreModule });
  return Object.assign(core, { add, init, stop, active, commandJson, intents, partials, dispatchEvent, eventNames, handleInteraction, forget });
}
