// Built-in commands: /status, /help, /consent, /forgetme.
import { SlashCommandBuilder } from 'discord.js';

const two = (b, name, en, ar) => b.setName(name).setDescription(`${ar} · ${en}`);
const label = (ctx, s, l) => ctx.t(s === 'yes' ? 'on' : s === 'no' ? 'off' : 'unset', {}, l);

async function statusLines(ctx, i) {
  const { mods } = ctx.core;
  const s = Math.floor(process.uptime());
  const lines = [`**${ctx.t('status_title', {}, i.locale)}**`, ctx.t('uptime', { h: Math.floor(s / 3600), m: Math.floor(s / 60) % 60, mb: Math.round(process.memoryUsage.rss() / 1048576) }, i.locale)];
  const v = ctx.voice.current(i.guild.id);
  if (v) lines.push(ctx.t('voice_in', { name: i.guild.channels.cache.get(v.channelId)?.name ?? v.channelId }, i.locale));
  for (const m of mods.values()) {
    if (m.name === 'core') continue;
    let extra = m.state === 'on' ? '' : `: ${m.reason ?? ''}`;
    if (m.state === 'on' && m.def.status) { try { const r = await m.def.status(m.ctx, i); if (r) extra = `: ${r}`; } catch (e) { extra = `: ${e.message}`; } }
    lines.push(`${{ on: '🟢', off: '⚪', failed: '🔴' }[m.state]} ${m.name}${extra}`);
  }
  return lines.join('\n').slice(0, 1990);
}

export const coreModule = {
  name: 'core',
  commands: [
    {
      data: two(new SlashCommandBuilder(), 'status', 'What is running', 'Jarvis شغال إزاي دلوقتي'), level: 'everyone',
      async run(i, ctx) { await i.reply({ content: await statusLines(ctx, i), flags: 64, allowedMentions: { parse: [] } }); },
    },
    {
      data: two(new SlashCommandBuilder(), 'help', 'List of commands', 'كل الأوامر'), level: 'everyone',
      async run(i, ctx) {
        const out = [`**${ctx.t('help_title', {}, i.locale)}**`];
        for (const m of ctx.core.active()) {
          const list = (m.def.commands ?? []).filter((c) => ctx.can(i.member, c.level ?? 'owner'))
            .map((c) => { const j = c.data.toJSON(); return j.description ? `/${j.name}: ${j.description}` : j.name; });
          if (list.length) out.push(`__${m.name}__`, ...list);
        }
        const pages = [''];
        for (const l of out) { if (pages.at(-1).length + l.length > 1900) pages.push(''); pages[pages.length - 1] += `${l}\n`; }
        await i.reply({ content: pages[0], flags: 64 });
        for (const p of pages.slice(1, 5)) await i.followUp({ content: p, flags: 64 });
      },
    },
    {
      data: two(new SlashCommandBuilder(), 'consent', 'See or change your voice consent', 'شوف أو غيّر موافقتك على الصوت')
        .addStringOption((o) => o.setName('kind').setDescription('record / listen').addChoices({ name: 'recording / تسجيل', value: 'record' }, { name: 'voice commands / أوامر صوتية', value: 'listen' }))
        .addBooleanOption((o) => o.setName('allow').setDescription('yes / no')), level: 'everyone',
      async run(i, ctx) {
        const kind = i.options.getString('kind');
        const allow = i.options.getBoolean('allow');
        if (kind && allow !== null) ctx.consent.set(i.user.id, kind, allow);
        await i.reply({ content: ctx.t('consent_state', { record: label(ctx, ctx.consent.state(i.user.id, 'record'), i.locale), listen: label(ctx, ctx.consent.state(i.user.id, 'listen'), i.locale) }, i.locale), flags: 64 });
      },
    },
    {
      data: two(new SlashCommandBuilder(), 'forgetme', 'Delete everything saved about you', 'امسح كل حاجة محفوظة عنك'), level: 'everyone',
      async run(i, ctx) {
        await i.deferReply({ flags: 64 });
        const yes = await ctx.confirm(i, ctx.t('forget_q', {}, i.locale), i.member);
        let text = ctx.t('cancelled', {}, i.locale);
        if (yes) {
          const { failed, kept } = await ctx.core.forget(i.user.id);
          text = [failed.length ? ctx.t('forget_partial', { list: failed.join(', ') }, i.locale) : ctx.t('forget_done', {}, i.locale), ...kept.map((k) => k[i.locale] ?? k.ar)].join('\n');
        }
        await i.editReply({ content: text, components: [] });
      },
    },
  ],
};
