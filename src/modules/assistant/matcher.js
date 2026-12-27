// Fast local matcher: common commands in Egyptian Arabic, Franco and English -> action + arguments, without any LLM.
// It answers only when it is sure. Unsure = null (the LLM may try) or {ask} (Jarvis asks back).
import { stripWake, firstNumber, num, nearNumber, distance, sound, duration, whenText, bestName } from './text.js';
import { find, widen, game, nameLike, isLight, startsOrder } from './lexicon.js';
import { keyOf } from './lexicon-data.js';
import { cleanQuery, isRequest } from './songs.js';

const NEG = /(?:^|\s)(?:مت\S{2,}ش|ما\s?ت\S+ش|بلاش|اوعي|مش عايز\S*|don'?t|do not|never|matn\S*sh|balash|mesh 3ayez)(?:\s|$)/;
const MOVE = /^(?:ا?نقل(?:ي|لي)?|ودي(?:لي)?|ابعت|حط|move|send|put|transfer|n2ol|en2el|in2il|wadi|waddi|7ot)\s+/;
const BRING = /^(?:هات(?:لي)?|جيب(?:لي)?|bring|get|hat|hatly|geeb|gib)\s+/;
const ALL = /^(?:ال)?(?:كل(?:نا|هم)?|ناس كلها|شباب كلهم|everyone|everybody|all|kol|el kol|elkol)(?:\s+(?:الناس|اللي هنا|of us|people))?$/;
const ROOMW = /(?:ال)?(?:اوضه|اوضت|اوده|روم|غرفه|قناه|شانل|room|channel|oda|ouda|rom)/;
const MUSIC = /(?:ال)?(?:مزيكا|مزيكه|موسيقي|اغنيه|اغاني|تراك|music|song|songs|track|playlist|mazika|aghneya|oghneya|2oghneya)/;
const HERE = /\s+(?:هنا|عندي|عندنا|لعندي|معايا|معانا|here|to me|3andi|hena)$/;
const rx = (s) => new RegExp(`^(?:${s})$`);
const un = (s) => s.replace(/^(?:ال)(?=\S)/, '');
const names = (s) => s.replace(/\s*(?:،|,|\s+و\s+|\s+and\s+|\s+w\s+)\s*/g, '|').replace(/\s+و(?=\S{3,})/g, '|').split('|').map((x) => x.trim()).filter(Boolean);

function person(s, ctx) {
  if (!ctx.memo) return findPerson(s, ctx);
  if (!ctx.memo.has(s)) ctx.memo.set(s, findPerson(s, ctx)); return ctx.memo.get(s);
}
function findPerson(s, ctx) {
  let t = s.trim().replace(/^(?:ال)?(?:لاعب|واد|عم|يا)\s+/, '');
  if (/^[a-z]{3,}s$/.test(t) && !ctx.real?.has(t) && (ctx.aliases?.has(t.slice(0, -1)) || ctx.real?.has(t.slice(0, -1)))) t = t.slice(0, -1);         // "mesho's"
  const known = (x) => { const id = ctx.aliases?.get(keyOf(x)); return id ? { id, score: 1 } : null; };
  let r = known(t) ?? (/^ل\S{2}/.test(t) ? known(t.slice(1)) : null) ?? bestName(t, ctx.members);
  if (!(r?.score >= 0.9) && /^ل\S{3,}/.test(t)) { const x = bestName(t.slice(1), ctx.members); if (x && (!r?.id || x.score > r.score)) r = x; } // "لفادي"
  return r?.id && r.score < 0.8 ? { ambiguous: [r.id] } : r;        // only roughly alike: ask
}
function room(s, ctx) {
  const raw = s.trim().replace(/^(?:ل|الي|على|علي|في|to|into|the|fe|fel|le|lel|3ala|over to|تو)\s+/, '').replace(/^(?:the|el|il|al)\s+/, '').replace(/(room|oda|rom)\s+(?:el|il|al)\s+/, '$1 ');
  const t = raw.replace(new RegExp(`^(?:لل|ل)?${ROOMW.source}\\s*`), '').replace(new RegExp(`\\s*${ROOMW.source}$`), '').trim() || raw;
  const n = t.split(' ').length <= 2 ? firstNumber(t) ?? (ctx.spoken && t !== raw ? nearNumber(t.split(' ')[0]) : null) : null;
  if (n != null) {
    const has = ctx.channels.filter((c) => c.names.some((x) => new RegExp(`(?:^|\\D)${n}(?:\\D|$)`).test(x)));
    if (has.length === 1) return has[0];
    if (!has.length && ctx.channels[n - 1]) return ctx.channels[n - 1];
    return null;
  }
  return bestName(t, ctx.channels) ?? bestName(un(t), ctx.channels);
}
const ask = (ar, en) => ({ ask: true, say_ar: ar, say_en: en });
const hit = (name, args = {}) => ({ name, args });
const askWho = (r, s) => (ALL.test(s) ? ask('مقدرش أعمل ده للكل مرة واحدة. قول اسم واحد.', 'I cannot do that to everyone at once. Name one person.') : r?.ambiguous ? { ...ask(`فيه أكتر من واحد قريب من "${s}". تقصد مين؟`, `More than one person sounds like "${s}". Whom do you mean?`), people: r.ambiguous } : ask(`مش عارف مين "${s}".`, `I do not know who "${s}" is.`));

function move(s, ctx) {
  let m = MOVE.exec(s); let body;
  if (m) body = s.slice(m[0].length);
  if (body != null) {
    if (/^(?:كل فريق|كل تيم|the teams|teams|كل واحد فريقه)/.test(body)) return hit('rooms.teams');
    // "<who> <to/room> <where>"; the room starts at a room word, at "ل/to", or is the last word(s)
    let who; let where;
    const a = new RegExp(`^(.+?)\\s+(?:(?:ل|الي|علي|في|to|into|fe|le)\\s+)?((?:the\\s+)?(?:لل|ل|ال)?${ROOMW.source}(?:\\s.+)?)$`).exec(body) ?? /^(.+?)\s+(?:to|into|الي|علي|في|fe|le)\s+(.+)$/.exec(body) ?? /^(.+?)\s+ل(\S{2,}.*)$/.exec(body);
    if (a) { who = a[1]; where = a[2]; } else if (HERE.test(` ${body}`)) return bring(body, ctx); else return null;
    const to = room(where, ctx);
    if (!to?.id && !new RegExp(ROOMW.source).test(where) && !person(who, ctx)) return null;     // "حط الاكل في التلاجه"
    if (!to?.id) return ask(`أنهي روم؟ مش لاقي "${where}".`, `Which room? I cannot find "${where}".`);
    if (ALL.test(who)) return hit('rooms.all', { channel: to.id });
    if (/^(?:me|انا|نفسي)$/.test(who) && ctx.speaker) return hit('rooms.move', { user: ctx.speaker, channel: to.id });
    return people(who, ctx, (ids) => (ids.length === 1 ? hit('rooms.move', { user: ids[0], channel: to.id }) : hit('rooms.group', { users: ids.join(','), channel: to.id })));
  }
  m = BRING.exec(s);
  return m ? bring(s.slice(m[0].length), ctx) : null;
}
function people(s, ctx, then) {
  const whole = person(s, ctx);
  if (whole?.id) return then([whole.id]);
  const ids = [];
  for (const n of names(s)) { const r = person(n, ctx); if (!r?.id) return askWho(r, n); ids.push(r.id); }
  return ids.length ? then([...new Set(ids)]) : null;
}
function bring(body, ctx) {
  const here = HERE.test(` ${body}`);
  const who = ` ${body}`.replace(HERE, '').trim();
  if (ALL.test(who)) return hit('rooms.bring');
  if (!here && who.split(' ').length > 3) return null;
  const r = people(who, ctx, (ids) => hit('rooms.bring', { users: ids.join(',') }));
  return r?.ask && (!here || (!r.people && !names(who).some(nameLike))) ? null : r;                       // "هات أغنية": not a person
}

function mute(s, ctx) {
  const off = /^(?:شيل|فك|الغي|remove|sheel)\s+(?:ال)?(?:ميوت|كتم|mute)\s*(?:من(?: علي)?|عن|علي|from|men)?\s*(.+)$/.exec(s) ?? /^(?:unmute|انميوت)\s+(.+)$/.exec(s);
  const on = off ? null : /^(?:اسكت|اكتم|سكت|ميوت|mute|silence|sakket|oktom|(?:اعمل|حط|e3mel)\s+(?:ال)?(?:ميوت|mute)(?:\s+(?:علي|on))?)\s+(.+)$/.exec(s);
  const m = off ?? on;
  if (!m) return null;
  if (MUSIC.test(m[1]) && !person(m[1], ctx)) return on ? hit('music.pause') : hit('music.resume');
  const r = person(m[1], ctx);
  return r?.id ? hit(off ? 'assistant.unmute' : 'assistant.mute', { user: r.id }) : askWho(r, m[1]);
}

function music(s, ctx) {
  const M = MUSIC.source;
  if (rx('(?:please\\s+)?(?:leave|disconnect|get\\s+out|go\\s+away|||)(?:\\s+(?:the|my|voice|channel|call|room|now||||))*').test(s)) return hit('music.leave');
  if (rx(`(?:وقف|اوقف|pause|wa2af|wa22af|stop)(?:\\s+(?:the\\s+)?${M})?(?:\\s+(?:شويه|دي))?`).test(s)) return hit('music.pause');
  if (rx(`(?:اقفل|اطفي|قفل|turn off|kill|e2fel)\\s+(?:the\\s+)?${M}`).test(s)) return hit('music.stop');
  if (rx(`(?:كمل|رجع|شغل|resume|continue|unpause|kamel)(?:\\s+(?:the\\s+)?${M})?`).test(s)) return hit('music.resume');
  if (rx(`(?:skip|next|سكيب|عدي|اقلب|غير|الي بعدها|اللي بعدها|اللي بعده)(?:\\s+(?:this|the|دي|ده))*(?:\\s+${M})?(?:\\s+دي)?|${M}\\s+(?:اللي بعدها|الجايه|elly ba3daha)|next one|(?:هات|شغل|hat)\\s+(?:${M}\\s+)?(?:اللي بعدها|الجايه|elly ba3daha)`).test(s)) return hit('music.skip');
  if (rx(`(?:previous|last)(?:\\s+${M})?|go back a song|(?:رجع|هات|شغل)\\s+(?:${M}\\s+)?(?:اللي قبلها|اللي فاتت)|${M}\\s+(?:اللي قبلها|اللي فاتت)`).test(s)) return hit('music.previous');
  if (/^(?:ايه|اسم|what'?s?|which|eh)\b.*(?:playing|song is this)$|^(?:ايه|اسم)\s+(?:ال)?(?:اغنيه|تراك)(?:\s+(?:دي|ده|ايه))*$|^(?:ايه اللي شغال)$/.test(s)) return hit('music.now');
  if (rx(`(?:وريني\\s+|show\\s+(?:me\\s+)?(?:the\\s+)?)?(?:queue|القايمه|الطابور|كيو)`).test(s)) return hit('music.queue');
  if (rx(`(?:shuffle|لخبط|اخلط)(?:\\s+(?:the\\s+)?(?:queue|القايمه|${M}))?`).test(s)) return hit('music.shuffle');
  if (rx(`(?:كرر|عيد|loop|repeat)(?:\\s+(?:the|this))?\\s+(?:${M})(?:\\s+دي)?`).test(s)) return hit('music.loop', { mode: 'track' });
  const snd = /^(?:شغل|play)\s+(?:the\s+)?(?:صوت|ساوند|افكت|sound|sfx)\s+(.+)$/.exec(s);
  if (snd) return hit('soundboard.play', { name: snd[1] });
  const p = new RegExp(`^(?:شغل(?:لي|لنا|نا|ي)?|سمعني|سمعنا|play|put on|sha8al|sha3'al|shaghal|sha8alny|shaghally)\\s+(?:me\\s+)?(?:(?:the\\s+)?(?:اغنيه|تراك|song|track|aghneya|oghneya)\\s+)?(?:بتاعه\\s+)?(.+)$`).exec(s);
  if (p && p[1].length > 1 && isRequest(p[1], game)) return hit('music.play', { query: cleanQuery(p[1], { spoken: ctx.spoken }) });
  return null;
}

function misc(s, ctx) {
  let m;
  if (/^(?:قسم(?:نا|هم|وا)?|split|make|divide|2asemna|assemna|اعمل)(?:\s|$)/.test(s) && /فريق|فرق|تيم|team|farek|fere2/.test(s)) {
    const n = /فريقين|تيمين|two teams|fare2en|fari2en/.test(s) ? 2 : firstNumber(s) ?? 2;
    return n >= 2 && n <= 8 ? hit('rooms.split', { teams: n }) : ask('من 2 لـ8 فرق.', 'Between 2 and 8 teams.');
  }
  if (/^(?:ابدا|شغل|يلا|start|اعمل|begin|ebda2)?\s*(?:ليله الماتش|ليله ماتش|match night|matchnight|leilet el match)$/.test(s)) return hit('rooms.matchnight');
  if (/^(?:خلص|انهي|اقفل|end|finish)\s+(?:ال|the )?(?:ماتش|ليله الماتش|match(?: night)?)$/.test(s) || /^(?:الماتش خلص|gg)$/.test(s)) return hit('rooms.endmatch');
  if (/^(?:رجع|return|send|put|raga3)\s+(?:الكل|كل واحد|الناس|كله|everyone|everybody|el kol)(?:\s+(?:مكانه|مكانهم|لمكانه|back|makano|تاني))?$/.test(s) || /^رجعنا$/.test(s)) return hit('rooms.back');
  m = /^(?:بدل|swap)\s+(.+?)\s+(?:مع|and|with|و)\s*(.+)$/.exec(s);
  if (m) { const a = room(m[1], ctx); const b = room(m[2], ctx); if (a?.id && b?.id && a.id !== b.id) return hit('rooms.swap', { a: a.id, b: b.id }); }
  m = /^(?:علم|ماركر|سيف|احفظ|mark|clip|save|3allem|كليب)(?:\s+(?:علي|على|that|this|it|the))?(?:\s+(?:اللقطه|الكليب|كليب|الحته|clip|moment|el la2ta))?(?:\s+(?:دي|ده|di|now))?(?:\s*[:]\s*|\s+(?:اسمها|بعنوان|called|note)\s+)?(.*)$/.exec(s);
  if (m && /لقطه|كليب|الحته|clip|moment|that|mark|la2ta|ماركر/.test(s) && (!m[1] || / (?:اسمها|بعنوان|called|note) |:/.test(s))) return hit('alerts.clip', m[1] ? { note: m[1] } : {});
  if (/^(?:ابدا|شغل|start|begin)\s+(?:ال|the )?(?:تسجيل|recording|record)$|^سجل(?:\s+(?:المكالمه|الكول))?$|^record(?: (?:this|us|the call))?$/.test(s)) return hit('recorder.start');
  if (/^(?:وقف|اقفل|stop|end)\s+(?:ال|the )?(?:تسجيل|recording)$/.test(s)) return hit('recorder.stop');
  const ROOM = '(?:ال)?(?:روم|اوضه|room)(?:\\s+(?:بتاعي|بتاعتي))?|رومي|اوضتي|my room|(?:the|this) room';
  if (rx(`(?:اقفل|lock|e2fel)\\s+(?:${ROOM})`).test(s)) return hit('vc.lock', { locked: true });
  if (rx(`(?:افتح|unlock|open|efta7)\\s+(?:${ROOM})`).test(s)) return hit('vc.lock', { locked: false });
  m = new RegExp(`^(?:سمي|غير اسم|rename)\\s+(?:${ROOM})\\s+(?:ل|to\\s+|الي\\s+)?\\s*(.+)$`).exec(s);
  if (m) return hit('vc.rename', { name: m[1] });
  m = /^(?:اعمل|ابدا|start|make|create|e3mel)?\s*(?:a\s+)?(?:تصويت|استفتاء|poll|vote|taswit)\s*(?:علي|عن|:|about)?\s*(.+)$/.exec(s);
  if (m) {
    const [q, rest] = m[1].includes(':') ? m[1].split(/\s*:\s*/, 2) : [m[1], m[1]];
    const opts = rest.split(/\s+(?:ولا|او|or|wala)\s+/).map((x) => x.replace(/^(?:نلعب|هل)\s+/, '').trim()).filter(Boolean);
    return opts.length >= 2 ? hit('community.poll', { question: m[1].includes(':') ? q : m[1], options: opts.slice(0, 10).join(' | ') }) : ask('تصويت بين إيه وإيه؟ قول: تصويت ليج ولا ماينكرافت.', 'A poll between what? Say: poll League or Minecraft.');
  }
  return null;
}

function time(s) {
  const w = s.split(' ');
  if (/^(?:تايمر|timer)|^(?:اعمل|حط|شغل|ابدا|set|start|e3mel)\s+(?:a\s+)?(?:تايمر|timer)|^(?:set|start)\s+(?:a|an)\s+.*timer/.test(s)) {
    const d = duration(w); const n = d ? d.minutes : firstNumber(s);
    return n ? hit('util.timer', { minutes: Math.min(1440, Math.max(1, Math.round(n))) }) : ask('تايمر كام دقيقة؟', 'A timer for how many minutes?');
  }
  if (/^(?:ايه تذكيراتي|تذكيراتي|my reminders|show my reminders)$/.test(s)) return hit('util.reminders');
  if (!/^(?:فكرني|فكرنا|remind me|fakarny|fakkarni|fakarni)(?:\s|$)/.test(s)) return null;
  const from = /^remind me/.test(s) ? 2 : 1;
  const rest = w.slice(from); const d = duration(rest);
  if (!d) return null;                                             // "الساعة 9": the LLM knows the date and time
  const before = rest.slice(0, d.start).filter((x, i, a) => !(i === a.length - 1 && /^(?:بعد|كمان|in|after|ba3d|kaman)$/.test(x)));
  const text = [...before, ...rest.slice(d.end)].join(' ').replace(/^(?:ان|اني|عشان|to|that|about|an|eny)\s+/, '').trim();
  return text ? hit('util.remind', { when: whenText(d.minutes), text }) : ask('أفكرك بإيه؟', 'Remind you of what?');
}

// Whole short commands, compared by sound without spaces: only for speech, where words arrive glued or bent. Harmless ones only.
const PHRASES = [['وقف المزيكا', 'music.pause'], ['كمل المزيكا', 'music.resume'], ['كمل الاغنيه', 'music.resume'], ['الاغنيه اللي بعدها', 'music.skip'], ['شغل اللي بعدها', 'music.skip'], ['pause the music', 'music.pause'], ['skip this song', 'music.skip'], ['وطي الصوت', 'music.volume', { change: -15 }], ['علي الصوت', 'music.volume', { change: 15 }], ['علم اللقطه', 'alerts.clip'], ['علم اللقطه دي', 'alerts.clip'], ['clip that', 'alerts.clip'], ['قسمنا فريقين', 'rooms.split', { teams: 2 }], ['نلعب ايه النهارده', 'game.pick']].map(([p, n, a]) => [sound(p.replace(/ /g, '')), n, a]);
function nearPhrase(s) {
  if (s.length > 40 || NEG.test(` ${s} `)) return null;
  const x = sound(s.replace(/ /g, '')); let best = null; let top = 0.8;
  for (const [p, n, a] of PHRASES) { const v = 1 - distance(x, p) / Math.max(x.length, p.length); if (v >= top) { top = v; best = hit(n, a ?? {}); } }
  return best;
}
const VERB = /^(?:ا?نقل|هات|جيب|شغل|وقف|اسكت|اكتم|وطي|علي|فكرني|قسم|رجع|اقفل|افتح|ابدا|علم|move|bring|play|pause|stop|skip|mute|unmute|remind|split|clip|lock|turn|set)/;
function one(s, ctx) {
  if (!s || s.length > 300) return null;
  s = s.replace(/^(?:(?:ممكن|لو سمحت|من فضلك|معلش|عايزك|يلا|طب|طيب|بقي|please|can you|could you|momken|law sama7t|yalla)\s+)+/, '').replace(/\s+(?:لو سمحت|من فضلك|بقي|يا باشا|يا معلم|بسرعه|please|right now|now|law sama7t|ba2a)$/, '').replace(/^ت(?=(?:نقل|شغل|وقف|فكرني|قسم|رجع|جيب|علم|وطي|علي|سكت|قفل|فتح|بدا)\S*(?:\s|$))/, '');
  const l = lexicon(s, ctx);
  if (l) return l;                                                 // a whole-sentence pattern has no room for "don't", except inside a reminder or a quote
  if (NEG.test(` ${s} `)) return null;
  const r = time(s) ?? misc(s, ctx) ?? mute(s, ctx) ?? move(s, ctx) ?? music(s, ctx);
  return r;
}
const LABEL = { ar: { kick: 'طرد', ban: 'باند', purge: 'مسح رسايل', timeout: 'تايم أوت' } };
/** The word lists (lexicon/). -> hit, question, {hint} or null */
function lexicon(s, ctx) {
  const r = find(s, { ...ctx, person: (x) => person(x, ctx), room: (x) => room(x, ctx) });
  if (!r) return null;
  if (r.who) return askWho(r.who.r, r.who.s);
  if (r.where) return ask(`أنهي روم؟ مش لاقي "${r.where}".`, `Which room? I cannot find "${r.where}".`);
  if (r.unsure) { const w = LABEL.ar[r.unsure.split('.')[1]]; return { ...ask(`مش متأكد إني سمعت صح${w ? ` (${w}؟)` : ''}. قولها تاني بوضوح لو سمحت.`, 'I am not sure I heard that right. Please say it again clearly.'), unsure: r.unsure }; }
  return r.hint ? { hint: r.hint } : { name: r.name, args: r.args, free: r.free, weak: Boolean((r.loose && r.odd >= r.lits) || (!r.sure && !isLight(r.name))) };
}
/**
 * match(raw, {members:[{id,names}], channels:[{id,names}], speaker}) ->
 * {calls:[{name,args}], text} | {ask, say_ar, say_en} | null
 */
export function match(raw, ctx) {
  const urls = []; ctx = { ...widen(ctx), memo: new Map(), url: (x) => urls[/^zurl(\d+)z$/.exec(x)?.[1]] };
  // links, server addresses: kept exactly as written
  const kept = String(raw ?? '').slice(0, 2000).replace(/https?:\/\/\S+|(?<![\w@#])[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}(?::\d+)?(?:\/\S*)?(?!\w)|\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/gi, (u) => ` zurl${urls.push(u) - 1}z `);
  const { text } = stripWake(kept, { heard: ctx.spoken });
  const back = (s) => s.replace(/zurl(\d+)z/g, (_, i) => urls[i]);
  const r = matchText(text, ctx) ?? clause(kept, ctx);
  if (!r) return null;
  if (r.calls) for (const c of r.calls) for (const [k, v] of Object.entries(c.args)) if (typeof v === 'string') c.args[k] = back(v);
  return { ...r, text: back(r.text) };
}
/** "this song is trash, next": one part of the sentence is a clear, harmless command. */
function clause(raw, ctx) {
  const p = raw.split(/[,،.;!?؟\n]+/).map((x) => stripWake(x, { heard: ctx.spoken }).text).filter(Boolean);
  if (p.length < 2 || p.length > 3 || p.some((x) => x.split(' ').length > 8 || NEG.test(` ${x} `))) return null;
  const hits = p.map((x) => find(x, { ...ctx, person: (y) => person(y, ctx), room: (y) => room(y, ctx) })).filter((x) => x?.name && x.sure && !x.free && isLight(x.name));
  return hits.length === 1 ? { calls: [plain(hits[0])], text: p.join(' ') } : null;
}
function matchText(text, ctx) {
  let tries = 0;
  for (const j of text.matchAll(/\s+(?:و\s*(?=\S{3})|and\s+(?:then\s+)?|وبعدين\s+|بعدين\s+|then\s+|w\s+|we\s+)/g)) {      // "انقل ميشو روم 2 وشغل عمرو دياب": two commands
    const b = text.slice(j.index + j[0].length); if ((!VERB.test(b) && !startsOrder(b)) || tries++ > 3) continue;
    const a = text.slice(0, j.index).trim();
    const x = one(a, ctx); const y = one(b, ctx);
    if (x?.name && y?.name) return { calls: [plain(x), plain(y)], text, ...((x.weak || y.weak) && { weak: true }) };
  }
  const r = one(text, ctx) ?? (ctx.spoken ? nearPhrase(text) : null);
  if (!r) return null;
  return r.ask || r.hint ? { ...r, text } : { calls: [plain(r)], text, ...(r.weak && { weak: true }) };
}
const plain = ({ name, args }) => ({ name, args });
export { num };
