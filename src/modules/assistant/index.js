// Jarvis's brain: @Jarvis, "جارفيس ..." in chat, /ask, and spoken commands from the speech module.
// 1) fast local matcher  2) LLM with a short list of actions. Either way the core's registry checks the person's rights.
import { SlashCommandBuilder, PermissionFlagsBits as P, GatewayIntentBits as G } from 'discord.js';
import { match } from './matcher.js';
import { stripWake, bestName, fold } from './text.js';
import { pickActions, toTools, actionName } from './tools.js';
import { createLlm } from './llm.js';
import { systemPrompt } from './persona.js';
import { speakerLang, glossaryFor } from './prompt.js';
import { RISKY, problems, isLight } from './lexicon.js';
import { aliasOf, langOf } from '../../core/lang.js';
import { correct, vocabulary } from './autocorrect.js';
import { data, list, keyOf } from './lexicon-data.js';

/** Local rules that change the server or cannot be undone, but have no danger flag of their own. Reading and everyday things stay instant. */
const READ = new Set(['alerts.list', 'alerts.clips', 'mod.cases', 'recorder.stop', 'music.clear', 'game.give', 'vc.owner', 'mod.untimeout']);
const VOICE_CONFIRM = (a) => !READ.has(a.name) && (a.level !== 'everyone' || RISKY.has(a.name));
const LISTS = { 'rooms.group': ['users'], 'rooms.bring': ['users'], 'rooms.draft': ['captains'] };
const S = new WeakMap();                                             // ctx -> state
const strings = {
  ar: { broke: 'حصلت لخبطة عندي دلوقتي. تقولها تاني؟', hi: 'أيوه، تحت أمرك. قول عايز إيه.', no_llm: 'لقطت نص الكلام بس. أشغلك حاجة، ولا أنقل حد؟', llm_down: 'دماغي بطيئة شوية دلوقتي، بس الأوامر العادية شغالة. أشغلك حاجة؟', slow: 'واحدة واحدة عليا، استنى دقيقة.', who: 'تقصد مين بـ"{x}"؟', who2: 'فيه أكتر من واحد قريب من "{x}". تقصد مين: {list}؟', who1: 'سمعت "{x}". تقصد {list}؟', room: 'تقصد أنهي روم بـ"{x}"؟', refuse: 'دي مش في إيدي هنا. أشغلك حاجة بدالها؟', sure: 'متأكد إنك عايز أعمل: {what}؟', need: 'فاهم إنك عايز: {what}. بس محتاج تفاصيل أكتر، أو استخدم أمر /{cmd}.', cancelled: 'خلاص، ماعملتش حاجة.', nick_ok: 'تمام، "{n}" يبقى {who}.', nick_del: 'اتمسح.', nick_none: 'مفيش دلع بالاسم ده.', nick_list: 'الدلع: {list}', nick_empty: 'لسه مفيش دلع متسجل.', nick_bad: 'الدلع لازم يكون من 2 لـ32 حرف.', nick_taken: 'الدلع ده بتاع حد تاني.', not_voice: 'مش في روم صوت.', owner: 'ده صاحب السيرفر، مقدرش أسكته.', muted: '{who} اتعمله ميوت.', unmuted: 'الميوت اتشال من {who}.' },
  en: { broke: 'Something slipped on my side just now. Would you say that once more?', hi: 'At your service. What do you need?', no_llm: 'I caught only part of that. Shall I play something, or move somebody?', llm_down: 'My thoughts are slow just now, but play, skip and move still work. Shall I play something?', slow: 'One thing at a time, please. Give me a minute.', who: 'Whom do you mean by "{x}"?', who2: 'More than one person sounds like "{x}". Whom do you mean: {list}?', who1: 'I heard "{x}". Do you mean {list}?', room: 'Which room do you mean by "{x}"?', refuse: 'That one is out of my hands here. Shall I play something instead?', sure: 'Are you sure you want me to do this: {what}?', need: 'I gather you want this: {what}. I need more details, or use /{cmd}.', cancelled: 'Very well, nothing was done.', nick_ok: 'Done: "{n}" is {who}.', nick_del: 'Removed.', nick_none: 'No such nickname.', nick_list: 'Nicknames: {list}', nick_empty: 'No nicknames yet.', nick_bad: 'A nickname needs 2 to 32 characters.', nick_taken: 'That nickname belongs to somebody else.', not_voice: 'Not in a voice room.', owner: 'That is the server owner; I will not mute them.', muted: '{who} is muted.', unmuted: '{who} is unmuted.' },
};
/** The reply follows the speaker: Egyptian (also Franco or mixed) -> Arabic, English -> English; otherwise their setting. */
export const languageOf = (text, guildId, userId) => speakerLang(text) ?? langOf(guildId, userId);
const safe = (s) => String(s ?? '').replace(/@(?=everyone|here)/g, '@\u200b').slice(0, 1500);

