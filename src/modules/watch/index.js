// YouTube together: the bot opens Discord's own "Watch Together" activity in the voice room (invite with an embedded application).
// Bots have no API to send video, and playing YouTube's sound alone is against its rules, so this is the allowed way.
// Limits set by Discord: the bot cannot load the video into the activity, and cannot skip or pause it. People paste the link (computer) or search the name (phone).
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, InviteTargetType, PermissionFlagsBits as P, SlashCommandBuilder, StringSelectMenuBuilder, escapeMarkdown } from 'discord.js';
import { api } from '../music/lib/net.js';

export const WATCH_TOGETHER = '880218394199220334';
export const deps = { api };
const DAY = 86_400_000;

/** Video id from any YouTube link, or null. */
export function videoId(link) {
  let u; try { u = new URL(String(link).trim()); } catch { return null; }
  const h = u.hostname.replace(/^(www|m|music)\./, '');
  let id = null;
  if (h === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (h === 'youtube.com' || h === 'youtube-nocookie.com') id = u.searchParams.get('v') ?? /^\/(?:shorts|live|embed|v)\/([^/?]+)/.exec(u.pathname)?.[1] ?? null;
  return /^[\w-]{11}$/.test(id ?? '') ? id : null;
}
const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;
export const searchUrl = (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
const unescape = (s) => String(s).replace(/&(amp|lt|gt|quot|#39);/g, (_, c) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[c]);

/** Official oEmbed: title and channel of one video. */
export async function videoInfo(id) {
  try {
    const j = await deps.api(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl(id))}`);
    return { id, title: j.title, channel: j.author_name, url: watchUrl(id), thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` };
  } catch { return { id, title: null, channel: null, url: watchUrl(id), thumb: null }; }
}
const cache = new Map();
/** Official YouTube Data API. 100 searches a day are free; answers are kept for one day. [] without a key. */
export async function search(q, key, limit = 5) {
  if (!key) return [];
  const k = q.trim().toLowerCase();
  const old = cache.get(k);
  if (old && Date.now() - old.at < DAY) return old.list;
  const p = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: String(limit), q, key, safeSearch: 'moderate' });
  const j = await deps.api(`https://www.googleapis.com/youtube/v3/search?${p}`);
  const list = (j.items ?? []).filter((x) => x.id?.videoId).map((x) => ({ id: x.id.videoId, title: unescape(x.snippet.title), channel: unescape(x.snippet.channelTitle), url: watchUrl(x.id.videoId), thumb: x.snippet.thumbnails?.medium?.url ?? null }));
  if (cache.size > 300) cache.clear();
  cache.set(k, { at: Date.now(), list });
  return list;
}
const rooms = new Map();
/** One press link that opens Watch Together in this voice room. Throws when Discord refuses. */
export async function openInvite(channel) {
  const old = rooms.get(channel.id);
  if (old && old.until > Date.now()) return old.url;
  const inv = await channel.createInvite({ targetType: InviteTargetType.EmbeddedApplication, targetApplication: WATCH_TOGETHER, maxAge: 7200, maxUses: 0, unique: true, reason: 'Watch Together' });
  const url = `https://discord.gg/${inv.code}`;
  if (rooms.size > 200) rooms.clear();
  rooms.set(channel.id, { url, until: Date.now() + 6_600_000 });
  return url;
}

/**
 * The card for a link or a song name. Used by /watch and by /play when a song is not inside the bot.
 * Always useful: without a voice room, a permission or a key it still gives a YouTube button and the text to paste.
 */
