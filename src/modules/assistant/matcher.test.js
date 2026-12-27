import test from 'node:test';
import assert from 'node:assert/strict';
import { match } from './matcher.js';
import { bestName, similar, stripWake, duration } from './text.js';

const members = [
  { id: 'mesho', names: ['Mesho', 'MeshoHaraFesho', 'ميشو'] }, { id: 'mezor', names: ['Mezor', 'ميزور'] }, { id: 'fadi', names: ['Fadi', 'فادي', 'Bob', 'بوب'] },
  { id: 'wakeel', names: ['Wakeel', 'وكيل'] }, { id: 'slade', names: ['Slade', 'سليد'] }, { id: 'ahmed', names: ['Ahmed', 'أحمد'] }, { id: 'hamed', names: ['Hamed', 'حامد'] },
];
const channels = [{ id: 'r1', names: ['Room 1'] }, { id: 'r2', names: ['Room 2'] }, { id: 'r3', names: ['Room 3'] }, { id: 'gen', names: ['General'] }, { id: 'valo', names: ['Valorant', 'فالورانت'] }];
const ctx = { members, channels, speaker: 'slade' };
const run = (s) => { const r = match(s, ctx); return !r ? null : r.ask ? 'ask' : r.hint ? `~${r.hint}` : r.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join(' + '); };
const A = (n, a = {}) => `${n} ${JSON.stringify(a)}`;
const mv = (u, c) => A('rooms.move', { user: u, channel: c });