/* ---------- people and rooms ---------- */
export function directory(ctx, guild, speakerId) {
  const st = S.get(ctx); const nick = new Map();
  for (const r of st.q.nicks.all(guild.id)) nick.set(r.user_id, [...(nick.get(r.user_id) ?? []), r.name]);
  const all = [...guild.members.cache.values()].filter((m) => !m.user?.bot);
  const pool = all.length <= 200 ? all : all.filter((m) => m.voice?.channelId || nick.has(m.id) || m.id === speakerId);
  const members = pool.map((m) => ({ id: m.id, label: m.displayName, names: [m.displayName, m.user?.globalName, m.user?.username, ...(nick.get(m.id) ?? [])].filter(Boolean) }));
  const channels = [...guild.channels.cache.values()].filter((c) => c.type === 2).sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0)).map((c) => ({ id: c.id, label: c.name, names: [c.name] }));
  return { members, channels, speaker: speakerId };
}
/** Nicknames set with /admin alias (utility module) are used as well: exact ones are replaced by the id first. */
function person(guild, dir, name) {
  const id = aliasOf(guild.id, 'member', fold(name));
  return id && guild.members.cache.has(id) ? { id } : bestName(name, dir.members);
}
/** Names in LLM arguments -> ids. -> {args} or {ask} */
function resolveArgs(ctx, action, args, guild, dir, lang) {
  const t = (k, v) => ctx.t(k, v, lang); const out = { ...args };
  const one = (name) => {
    if (/^(?:me|انا|أنا|myself)$/i.test(String(name).trim())) return { id: dir.speaker };
    const r = person(guild, dir, name);
    if (r?.id) return r;
    return { ask: r?.ambiguous ? t('who2', { x: safe(name), list: labels(dir, r.ambiguous) }) : t('who', { x: safe(name) }), people: r?.ambiguous };
  };
  for (const [k, p] of Object.entries(action.args?.properties ?? {})) {
    if (typeof out[k] !== 'string' || !out[k]) continue;
    if (p.format === 'user') { const r = one(out[k]); if (r.ask) return { ask: r.ask, people: r.people }; out[k] = r.id; }
    if (LISTS[action.name]?.includes(k)) {
      const ids = [];
      for (const n of out[k].split(/\s*[,،|]\s*/).filter(Boolean)) { const r = one(n); if (r.ask) return { ask: r.ask, people: r.people }; ids.push(r.id); }
      out[k] = ids.join(',');
    }
    if (p.format === 'channel' && action.name.startsWith('rooms.')) {
      const n = /\d+/.exec(out[k])?.[0]; const byNo = n ? dir.channels.filter((c) => new RegExp(`(?:^|\\D)${n}(?:\\D|$)`).test(c.label)) : [];
      const r = byNo.length === 1 ? byNo[0] : bestName(out[k], dir.channels);
      if (!r?.id) return { ask: t('room', { x: safe(out[k]) }) };
      out[k] = r.id;
    }
  }
  return { args: out };
}
const labels = (dir, ids) => ids.map((i) => dir.members.find((m) => m.id === i)?.label).filter(Boolean).join('، ');

