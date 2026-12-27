// "Are you sure?" buttons. Only the member who asked can press them.
import { randomBytes } from 'node:crypto';
import { langOf } from './lang.js';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';

export function createConfirm({ i18n, timeoutMs = 30_000 }) {
  const waiting = new Map();
  const t = i18n.for('core');

  async function confirm(target, text, member) {
    if (!target || !member) return false;
    const nonce = randomBytes(8).toString('hex');
    const isInteraction = typeof target.isRepliable === 'function';
    const locale = langOf(member.guild?.id, member.id);
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`core:confirm:${nonce}:yes`).setLabel(t('confirm', {}, locale)).setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`core:confirm:${nonce}:no`).setLabel(t('cancel', {}, locale)).setStyle(ButtonStyle.Secondary));
    const body = `${isInteraction ? '' : `<@${member.id}> `}${t('confirm_q', { text }, locale)}`.slice(0, 1900);
    const msg = { content: body, components: [row], allowedMentions: { users: [member.id] } };
    const answer = new Promise((resolve) => {
      const timer = setTimeout(() => { waiting.delete(nonce); resolve(false); }, timeoutMs);
      waiting.set(nonce, { userId: member.id, resolve: (v) => { clearTimeout(timer); waiting.delete(nonce); resolve(v); } });
    });
    let sent;
    try {
      if (!isInteraction) sent = await target.send(msg);
      else if (target.deferred || target.replied) await target.editReply(msg);
      else await target.reply({ ...msg, flags: 64 });
    } catch (e) { waiting.get(nonce)?.resolve(false); throw e; }
    const yes = await answer;
    if (sent) await sent.edit({ components: [] }).catch(() => {});
    else await target.editReply({ components: [] }).catch(() => {});
    return yes;
  }

  async function onButton(interaction, [nonce, choice]) {
    const w = waiting.get(nonce);
    if (!w) return interaction.reply({ content: t('expired', {}, interaction.locale), flags: 64 });
    if (interaction.user.id !== w.userId) return interaction.reply({ content: t('not_yours', {}, interaction.locale), flags: 64 });
    await interaction.deferUpdate().catch(() => {});
    w.resolve(choice === 'yes');
  }
  return { confirm, onButton };
}
