// Per-person consent. has() is true only after that person pressed yes themselves.
// kinds: 'record' (voice saved to a file) and 'listen' (voice commands, never saved).
import { langOf } from './lang.js';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';

export const KINDS = ['record', 'listen'];

export function createConsent({ db, i18n, bus, log }) {
  db.exec(`CREATE TABLE IF NOT EXISTS consent (user_id TEXT NOT NULL, kind TEXT NOT NULL, yes INTEGER NOT NULL, date TEXT NOT NULL, PRIMARY KEY (user_id, kind))`);
  const q = {
    all: db.prepare('SELECT * FROM consent'),
    set: db.prepare('INSERT INTO consent VALUES (?, ?, ?, ?) ON CONFLICT(user_id, kind) DO UPDATE SET yes = excluded.yes, date = excluded.date'),
    del: db.prepare('DELETE FROM consent WHERE user_id = ? AND kind = ?'),
  };
  const cache = new Map(q.all.all().map((r) => [`${r.kind}:${r.user_id}`, { yes: r.yes === 1, date: r.date }])); // read for every packet
  const hooks = new Map();
  const both = i18n.both('core');
  const t = i18n.for('core');
  const check = (kind) => { if (!KINDS.includes(kind)) throw new Error(`unknown consent kind ${kind}`); };

  const has = (userId, kind) => cache.get(`${kind}:${userId}`)?.yes === true;
  /** 'yes' | 'no' | null (never answered) */
  const state = (userId, kind) => { const c = cache.get(`${kind}:${userId}`); return c ? (c.yes ? 'yes' : 'no') : null; };

  function set(userId, kind, yes) {
    check(kind);
    const date = new Date().toISOString();
    if (!yes) cache.set(`${kind}:${userId}`, { yes: false, date });  // stop first, then store
    q.set.run(userId, kind, yes ? 1 : 0, date);
    cache.set(`${kind}:${userId}`, { yes: Boolean(yes), date });
    bus.emit('consent', { userId, kind, yes: Boolean(yes) });
  }
  function revoke(userId, kind) {
    for (const k of kind ? [kind] : KINDS) {
      check(k);
      cache.delete(`${k}:${userId}`);
      q.del.run(userId, k);
      bus.emit('consent', { userId, kind: k, yes: false, revoked: true });
    }
  }

  const buttons = (kind) => new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`core:consent:${kind}:yes`).setLabel('موافق / Yes').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`core:consent:${kind}:no`).setLabel('لا / No').setStyle(ButtonStyle.Danger));

  /** Posts the visible question with buttons. Throws if it cannot be posted: then nobody may be recorded or heard. */
  async function ask(channel, userIds, kind, { intro } = {}) {
    check(kind);
    const ids = [].concat(userIds ?? []).slice(0, 50);
    const people = ids.map((id) => `<@${id}>`).join(' ');
    const content = [people, intro ?? both(`consent_${kind}_q`), both('consent_foot')].filter(Boolean).join('\n').slice(0, 2000);
    return channel.send({ content, components: [buttons(kind)], allowedMentions: { users: ids } });
  }

  /** Lets a module add to the private answer after a button press: fn({userId, yes, interaction}) -> {content?, components?} */
  const onAnswer = (kind, fn) => { check(kind); hooks.set(kind, fn); return () => hooks.delete(kind); };

  async function onButton(interaction, [kind, choice]) {
    check(kind);
    const yes = choice === 'yes';
    set(interaction.user.id, kind, yes);
    log.info(`consent ${kind}=${choice} from ${interaction.user.id}`);
    const extra = (await hooks.get(kind)?.({ userId: interaction.user.id, yes, interaction })) ?? {};
    await interaction.reply({
      content: [t(`consent_${choice}_${kind}`, {}, langOf(interaction.guildId, interaction.user.id)), extra.content].filter(Boolean).join('\n'),
      components: extra.components ?? [], flags: 64,
    });
  }
  return { has, state, set, revoke, ask, onAnswer, onButton, buttons };
}