export async function watchView(ctx, { member, query, extra = [], intro, env = ctx.env, lang = ctx.langOf(member?.guild?.id, member?.id) }) {
  const L = (ar, en) => (lang === 'en' ? en : ar);
  const id = videoId(query);
  let found = [], error = null;
  if (id) found = [await videoInfo(id)];
  else { try { found = await search(query, env.YOUTUBE_API_KEY); } catch (e) { error = e; ctx.log.warn(`youtube search: ${e.message}`); } }
  const v = found[0];
  const room = member?.voice?.channel;
  let invite = null, why = null;
  if (!room) why = L('ادخل روم صوتي الأول عشان أفتحلكم المشاهدة مع بعض.', 'Join a voice channel first and I will open it for everybody.');
  else if (!room.permissionsFor(member.guild.members.me)?.has(P.CreateInstantInvite)) why = L('محتاج صلاحية «إنشاء دعوة» في الروم دي.', 'I need the "Create Invite" permission in this channel.');
  else { try { invite = await openInvite(room); } catch (e) { ctx.log.warn(`watch invite: ${e.message}`); why = L('ديسكورد مارضيش يفتحها. افتحها بنفسك: زرار الأنشطة 🚀 في الروم، وبعدين Watch Together.', 'Discord refused. Open it yourself: the Activities button 🚀 in the channel, then Watch Together.'); } }
  const paste = v?.url ?? (id ? watchUrl(id) : query);
  const lines = [];
  if (intro) lines.push(intro);
  if (invite) lines.push(L('1️⃣ دوس **افتح المشاهدة** وانت في الروم.', '1️⃣ Press **Open together** while you are in the channel.'), `2️⃣ ${v || id ? L('الصق اللينك ده جوه (من الموبايل: اكتب الاسم في البحث):', 'Paste this link inside (on a phone: search the name):') : L('اكتب الاسم ده في البحث:', 'Search for this name:')}`);
  else if (why) lines.push(why);
  lines.push(`\`\`\`\n${String(paste).replace(/`/g, "'").slice(0, 300)}\n\`\`\``);
  const e = new EmbedBuilder().setColor(0xff0033).setTitle((v?.title ? escapeMarkdown(v.title) : L('نتفرج سوا على يوتيوب', 'YouTube together')).slice(0, 250)).setDescription(lines.join('\n').slice(0, 3000)).setFooter({ text: v?.channel ? `YouTube · ${v.channel}`.slice(0, 200) : 'YouTube' });
  if (v?.url) e.setURL(v.url);
  if (v?.thumb) e.setThumbnail(v.thumb);
  const row = new ActionRowBuilder();
  if (invite) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(invite).setLabel(L('افتح المشاهدة', 'Open together')).setEmoji('📺'));
  row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL((v?.url ?? searchUrl(query)).slice(0, 512)).setLabel(v ? 'YouTube' : L('دور في يوتيوب', 'Search YouTube')), ...extra);
  const components = [row];
  if (!id && found.length > 1) components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('watch:pick').setPlaceholder(L('مش ده؟ اختار فيديو تاني', 'Not this one? Pick another')).addOptions(found.map((x) => ({ label: (x.title || x.id).slice(0, 100), description: (x.channel || 'YouTube').slice(0, 100), value: x.id })))));
  return { view: { embeds: [e], components }, invite, video: v ?? null, why, error };
}

const cmd = new SlashCommandBuilder().setName('watch').setDescription('نتفرج على يوتيوب سوا في الروم · Watch YouTube together')
  .addStringOption((o) => o.setName('video').setDescription('لينك أو اسم الفيديو · link or name').setRequired(true).setMaxLength(300));

export default {
  name: 'watch', intents: [], permissions: [P.CreateInstantInvite], env: ['YOUTUBE_API_KEY'],
  status: (ctx) => (ctx.env.YOUTUBE_API_KEY ? 'بحث يوتيوب شغال' : 'شغال باللينكات؛ البحث بالاسم محتاج YOUTUBE_API_KEY'),
  commands: [{
    data: cmd, level: 'everyone',
    async run(i, ctx) {
      await i.deferReply();
      const r = await ctx.actions.invoke('watch.start', { query: i.options.getString('video') }, { member: i.member, guild: i.guild, channel: i.channel, interaction: i });
      await i.editReply({ content: i.locale === 'en' ? r.say_en : r.say_ar, ...r.view });
    },
  }],
  actions: [{
    name: 'watch.start', description: 'Open Watch Together (YouTube) in the voice room for a video link or a name. The bot cannot control the video.', level: 'everyone', danger: 'none',
    args: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 300 } }, required: ['query'] },
    async run({ query }, { member, channel, source }, ctx) {
      const r = await watchView(ctx, { member, query });
      if (source === 'voice') await channel?.send(r.view);
      return r.invite ? { ok: true, say_ar: 'جهزت المشاهدة، دوس الزرار في الشات.', say_en: 'Watch Together is ready: press the button in the chat.', view: r.view } : { ok: true, say_ar: r.why, say_en: 'I could not open the room activity. The YouTube link is in the chat.', view: r.view };
    },
  }],
  async onComponent(i, ctx, [what]) {
    if (what !== 'pick' || !/^[\w-]{11}$/.test(i.values?.[0] ?? '')) return;
    await i.deferReply();
    const r = await watchView(ctx, { member: i.member, query: watchUrl(i.values[0]) });
    await i.editReply(r.view);
  },
};
