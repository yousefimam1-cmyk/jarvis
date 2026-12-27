// Picks the few actions that fit a request, so the LLM never sees the whole list. Local, no network.
import { fold } from './text.js';
import { conceptsOf, conceptsByAction } from './lexicon.js';

// Extra words people use for each action group or action (Arabic, Franco, English).
const WORDS = {
  rooms: 'روم اوضه غرفه فويس انقل ودي نقل move room voice', 'rooms.group': 'مجموعه group', 'rooms.all': 'الكل كلهم everyone all', 'rooms.bring': 'هات جيب bring هنا عندي here', 'rooms.split': 'فرق فريق قسم teams split random', 'rooms.draft': 'كابتن captain draft اختار', 'rooms.back': 'رجع back return مكانه', 'rooms.matchnight': 'ماتش match night ليله', 'rooms.endmatch': 'خلص ماتش end match mvp', 'rooms.teams': 'فرق فريق فريقه يروح كل واحد teams', 'rooms.swap': 'بدل swap',
  vc: 'روم اوضه رومي بتاعي room my', 'vc.lock': 'اقفل افتح lock unlock open close', 'vc.rename': 'اسم سمي rename name', 'vc.limit': 'عدد limit max', 'vc.invite': 'اسمح invite allow', 'vc.owner': 'ملكيه owner',
  music: 'مزيكا اغنيه اغاني موسيقي song music track', 'music.play': 'شغل سمعني play', 'music.volume': 'صوت volume وطي علي', 'music.playlist_play': 'بلايليست playlist', 'music.playlist_save': 'احفظ save playlist بلايليست', 'music.filter': 'bass nightcore بيز فلتر effect', 'music.stations': 'راديو radio', 'music.queue': 'قايمه queue', 'music.request': 'ضيف اطلب request', 'music.seek': 'دقيقه ثانيه seek jump',
  soundboard: 'صوت ساوند sound sfx ميم', watch: 'يوتيوب youtube نتفرج فيديو video watch', recorder: 'تسجيل سجل record',
  'util.remind': 'فكرني فكر تذكير remind reminder', 'util.timer': 'تايمر timer', 'util.reminders': 'تذكيراتي reminders', 'util.unremind': 'امسح تذكير cancel reminder', 'util.translate': 'ترجم ترجمه translate يعني', 'util.language': 'لغه language كلمني', 'util.mcstatus': 'ماينكرافت minecraft server سيرفر', 'util.server': 'سيرفر server info', 'util.user': 'معلومات info عضو',
  'community.poll': 'تصويت استفتاء poll vote', 'community.birthday': 'عيد ميلاد birthday', 'community.lfg': 'مين يلعب lfg players لاعبين', 'community.remember': 'ذكري احفظ جمله quote remember', 'community.quote': 'ذكري quote', 'community.suggest': 'اقتراح suggest', 'community.badges': 'وسام badge',
  event: 'ميعاد مواعيد event schedule', 'event.create': 'ميعاد اعمل create بكره الساعه', 'event.rsvp': 'جاي coming', giveaway: 'جيف اواي giveaway جايزه prize',
  game: 'لعبه game', 'game.lol': 'ليج lol league رانك rank', 'game.tft': 'tft رانك rank', 'game.lastmatch': 'اخر ماتش last match', 'game.pick': 'نلعب ايه play what', 'game.trivia': 'سؤال trivia', 'game.balance': 'فلوس عملات coins', 'game.give': 'ادي give coins', level: 'ليفل level xp', 'level.top': 'ترتيب top leaderboard',
  mod: 'اداره', 'mod.timeout': 'تايم اوت timeout اسكت', 'mod.warn': 'انذار warn', 'mod.kick': 'طرد اطرد kick', 'mod.ban': 'باند ban', 'mod.unban': 'فك باند unban', 'mod.purge': 'امسح رسايل purge delete messages', 'mod.lockdown': 'اقفل قناه lock channel', 'mod.slowmode': 'سلو slow',
  'alerts.clip': 'لقطه كليب clip mark علم', 'alerts.status': 'لايف live', ticket: 'تيكت ticket شكوي', 'assistant.mute': 'اسكت ميوت mute', 'assistant.unmute': 'شيل ميوت unmute', 'admin.alias': 'دلع nickname اسمه', 'admin.schedule': 'رساله ميعاد schedule message',
};
const STOP = new Set('انا انت هو هي ده دي في من على علي الي ل و يا مش كل بعد عن ايه ازاي لو ممكن عايز the a an to of in on is it me my i you and for with what how can do please jarvis جارفيس'.split(' '));
const stem = (w) => (/[\u0600-\u06FF]/.test(w) ? w.replace(/^(?:وال|بال|لل|ال)(?=\S{3})/, '').replace(/^[وبلفته](?=\S{4})/, '').replace(/(?:لنا|لي|ني|نا|هم|ها|ات|ين|ه|ي)$/, (m) => (w.length - m.length >= 3 ? '' : m)) : w.replace(/(?:ing|es|s)$/, (m) => (w.length - m.length >= 3 ? '' : m)));
const words = (s) => fold(s).replace(/[^\p{L}\p{N}']+/gu, ' ').split(' ').filter((w) => w.length > 1 && !STOP.has(w)).map(stem);

/** The `max` best actions for this text (only from the list the member may use). */
export function pickActions(text, actions, { max = 10, min = 8 } = {}) {
  const q = new Set(words(text));
  const docs = actions.map((a) => ({ a, w: new Set(words(`${a.name.replace(/[._]/g, ' ')} ${a.description} ${WORDS[a.name.split('.')[0]] ?? ''} ${WORDS[a.name] ?? ''}`)), own: new Set(words(WORDS[a.name] ?? a.name.split('.')[1])) }));
  const df = new Map();
  for (const d of docs) for (const w of d.w) df.set(w, (df.get(w) ?? 0) + 1);
  // the same words through the lexicon: Franco, English in Arabic letters and other spellings meet here
  const ids = new Map(); for (const w of new Set(fold(text).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/))) { const c = STOP.has(w) ? null : conceptsOf(w) ?? conceptsOf(w.replace(/^(?:ال|لل|بال|el|il)/, '')); if (c) for (const id of c) ids.set(id, Math.max(ids.get(id) ?? 0, 1 / Math.sqrt(c.size))); }
  const cf = new Map(); for (const d of docs) for (const id of ids.keys()) if (conceptsByAction.get(d.a.name)?.has(id)) cf.set(id, (cf.get(id) ?? 0) + 1);
  const scored = docs.map((d) => { let s = 0; const cs = conceptsByAction.get(d.a.name); if (cs) for (const [id, v] of ids) if (cs.has(id)) s += v * Math.log(docs.length / cf.get(id)); for (const w of q) if (d.w.has(w)) s += Math.log(1 + docs.length / df.get(w)) * (d.own.has(w) ? 2 : 1); return { a: d.a, s }; }).sort((x, y) => y.s - x.s);
  const good = scored.filter((x) => x.s > 0).slice(0, max);
  if (good.length) {                                             // fill with harmless everyday ones, never with moderation
    for (const x of scored) { if (good.length >= min) break; if (!x.s && COMMON.has(x.a.name)) good.push(x); }
  }
  return good.map((x) => x.a);
}
const COMMON = new Set(['music.play', 'rooms.move', 'util.remind', 'util.timer', 'community.poll', 'game.pick', 'event.list', 'alerts.clip', 'rooms.split', 'music.volume']);

export const toolName = (n) => n.replace('.', '__');
export const actionName = (n) => String(n ?? '').replace('__', '.');
export const toTools = (actions) => actions.map((a) => ({ type: 'function', function: { name: toolName(a.name), description: String(a.description).slice(0, 200), parameters: strip(a.args) } }));
/** Only what every provider understands. */
function strip(s) {
  if (!s || typeof s !== 'object') return { type: 'object', properties: {} };
  const o = {};
  for (const k of ['type', 'description', 'enum', 'required', 'minimum', 'maximum']) if (s[k] !== undefined) o[k] = s[k];
  if (s.format === 'user') o.description = `${s.description ?? ''} (the person's name as the user said it)`.trim();
  if (s.format === 'channel') o.description = `${s.description ?? ''} (the room name or number as said)`.trim();
  if (s.items) o.items = strip(s.items);
  if (s.properties) o.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, strip(v)]));
  if (o.type === 'object' && !o.properties) o.properties = {};
  return o;
}