const CASES = [
  ['يا جارفيس انقل ميشو أوضة اتنين', mv('mesho', 'r2')], ['جارفيس، ودي فادي روم 3', mv('fadi', 'r3')], ['انقل وكيل للروم التانية', mv('wakeel', 'r2')],
  ['ممكن تنقل ميشو لأوضة ٢ لو سمحت', mv('mesho', 'r2')], ['Jarvis, move Mesho to room two', mv('mesho', 'r2')], ['hey jarvis move bob to general', mv('fadi', 'gen')],
  ['en2el misho room 2', mv('mesho', 'r2')], ['wadi fady oda 3', mv('fadi', 'r3')], ['انقل ميشوا أوضة اتنين', mv('mesho', 'r2')], ['انقل ميزور روم 1', mv('mezor', 'r1')],
  ['جارفيس move ميشو room two', mv('mesho', 'r2')], ['انقلني روم 2', mv('slade', 'r2')], ['move me to room 2', mv('slade', 'r2')], ['ودي بوب فالورانت', mv('fadi', 'valo')], ['ودي بوب على فالورانت', mv('fadi', 'valo')],
  ['انقل ميشو وفادي روم 2', A('rooms.group', { users: 'mesho,fadi', channel: 'r2' })], ['move Mesho and Wakeel to room 3', A('rooms.group', { users: 'mesho,wakeel', channel: 'r3' })],
  ['انقل الكل أوضة 1', A('rooms.all', { channel: 'r1' })], ['move everyone to general', A('rooms.all', { channel: 'gen' })],
  ['هات فادي عندي', A('rooms.bring', { users: 'fadi' })], ['هات الكل هنا', A('rooms.bring')], ['bring everyone here', A('rooms.bring')], ['هاتلي وكيل', A('rooms.bring', { users: 'wakeel' })],
  ['انقل كريم روم 2', 'ask'], ['انقل ميشو روم 9', 'ask'], ['متنقلش ميشو روم 2', null], ["don't move Mesho to room 2", null], ['بلاش تنقل حد', null],
  ['اسكت وكيل', A('assistant.mute', { user: 'wakeel' })], ['mute Fadi', A('assistant.mute', { user: 'fadi' })], ['اعمل mute لفادي', A('assistant.mute', { user: 'fadi' })], ['شيل الميوت من ميشو', A('assistant.unmute', { user: 'mesho' })], ['unmute mesho', A('assistant.unmute', { user: 'mesho' })],
  ['شغل أم كلثوم', A('music.play', { query: 'Umm Kulthum' })], ['play Lil Uzi Vert', A('music.play', { query: 'Lil Uzi Vert' })], ['sha8al 3amr diab', A('music.play', { query: 'Amr Diab' })], ['شغلي أغنية نور العين', A('music.play', { query: 'نور العين' })],
  ['وقف المزيكا', A('music.pause')], ['pause the music', A('music.pause')], ['كمل الأغنية', A('music.resume')], ['resume', A('music.resume')], ['اقفل المزيكا', A('music.stop')],
  ['الأغنية اللي بعدها', A('music.skip')], ['skip this song', A('music.skip')], ['skip الأغنية دي', A('music.skip')], ['next', A('music.skip')], ['هات اللي قبلها', A('music.previous')],
  ['وطي الصوت شوية', A('music.volume', { change: -15 })], ['علي الصوت', A('music.volume', { change: 15 })], ['turn the volume down', A('music.volume', { change: -15 })], ['خلي الصوت 40', A('music.volume', { percent: 40 })], ['set volume to 60', A('music.volume', { percent: 60 })],
  ['ايه الأغنية دي', A('music.now')], ["what's playing", A('music.now')], ['queue', A('music.queue')], ['shuffle', A('music.shuffle')], ['كرر الأغنية دي', A('music.loop', { mode: 'track' })], ['شغل صوت الضحكة', A('soundboard.play', { name: 'الضحكه' })],
  ['قسمنا فريقين', A('rooms.split', { teams: 2 })], ['split us into two teams', A('rooms.split', { teams: 2 })], ['قسمنا 3 فرق', A('rooms.split', { teams: 3 })], ['ودي كل فريق رومه', A('rooms.teams')], ['رجع الكل مكانه', A('rooms.back')], ['بدل روم 1 مع روم 2', A('rooms.swap', { a: 'r1', b: 'r2' })],
  ['ابدأ ليلة الماتش', A('rooms.matchnight')], ['start match night', A('rooms.matchnight')], ['خلص الماتش', A('rooms.endmatch')],
  ['فكرني بعد عشر دقايق أكلم أمي', A('util.remind', { when: '10m', text: 'اكلم امي' })], ['فكرني كمان نص ساعة أطفي الفرن', A('util.remind', { when: '30m', text: 'اطفي الفرن' })], ['remind me in 2 hours to eat', A('util.remind', { when: '2h', text: 'eat' })], ['فكرني بعد ساعة ونص بالماتش', A('util.remind', { when: '1h30m', text: 'بالماتش' })], ['remind me to call Ahmed in 20 minutes', A('util.remind', { when: '20m', text: 'call ahmed' })], ['fakarny ba3d 5 da2ay2 ashrab maya', A('util.remind', { when: '5m', text: 'ashrab maya' })], ['فكرني بعد خمسة وعشرين دقيقة أنزل', A('util.remind', { when: '25m', text: 'انزل' })], ['فكرني الساعة 9 بالستريم', '~util.remind'],
  ['اعمل تايمر خمس دقايق', A('util.timer', { minutes: 5 })], ['set a timer for ten minutes', A('util.timer', { minutes: 10 })], ['تايمر', 'ask'],
  ['علم اللقطة دي', A('alerts.clip')], ['clip that', A('alerts.clip')], ['3allem el la2ta di', A('alerts.clip')],
  ['اعمل تصويت ليج ولا ماينكرافت', A('community.poll', { question: 'League of Legends ولا Minecraft', options: 'League of Legends | Minecraft' })], ['poll: pizza or burger', A('community.poll', { question: 'pizza or burger', options: 'pizza | burger' })],
  ['اقفل الروم بتاعي', A('vc.lock', { locked: true })], ['unlock my room', A('vc.lock', { locked: false })], ['سجل المكالمة', A('recorder.start')], ['وقف التسجيل', A('recorder.stop')],
  ['نلعب إيه النهارده', A('game.pick')], ['مين جاي النهارده', A('event.list')], ['مين لايف', A('alerts.status')],
  ['انقل ميشو روم 2 وشغل عمرو دياب', `${mv('mesho', 'r2')} + ${A('music.play', { query: 'Amr Diab' })}`],
  ['عامل إيه يا جارفيس', null], ['ميشو راح فين', null], ['إيه رأيك في الماتش', null], ['what is the capital of Egypt', null], ['انا هنقل البيت بكرة', null], ['هات من الآخر', null],
];
test(`matcher: ${CASES.length} phrasings`, () => {
  const bad = CASES.map(([s, want]) => [s, want, run(s)]).filter(([, w, g]) => w !== g);
  assert.deepEqual(bad.map(([s, w, g]) => `${s} -> got ${g}, want ${w}`), []);
});
test('names that sound alike are asked, not guessed', () => {
  assert.deepEqual(new Set(bestName('حمد', [members[5], members[6]])?.ambiguous ?? ['none']), new Set(['ahmed', 'hamed']));
  assert.deepEqual(new Set(bestName('Mezo', members).ambiguous), new Set(['mezor', 'mesho']));   // half a name between two people
  assert.equal(bestName('Mezor', members).id, 'mezor');
  assert.equal(bestName('ميشو', members).id, 'mesho');
  assert.equal(bestName('هادي', [members[2]]), null);          // Hady is not Fady
  assert.ok(similar('misho', 'ميشو') > 0.95 && similar('wakil', 'وكيل') > 0.95 && similar('fady', 'فادي') > 0.95);
});
test('wake word in text', () => {
  for (const s of ['يا جارفيس شغل', 'جارفس، شغل', 'Hey Jarvis شغل', 'اوكي جارفيس شغل', 'شغل يا جارفيس']) assert.deepEqual(stripWake(s), { woke: true, text: 'شغل' }, s);
  for (const s of ['كارفيس شغل', 'service please', 'جاري الشغل', 'harvest moon', 'خارفيش']) assert.equal(stripWake(s).woke, false, s);
});
test('durations', () => {
  for (const [s, m] of [['نص ساعة', 30], ['ساعتين', 120], ['ساعة وربع', 75], ['ربع ساعة', 15], ['half an hour', 30], ['90 seconds', 1.5], ['an hour and a half', 90]]) assert.equal(duration(s.replace(/ة/g, 'ه').split(' '))?.minutes, m, s);
});
test('odd input does not break it', () => { for (const s of ['', '   ', '😀', 'ا'.repeat(5000), '<@123> $$', null]) assert.doesNotThrow(() => match(s, ctx)); });
test('speech only: bent numbers and glued words, never in typed text', () => {
  const v = (s, spoken) => { const r = match(s, { ...ctx, spoken }); return r?.calls?.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join() ?? (r?.ask ? 'ask' : null); };
  assert.equal(v('انقل ميشو اوضه اتنينثين', true), mv('mesho', 'r2')); assert.equal(v('انقل ميشو اوضه اتنينثين', false), 'ask');
  assert.equal(v('وق في المزيكا', true), A('music.pause')); assert.equal(v('وق في المزيكا', false), null);
  assert.equal(v('انقل مشي روم 2', true), 'ask');          // a badly heard name is asked, not guessed
  for (const s of ['انا وقفت المذاكره', 'علمت البت دي', 'الاغنيه دي وحشه قوي', 'متوقفش المزيكا']) assert.equal(v(s, true), null, s);
});