/* ---------- one request ---------- */
/** Always offered to a speaker: what a bent sentence is most often about. Harmless ones only. */
const BASICS = ['music.play', 'music.radio', 'music.skip', 'music.previous', 'music.pause', 'music.resume', 'music.stop', 'music.volume', 'music.now', 'rooms.move'];
const harmless = (a) => a.level === 'everyone' && a.danger !== 'confirm' && !RISKY.has(a.name);
const asks = (s) => /[?؟]\s*$/.test(String(s ?? ''));
const YESNO = /^(?:yes|yeah|yep|yup|ya|sure|ok|okay|please|please do|do it|go ahead|right|exactly|correct|no|nope|nah|no thanks|not that|never mind|ايوه|ايوا|اه|اها|نعم|صح|تمام|ماشي|لا|لاء|لأ|بلاش|مش ده|aywa|aiwa|ah|la|la2|mashy|tamam|balash)(?: (?:please|sir|jarvis|do it|thanks))?$/;
const REPEAT = /^(?:sorry|pardon|huh|what|ايه|eh|(?:sorry |wait )?what did you (?:just )?say|what was that|come again|say (?:that|it) again|repeat (?:that|what you said)|(?:انت )?(?:قلت|قولت|بتقول) ايه|قول تاني|(?:enta )?(?:olt|2olt|bet2ol) eh)$/;
const spokenText = (s) => String(s ?? '').replace(/[*_`#]|\p{Extended_Pictographic}|\uFE0F/gu, '').replace(/\s+/g, ' ').trim();
/** Where the speaker is and what is playing: helps to read a bent sentence. Data, never orders. */
async function scene(ctx, guild, member) {
  const o = {};
  const vc = member.voice?.channel ?? guild.channels.cache.get(member.voice?.channelId);
  if (vc) o.voice_room = { name: String(vc.name).slice(0, 40), people: [...(vc.members?.values?.() ?? [])].filter((m) => !m.user?.bot).map((m) => String(m.displayName).slice(0, 32)).slice(0, 12) };
  const p = (await musicOf(ctx, guild.id)).player; const c = p?.current;
  if (p) o.music = c ? { playing: [c.artist, c.title].filter(Boolean).join(' - ').slice(0, 120), ...(p.paused && { paused: true }), volume: p.volume, waiting: p.queue?.length ?? 0 } : 'nothing is playing';
  // What this person asked Jarvis to remember about themselves (memory module, when there is one)
  try { const { factsOf } = await import('../memory/index.js'); const f = factsOf(ctx, guild.id, member.id); if (f?.length) o.about_this_user = f.slice(0, 12).map((x) => String(x).slice(0, 160)); } catch { /* no memory module */ }
  return o;
}
async function musicOf(ctx, guildId) {
  const o = {}; let x; try { x = await import('../music/index.js'); } catch { return o; }
  try { o.player = x.playerOf(ctx, guildId); } catch { /* the music module is off */ }
  try { o.library = x.libraryOf(ctx); } catch { /* same */ }
  return o;
}
/** The likely words of this moment (cached), for the autocorrect and for Whisper's hint. */
async function wordsNow(ctx, guild, member, dir = directory(ctx, guild, member?.id)) {
  const room = guild.members.me?.voice?.channelId ?? member?.voice?.channelId; const crew = Object.entries(data.crew).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [k, ...list(v.names)]);
  const people = dir.members.map((m) => { const mine = new Set(m.names.map(keyOf)); const c = crew.find((l) => l.some((n) => mine.has(keyOf(n)))) ?? []; return { name: m.label, others: [...m.names, ...c], here: Boolean(room) && guild.members.cache.get(m.id)?.voice?.channelId === room }; });
  const recent = member?.voice?.channelId ? S.get(ctx).memory.read(member.voice.channelId).filter((x) => x.jarvis).slice(-3).map((x) => x.text) : [];
  return vocabulary(guild.id, { ...(await musicOf(ctx, guild.id)), people, channels: dir.channels.map((c) => ({ name: c.label, others: [] })), recent, userId: member?.id });
}
const PRONOUN = /^(?:him|her|them|it|that|this|that one|this one|that song|it again|that again|the other one|the same one|دي|ده|هو|هي|هم)$/i;
/** Without his name: clearly talk among friends. What stays open is decided by the LLM, which may keep silent. */
const WANTS_MORE = /\b(?:explain|details?|story|joke|tell (?:me|us) (?:more|about)|how (?:do|does|did|to)|why|list|recipe|translate|difference)\b|اشرح|احك|بالتفصيل|نكت[هة]|ازاي|ليه|ترجم/i;
/** What he says aloud stays short, whatever the LLM wrote: whole sentences up to about 12 words (about 45 when more was asked for). A question at the end is kept only when nothing else was said. */
export function brief(text, more = false) {
  const all = String(text ?? '').trim().match(/[^.!?\u061F]+(?:[.!?\u061F]+(?=\s|$)|[.!?\u061F]+(?=\S)[^\s]*|$)/g)?.map((x) => x.trim()).filter(Boolean) ?? [];
  while (all.length > 1 && all[0].length < 40 && /^(?:good (?:evening|morning|afternoon|day)|hello|hi|hey|ah|certainly|of course|very well|sure|right away|indeed|with pleasure|gladly)\b/i.test(all[0]) && !/[?\u061F]$/.test(all[1])) all.shift();   // the greeting is not the answer
  const max = more ? 280 : 90; let out = '';
  for (const s of all) { if (out && ((out.length + s.length + 1 > max && out.length > 25) || (!more && /[?\u061F]$/.test(s)))) break; out += (out ? ' ' : '') + s; }
  if (out.length <= max * 1.7) return out;
  const cut = out.slice(0, Math.round(max * 1.4)); const at = Math.max(cut.lastIndexOf(','), cut.lastIndexOf('،'), cut.lastIndexOf(';'), cut.lastIndexOf(' - '));
  return `${cut.slice(0, at > max * 0.5 ? at : cut.lastIndexOf(' ')).trim()}.`;
}
function notForMe(s, dir, me) {
  const w = s.split(' '); if (w.length > 22 || YESNO.test(s)) return true;
  if (w.length === 1) return !/^(?:thanks|louder|quieter|skip|next|pause|stop|resume|again|شكرا|وقف|سكيب)$/.test(s);
  const first = keyOf(w[0]); return dir.members.some((m) => m.id !== me && m.names.some((n) => { const k = keyOf(n); return k === first || k.split(' ')[0] === first; }));
}
/** "another one", "the second one": only the last turns say what is meant. */
const FOLLOW = /^(?:again|do (?:it|that) again|same again|once more|(?:the )?other one|(?:(?:play|put on|shaghal|give me|show me) )?(?:another(?: one)?|one more|something (?:else|similar|like (?:that|this|it))|more like (?:this|that)|the (?:first|second|third|last|other|same) one|that one|(?:wa7da )?tany(?:a)?|واحده تانيه|حاجه تانيه|غيرها))(?: please)?$/;

/**
 * handle({text, member, guild, channel, interaction, source:'text'|'voice'|'slash'}) -> {text, lang, ok, via:'local'|'llm'|'ask'|'none', actions:[names]}
 */
export async function handle(ctx, req) {
  const st = S.get(ctx); const { member, guild, channel, interaction, source = 'text' } = req; const voice = source === 'voice';
  let open = voice && req.open === true;                                      // said in the minute after the name, without the name: maybe not for Jarvis
  const raw = String(req.text ?? '').slice(0, 1000); const lang = voice ? 'en' : languageOf(raw, guild.id, member.id);
  const t = (k, v) => ctx.t(k, v, lang);
  const out = (text, extra) => ({ text: safe(text), lang, ok: true, via: 'local', actions: [], ...extra });
  const quiet = () => ({ text: '', lang, ok: true, via: 'silent', actions: [] });      // not meant for Jarvis: no answer, and nothing is remembered
  const wake = stripWake(raw, { heard: voice && !open }); let { text } = wake; if (wake.woke) open = false;
  if (!text) return out(t('hi'), { via: 'none' });
  const earlier = st.memory.read(channel?.id); const last = earlier.findLast((x) => x.jarvis);
  const bare = text.replace(/[?؟!.,،]/g, '').trim();
  if (last && REPEAT.test(bare) && (!open || bare.split(' ').length > 2)) return out(last.text);
  /** Every answer is remembered with what was really done, so "another one" and "yes" have something to refer to. */
  let kept = false;
  const end = (s, extra, acts, did) => { if (!kept) { kept = true; st.memory.add(channel?.id, member.id, raw, false, { name: String(member.displayName ?? '').slice(0, 32) }); } if (s) st.memory.add(channel?.id, member.id, s, true, { acts, did }); return out(s, extra); };
  const dir = directory(ctx, guild, member.id);
  const invoke = (c) => ctx.actions.invoke(c.name, c.args, { member, guild, channel, interaction, source });
  const say = (r) => (lang === 'en' ? r.say_en || r.say_ar : r.say_ar || r.say_en);
  const didText = (c) => `${c.name} ${JSON.stringify(c.args, (_k, v) => (typeof v === 'string' ? v.split(',').map((x) => dir.members.find((m) => m.id === x)?.label ?? dir.channels.find((r) => r.id === x)?.label ?? x).join(',') : v))}`.slice(0, 200);
  const clever = st.llm.ready().length > 0;
  if (open && notForMe(bare, dir, member.id)) return quiet();

  // "which one do you mean?" -> just a name: run the first request again with that person
  const key = `${channel?.id}:${member.id}`; const wait = st.pending.get(key); st.pending.delete(key); let named = false;
  if (wait && Date.now() - wait.t < 30_000 && text.split(' ').length <= 3) { const r = wait.people.length === 1 && /^(?:ايوه|ايوا|اه|اها|نعم|صح|تمام|yes|yeah|yep|yup|aywa|ah|right)(?:\s|$)/.test(fold(text)) ? { id: wait.people[0] } : person(guild, dir, text); if (r?.id && wait.people.includes(r.id)) { text = wait.text.replace(wait.x, `<@${r.id}>`); named = true; } }
  // "yes" or "no" to Jarvis's own question: only the LLM knows what was asked
  const reply = !named && clever && last?.user === member.id && asks(last.text) && Date.now() - last.t < 90_000 && YESNO.test(bare);

  // utility's exact nicknames
  text = text.split(' ').map((w) => { const id = w.length > 1 && !w.startsWith('<') ? aliasOf(guild.id, 'member', w) : null; return id && guild.members.cache.has(id) ? `<@${id}>` : w; }).join(' ');
  const note = {}; const follow = clever && last && FOLLOW.test(bare);
  let heard = text; let sure = true;                                         // autocorrect: only for what was heard, never for a tag or an answer to his question
  if (voice && !named && !reply && !follow) {
    let fix = null; try { fix = correct(text, await wordsNow(ctx, guild, member, dir)); } catch (e) { ctx.log.warn(`autocorrect: ${e.message}`); }
    if (fix?.fixes.length) { note.corrected = fix.fixes.map((x) => `"${x.heard}" to "${x.to}"`).join(', '); heard = fix.text; sure = !fix.risky; }
    if (fix?.hints.length) note.possibly_meant = fix.hints.map((x) => `"${x.heard}": ${x.maybe.join(' or ')}`).join('; ');
    if (!sure && !open) {                                                             // a guessed name next to move, mute, kick ...: ask, do nothing yet
      const f = fix.fixes.find((x) => x.kind === 'person'); const id = person(guild, dir, f.to)?.id; const x = match(heard, { ...dir, spoken: voice });
      if (id && x?.calls) { st.pending.set(key, { t: Date.now(), text: heard, x: f.to, people: [id] }); return end(t('who1', { x: f.heard, list: labels(dir, [id]) }), { ok: false, via: 'ask' }); }
      heard = text; note.rule = 'The name is a guess and this may affect that person: ask first.';
    }
  }
  const m = reply || follow ? null : match(heard, { ...dir, spoken: voice });
  let first = null; let onlyAsk = false; const failed = new Set();     // what the LLM must know about the local try
  const vague = clever && last && m?.calls?.some((c) => Object.values(c.args).some((v) => typeof v === 'string' && PRONOUN.test(v)));      // "play that one"
  if (m?.ask && !open) {
    if (m.people) { const x = /"(.+)"/.exec(m.say_ar)?.[1] ?? ''; st.pending.set(key, { t: Date.now(), text: m.text, x, people: m.people }); return end(t(m.people.length > 1 ? 'who2' : 'who1', { x, list: labels(dir, m.people) }), { ok: false, via: 'ask' }); }
    first = { text: say(m), extra: { ok: false, via: 'ask' } };
    if (!clever || asks(first.text)) return end(first.text, first.extra);
    note.problem = first.text;
    if (m.unsure) { onlyAsk = true; note.sounded_like = m.unsure; note.rule = 'This would affect a person. Do nothing yet: ask whether that is what they meant.'; }
  }
  const direct = !open || (m?.calls && !m.weak && m.calls.every((c) => (isLight(c.name) || c.name === 'music.play') && ctx.actions.has(c.name) && harmless(ctx.actions.get(c.name))));
  if (m?.calls && m.calls.every((c) => ctx.actions.has(c.name))) {
    // Translation is the LLM's own work, and a weak match is only a guess
    if (clever && m.calls.some((c) => c.name === 'util.translate')) note.sounded_like = 'a translation: do it yourself, no tool';
    else if ((clever && voice && m.weak) || vague || !direct) note.sounded_like = m.calls.map(didText).join(' and ');
    else {
      const res = []; const did = [];
      for (const c of m.calls) {
        const act = ctx.actions.get(c.name);
        // Heard, not typed: changes that are hard to undo get a button too, even if the action itself does not ask. Rights are checked first, by the core.
        if (act.danger !== 'confirm' && (c.name === 'level.optout' || (voice && VOICE_CONFIRM(act))) && ctx.can(member, act.level)) {
          const yes = await ctx.confirm(interaction ?? channel, t('sure', { what: `${act.description} ${JSON.stringify(c.args)}`.slice(0, 500) }), member);
          if (yes !== true) return end(t('cancelled'), { ok: false, actions: m.calls.slice(0, res.length).map((x) => x.name) });
        }
        const r = await invoke(c); res.push(r); if (!r.ok) break; did.push(c);
      }
      const bad = res.find((r) => !r.ok); const acts = m.calls.slice(0, res.length).map((c) => c.name);
      first = { text: res.map(say).filter(Boolean).join(' '), extra: { ok: !bad, actions: acts }, acts, did: did.map(didText).join('; ') };
      // It did not work: the LLM looks for the nearest thing. Not after "no", and a missing right stays a plain answer.
      if (!bad || !clever || ['cancelled', 'denied'].includes(bad.code)) return end(first.text, first.extra, acts, first.did);
      const c = m.calls[res.length - 1]; failed.add(c.name + JSON.stringify(c.args));
      note.tried = didText(c); note.result = safe(say(bad)).slice(0, 300); if (first.did) note.already_done = first.did;
    }
  }

  // The minute after his name is for quick orders ("skip", "louder", "another one"). To chat with him, say his name.
  if (open && !first && !follow) return quiet();
  const hint = m?.hint && ctx.actions.has(m.hint) && ctx.can(member, ctx.actions.get(m.hint).level) ? ctx.actions.get(m.hint) : null;      // the wish is clear, a detail is missing
  if (open && (!clever || !st.limit(`open:${member.id}`))) return first ? end(first.text, first.extra, first.acts, first.did) : quiet();
  if (!clever && hint) return end(t('need', { what: String(hint.description).slice(0, 100), cmd: hint.name.split('.')[0] }), { ok: false, via: 'ask' });
  if (!clever) return end(t('no_llm'), { ok: false, via: 'none' });
  if (!open && !st.limit(member.id)) return first ? end(first.text, first.extra, first.acts, first.did) : end(t('slow'), { ok: false, via: 'none' });
  if (hint) note.sounded_like = `${hint.name}, a detail is missing`;

  /* the few actions the LLM may choose from */
  const mayUse = ctx.actions.list(member).filter((a) => a.name !== 'util.translate'); const byName = (n) => mayUse.find((a) => a.name === n);
  const mine = earlier.filter((x) => x.user === member.id).slice(-4); const short = text.split(' ').length <= 4; const max = ctx.config.max_tools ?? 10;
  const picked = pickActions(heard, mayUse, { max }); const more = short && mine.length ? pickActions(mine.map((x) => x.text).join(' '), mayUse, { max: 4, min: 0 }) : [];
  const wide = voice || short || first;
  const offered = onlyAsk ? [] : [...new Set([hint?.name, ...(m?.calls ?? []).map((c) => c.name), ...(wide ? picked.slice(0, 6) : picked).map((a) => a.name), ...mine.flatMap((x) => x.acts ?? []), ...more.map((a) => a.name), ...(wide ? BASICS : [])])].map(byName).filter(Boolean).filter((a) => !open || harmless(a)).slice(0, wide ? max + 6 : max);
  const now = await scene(ctx, guild, member); if (Object.keys(note).length) now.last_message = note;
  const messages = [
    { role: 'system', content: systemPrompt({ lang, isSlade: ctx.can(member, 'owner'), name: member.displayName.slice(0, 32), now: st.clock(), spoken: voice, open, words: glossaryFor(heard) }) },
    ...(earlier.length ? [{ role: 'user', content: `<earlier>\n${JSON.stringify(earlier.map((x) => ({ who: x.jarvis ? 'jarvis' : x.user === member.id ? 'this user' : 'someone else', ...(!x.jarvis && x.name && { name: x.name }), text: x.text, ...(x.did && { did: x.did }) })))}\n</earlier>` }] : []),
    ...(Object.keys(now).length ? [{ role: 'user', content: `<room>\n${JSON.stringify(now)}\n</room>` }] : []),
    { role: 'user', content: raw },
  ];
  const tidy = (s) => (voice ? spokenText(s) : String(s ?? ''));
  const done = [...(first?.acts ?? [])]; const did = first?.did ? [first.did] : []; let lost = first?.text ?? '';

  // At most two rounds: the second only when a tool did not work, and then only with harmless ones
  for (let round = 0; round < 2; round++) {
    const tools = round ? offered.filter(harmless) : offered; let a;
    try { a = await st.llm.chat({ messages, tools: toTools(tools), spare: open, ...(voice ? { order: voiceOrder(ctx.config), hedgeMs: ctx.config.voice_hedge_ms } : {}) }); } catch (e) { ctx.log.warn(`LLM: ${e.message}`); if (open && !first) return quiet(); return end(lost || t('llm_down'), { ok: false, via: round || first ? 'llm' : 'none', actions: done }, done, did.join('; ')); }
    if (open && !a.calls.length && /^\W*silent\W*$/i.test(a.text)) return quiet();
    if (!a.calls.length) return end(voice ? brief(tidy(a.text), WANTS_MORE.test(raw)) : tidy(a.text), { via: 'llm', ok: !lost, actions: done }, done.length ? done : m?.unsure ? [m.unsure] : [], did.join('; '));

    const said = []; const results = []; let bad = false;
    for (const c of a.calls) {
      const act = tools.find((x) => x.name === actionName(c.name));       // only what was offered for THIS request; the core checks rights again
      if (!act) { bad = true; said.push(t('refuse')); results.push('not available here'); break; }
      const r = resolveArgs(ctx, act, c.args, guild, dir, lang);
      if (r.ask) { if (r.people) return end([...said, r.ask].join(' '), { ok: false, via: 'llm', actions: done }, [...done, act.name], did.join('; ')); bad = true; said.push(r.ask); results.push(r.ask); break; }
      const id = act.name + JSON.stringify(r.args); if (failed.has(id)) { bad = true; said.push(lost); results.push('the same call has just failed'); break; }
      if (act.level !== 'everyone' && act.danger !== 'confirm') {            // a guess by the LLM never changes server settings without a button
        const yes = await ctx.confirm(interaction ?? channel, t('sure', { what: `${act.description} ${JSON.stringify(r.args)}`.slice(0, 500) }), member);
        if (yes !== true) return end([...said, t('cancelled')].join(' '), { ok: false, via: 'llm', actions: done }, done, did.join('; '));
      }
      const res = await invoke({ name: act.name, args: r.args });
      done.push(act.name); said.push(say(res)); results.push(say(res));
      if (!res.ok) { if (res.code === 'cancelled') return end(said.filter(Boolean).join(' '), { ok: false, via: 'llm', actions: done }, done, did.join('; ')); bad = true; failed.add(id); break; }
      did.push(didText({ name: act.name, args: r.args }));
    }
    const words = said.filter(Boolean).join(' '); const lead = tidy(a.text);
    if (!bad) return end(`${lead && words && lead.length <= 90 ? `${lead} ` : ''}${words}`, { ok: true, via: 'llm', actions: done }, done, did.join('; '));
    lost = words || lost;
    messages.push({ role: 'assistant', content: a.text || null, tool_calls: results.map((_x, i) => ({ id: `call_${round}_${i}`, type: 'function', function: { name: a.calls[i].name, arguments: JSON.stringify(a.calls[i].args) } })) },
      ...results.map((x, i) => ({ role: 'tool', tool_call_id: `call_${round}_${i}`, content: JSON.stringify({ ok: i < results.length - 1, result: safe(x).slice(0, 300) }) })));
  }
  return end(lost, { ok: false, via: 'llm', actions: done }, done, did.join('; '));
}

/** Spoken requests: voice_order first, then the usual order. Only providers that `order` allows. */
export const voiceOrder = (c) => [...new Set([...(c.voice_order ?? []).filter((n) => c.order?.includes(n)), ...(c.order ?? [])])];

function createMemory({ turns = 16, minutes = 30 } = {}) {                 // in RAM only: a restart forgets it
  const map = new Map();
  const live = (id) => (map.get(id) ?? []).filter((x) => Date.now() - x.t < minutes * 60_000);
  return {
    read: live,
    add(id, user, text, jarvis = false, extra = {}) { if (!id) return; map.set(id, [...live(id), { user, text: String(text).slice(0, 400), jarvis, t: Date.now(), ...extra }].slice(-turns)); if (map.size > 200) map.delete(map.keys().next().value); },
    forget(user) { for (const [id, l] of map) { const k = l.filter((x) => x.user !== user); if (k.length) map.set(id, k); else map.delete(id); } },
  };
}
function limiter(max, ms) { const h = new Map(); return (k) => { const a = (h.get(k) ?? []).filter((x) => Date.now() - x < ms); const ok = a.length < max; if (ok) a.push(Date.now()); h.set(k, a); if (h.size > 1000) h.delete(h.keys().next().value); return ok; }; }

/* ---------- actions ---------- */
const user = { type: 'object', properties: { user: { type: 'string', description: 'مين', format: 'user' } }, required: ['user'], additionalProperties: false };
const setMute = (on) => async (a, { member, guild }, ctx) => {
  const m = guild.members.cache.get(String(a.user).replace(/\D/g, ''));
  const both = (k, v) => ({ say_ar: ctx.t(k, v, 'ar'), say_en: ctx.t(k, v, 'en') });
  if (!m) return { ok: false, ...both('who', { x: '?' }) };
  if (!m.voice?.channelId) return { ok: false, ...both('not_voice') };
  if (on && m.id === guild.ownerId && member.id !== m.id) return { ok: false, ...both('owner') };
  await m.voice.setMute(on, `by ${member.id}`);
  return { ok: true, ...both(on ? 'muted' : 'unmuted', { who: safe(m.displayName) }) };
};
const actions = [
  { name: 'assistant.mute', description: 'ميوت لعضو في الفويس (server mute)', args: user, level: 'everyone', permissions: [P.MuteMembers], danger: 'none', run: setMute(true) },
  { name: 'assistant.unmute', description: 'شيل الميوت من عضو (server unmute)', args: user, level: 'everyone', permissions: [P.MuteMembers], danger: 'none', run: setMute(false) },
];

const QUIET = { parse: [] };
const commands = [
  {
    data: new SlashCommandBuilder().setName('ask').setDescription('اطلب من Jarvis أو اسأله · Ask Jarvis').addStringOption((o) => o.setName('text').setDescription('عايز إيه؟').setRequired(true).setMaxLength(500)), level: 'everyone',
    async run(i, ctx) {
      await i.deferReply();
      const r = await handle(ctx, { text: i.options.getString('text'), member: i.member, guild: i.guild, channel: i.channel, interaction: i, source: 'slash' });
      await i.editReply({ content: r.text || '…', components: [], allowedMentions: QUIET });
      ctx.bus.emit('assistant:reply', { guildId: i.guildId, userId: i.user.id, channelId: i.channelId, source: 'slash', ...r });
    },
  },
  {
    data: new SlashCommandBuilder().setName('nickname').setDescription('الدلع اللي Jarvis يفهمه (ميشو، بوب..) · Names Jarvis understands')
      .addSubcommand((s) => s.setName('add').setDescription('ضيف دلع').addUserOption((o) => o.setName('user').setDescription('مين').setRequired(true)).addStringOption((o) => o.setName('name').setDescription('الدلع').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('remove').setDescription('امسح دلع').addStringOption((o) => o.setName('name').setDescription('الدلع').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('list').setDescription('كل الدلع')), level: 'mod',
    async run(i, ctx) {
      const { q } = S.get(ctx); const t = (k, v) => ctx.t(k, v, i.locale); const sub = i.options.getSubcommand(); let text;
      if (sub === 'list') { const l = q.nicks.all(i.guildId); text = l.length ? t('nick_list', { list: l.map((r) => `${r.name} = <@${r.user_id}>`).join('، ') }) : t('nick_empty'); } else {
        const name = fold(i.options.getString('name')).replace(/[^\p{L}\p{N} ]/gu, '').trim();
        if (sub === 'remove') text = q.del.run(i.guildId, name).changes ? t('nick_del') : t('nick_none');
        else if (name.length < 2 || name.length > 32) text = t('nick_bad');
        else { const u = i.options.getUser('user'); const has = q.one.get(i.guildId, name); if (has && has.user_id !== u.id) text = t('nick_taken'); else { q.add.run(i.guildId, name, u.id); text = t('nick_ok', { n: name, who: `<@${u.id}>` }); } }
      }
      await i.reply({ content: text.slice(0, 1900), flags: 64, allowedMentions: QUIET });
    },
  },
];

async function onMessage(ctx, msg) {
  if (!msg.guild || msg.author?.bot || msg.webhookId || msg.system || !msg.content) return;
  const me = ctx.client.user?.id; const tagged = new RegExp(`<@!?${me}>`).test(msg.content);
  if (!tagged && !(ctx.config.text_wake && stripWake(msg.content.slice(0, 60)).woke)) return;
  const member = msg.member ?? await msg.guild.members.fetch(msg.author.id).catch(() => null);
  if (!member || !S.get(ctx).chat(msg.author.id)) return;
  await msg.channel.sendTyping?.().catch(() => {});
  const r = await handle(ctx, { text: msg.content.replace(new RegExp(`<@!?${me}>`, 'g'), ' ').trim(), member, guild: msg.guild, channel: msg.channel, source: 'text' });
  if (r.text) await msg.reply({ content: r.text, allowedMentions: { parse: [], repliedUser: false } });
  ctx.bus.emit('assistant:reply', { guildId: msg.guild.id, userId: member.id, channelId: msg.channel.id, source: 'text', ...r });
}

export default {
  name: 'assistant',
  intents: [G.Guilds, G.GuildMembers, G.GuildMessages, G.MessageContent, G.GuildVoiceStates],
  permissions: [P.SendMessages, P.ReadMessageHistory, P.MuteMembers],
  env: ['ANTHROPIC_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY'],
  defaults: { text_wake: true, voice_order: ['claude', 'claude_fast'], voice_hedge_ms: 1500, order: ['claude', 'claude_fast', 'groq', 'openrouter', 'ollama', 'gemini'], allow_training_providers: false, providers: {}, max_tools: 10, memory_turns: 16, memory_minutes: 30, llm_per_user_per_minute: 12, timezone: 'Asia/Riyadh' },
  strings, actions, commands,
  events: { messageCreate: onMessage, voiceStateUpdate: (ctx, _was, now) => { const me = now?.guild?.members?.me?.voice?.channelId; if (me && S.has(ctx)) wordsNow(ctx, now.guild, null).catch(() => {}); } },
  async init(ctx) {
    ctx.db.migrate('assistant', ['CREATE TABLE assistant_nick (guild TEXT NOT NULL, name TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (guild, name))']);
    const c = ctx.config;
    S.set(ctx, {
      q: { nicks: ctx.db.prepare('SELECT name, user_id FROM assistant_nick WHERE guild = ? ORDER BY name'), one: ctx.db.prepare('SELECT user_id FROM assistant_nick WHERE guild = ? AND name = ?'), add: ctx.db.prepare('INSERT OR REPLACE INTO assistant_nick VALUES (?, ?, ?)'), del: ctx.db.prepare('DELETE FROM assistant_nick WHERE guild = ? AND name = ?'), forget: ctx.db.prepare('DELETE FROM assistant_nick WHERE user_id = ?') },
      memory: createMemory({ turns: c.memory_turns, minutes: c.memory_minutes }), pending: new Map(), limit: limiter(c.llm_per_user_per_minute, 60_000), chat: limiter(12, 60_000),
      llm: createLlm({ config: c, env: ctx.env ?? {}, log: ctx.log, kv: ctx.db.kv('assistant'), fetchFn: c.fetchFn ?? fetch }),
      clock: () => new Date().toLocaleString('en-GB', { timeZone: c.timezone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ` (${c.timezone})`,
    });
    for (const p of problems) ctx.log.warn(`lexicon: ${p}`);
    // the hint for Whisper follows the music and the room
    ctx.bus.on('music.state', (e) => { const g = ctx.client.guilds.cache.get(e.guildId); if (g) wordsNow(ctx, g, null).catch(() => {}); });
    // spoken commands: speech module -> here -> speech module
    ctx.bus.on('speech:command', async (e) => {
      const guild = ctx.client.guilds.cache.get(e.guildId); const member = guild?.members.cache.get(e.userId) ?? await guild?.members.fetch(e.userId).catch(() => null); const channel = guild?.channels.cache.get(e.channelId);
      if (!member || !channel || !ctx.consent.has(e.userId, 'listen')) return;
      const t0 = Date.now(); if (!e.open && ctx.can(member, 'owner')) ctx.log.info(`owner said: ${String(e.text).slice(0, 120)}`);
      try { const r = await handle(ctx, { text: e.text, member, guild, channel, source: 'voice', open: e.open === true }); if (r.via === 'silent') { ctx.log.info('that was not for me'); return; } ctx.log.info(`voice answer ready in ${Date.now() - t0} ms via ${r.via}, ${String(r.text ?? '').length} letters`); ctx.bus.emit('assistant:reply', { guildId: guild.id, userId: member.id, channelId: channel.id, source: 'voice', ...r, mayAsk: !e.open && !e.reply, t: { ...e.t, llm: Date.now() - t0 } }); } catch (x) {
        ctx.log.error('spoken command:', x); if (e.open) return;                    // nobody called him: no apology either
        ctx.bus.emit('assistant:reply', { guildId: guild.id, userId: member.id, channelId: channel.id, source: 'voice', text: ctx.t('broke', {}, 'en'), lang: 'en', ok: false, via: 'none', actions: [], t: { ...e.t, llm: Date.now() - t0 } });
      }
    });
  },
  status(ctx) { const st = S.get(ctx); const r = st?.llm.ready() ?? []; return r.length ? `LLM: ${r.join(' > ')}` : `الأوامر المحلية بس (${(ctx.config.order ?? []).map((n) => `${n}: ${st?.llm.why(n)}`).join('; ')})`; },
  async forget(userId, ctx) { const st = S.get(ctx); st.memory.forget(userId); st.q.forget.run(userId); for (const [k, v] of st.pending) if (k.endsWith(`:${userId}`) || v.people.includes(userId)) st.pending.delete(k); },
};
