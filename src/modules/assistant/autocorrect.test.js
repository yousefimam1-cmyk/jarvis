// Built-in autocorrect: realistic mishearings are repaired, ordinary sentences stay as they are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { baseIndex, liveIndex, correct, whisperHint, vocabulary } from './autocorrect.js';

const T = (artist, ...titles) => titles.map((title, i) => ({ artist, title, aliases: '', plays: 10 - i }));
const tracks = [...T('Playboi Carti', 'FE!N', 'Magnolia', 'Sky', 'Location', 'Shoota (feat. Lil Uzi Vert)'), ...T('Travis Scott', 'SICKO MODE', 'goosebumps', 'HIGHEST IN THE ROOM', 'MY EYES'), ...T('Amr Diab', 'Tamally Maak', 'Nour El Ain', 'Wayah'), ...T('Wegz', 'Dorak Gai', 'El Bakht', 'ATM'), ...T('Marwan Pablo', 'Free', 'Ghaba'),
  ...T('Drake', 'One Dance', "God's Plan", 'Hotline Bling'), ...T('The Weeknd', 'Blinding Lights', 'Starboy'), ...T('Cairokee', 'Kan Lak Maaya', 'Basrah W Atooh'), ...T('Eminem', 'Lose Yourself', 'Mockingbird'), ...T('Juice WRLD', 'Lucid Dreams'), ...T('Umm Kulthum', 'Enta Omri'), ...T('XXXTENTACION', 'Moonlight', 'SAD!'), ...T('عمرو دياب', 'تملي معاك')];
const base = baseIndex({ tracks, playlists: ['Gym Phonk', 'Late Night'] });
const live = liveIndex({ people: [{ name: 'Slade', others: ['سليد'], here: true }, { name: 'Mesho', others: ['ميشو', 'Misho'], here: true }, { name: 'Mezor', others: ['ميزور', 'mizor'], here: true }, { name: 'Wakeel', others: ['وكيل'], here: true }, { name: 'Fadi', others: ['فادي'] }], channels: [{ name: 'Gaming' }, { name: 'Lobby' }, { name: 'Chill Room' }], now: tracks[0], queue: [tracks[5]] });
const fix = (s) => correct(s, [live, base]);

const HEARD = [
  ['play fien', /fein/i], ['play feen by carti', /fein|feen/i], ['play fane', /fein/i], ['play magnolya', /Magnolia/], ['play magnollia', /Magnolia/], ['play boy cardi', /^play Playboi Carti$/i], ['play play boy cardi', /Playboi Carti/], ['play playboy kardi', /Playboi Carti/], ['blay travis scott', /^play travis scott$/i], ['play trafis skot', /Travis Scott/i],
  ['play travis scat', /Travis Scott/i], ['play siko mode', /SICKO MODE/i], ['play sico mod', /SICKO MODE/i], ['play goose bumbs', /goosebumps/i], ['play goosebumbs', /goosebumps/i], ['play amr diyab', /Amr Diab/], ['play amer diab', /Amr Diab/], ['play umru dyab', /Amr Diab/], ['play tamaly mak', /Tamally Maak/], ['play tamali maak', /Tamally Maak/],
  ['play noor el ein', /Nour El Ain/i], ['play wigz', /Wegz/], ['play wegs', /Wegz/], ['play marwan bablo', /Marwan Pablo/i], ['play marawan pablo', /Marwan Pablo/i], ['play blinding lites', /Blinding Lights/], ['play blindin lights', /Blinding Lights/], ['play star boi', /Starboy/], ['play the weekend', /weeke?nd/i], ['play kairokee', /Cairokee/],
  ['play kayroki', /Cairokee/], ['play eminim', /Eminem/], ['play lucid dreems', /Lucid Dreams/i], ['play juice world', /juice w/i], ['play mocking berd', /Mockingbird/], ['play om kalsoum', /Umm Kulthum/i], ['play hotlin bling', /Hotline Bling/i], ['skib', /^skip$/], ['bause', /^pause$/], ['shaghel wegs', /^shaghal Wegz$/],
  ['شغل عمرو ديب', /عمرو دياب|Amr Diab/], ['شغل ترافس سكت', /Travis Scott/i], ['شغل تملى معك', /تملي معاك|Tamally Maak/], ['shaghal 3amr diyab', /Amr Diab/], ['shaghal marwan babloo', /Marwan Pablo/i], ['bring messho here', /^bring Mesho here$/], ['bring me shaw here', /^bring Mesho here$/], ['bring wakil', /Wakeel/i], ['where is mezorr', /Mezor/], ['play jim fonk', /Gym Phonk/i],
  ['play door akguy', /Dorak Gai/i], ['play hot line blink', /Hotline Bling/i], ['play inta omri', /Enta Omri/i], ['shaghal nour el 3en', /Nour El Ain/i], ['شغل بلايبوي كاردي', /Playboi Carti/i], ['play something by drayk', /Drake/], ['move wakel to lobi', /^move Wakeel to Lobby$/],
];
const SAME = [
  'play something relaxing', 'play the next song', 'what time is it', 'how are you today', 'can you hear me', 'stop the music', 'pause', 'skip this one', 'turn it up a little', 'make it louder', 'who is in the room', 'tell me a joke', 'what is the weather like today', 'remind me in ten minutes to eat', 'split us into two teams', 'thank you very much', 'good night everybody', 'I am hungry', 'I love this song', 'what do you think about football',
  'play travis scott', 'play playboi carti', 'play some music', 'play amr diab', 'bring mesho here', 'move mezor to lobby', 'who won the match yesterday', 'are you a real person', 'do you like pizza', 'the music is too loud', 'my friend is coming tonight', 'that was a good game', 'let us play another game', 'why are you so quiet', 'open the door please', 'he said he would be late',
  'عامل ايه النهارده', 'انا جعان اوي', 'وقف المزيكا', 'شغل حاجة هادية', 'مين هنا', 'صباح الخير يا شباب', 'ana 3ayez anam', 'enta fen ya sa7by', 'shaghal haga helwa', 'yalla nel3ab', 'mesh 3aref wallahi', 'what does this word mean', 'I need to buy a new phone', 'the river is beautiful in winter',
  'play radio nogoum', 'play shape of you', 'play happy birthday', 'play bohemian rhapsody', 'I saw a movie about eminem yesterday', 'the location of the party', 'explain quantum computers', 'how old is ronaldo', 'give me a recipe for koshari', 'ايه رأيك في المنتخب', 'مين سجل الجول', 'هات ميشو هنا',
];
test('mishearings are repaired', () => {
  const miss = HEARD.filter(([s, want]) => !want.test(fix(s).text)).map(([s]) => { const r = fix(s); return `${s} -> ${r.text} ${JSON.stringify([r.fixes, r.hints])}`; });
  console.log(`# autocorrect: ${HEARD.length - miss.length} of ${HEARD.length} mishearings repaired`); for (const m of miss) console.log(`# MISS ${m}`);
  assert.ok(HEARD.length >= 40); assert.ok(miss.length <= 4, miss.join('\n'));
});
test('ordinary sentences stay as they are', () => {
  const changed = SAME.filter((s) => fix(s).text !== s).map((s) => `${s} -> ${fix(s).text}`); for (const m of changed) console.log(`# CHANGED ${m}`);
  console.log(`# autocorrect: ${SAME.length - changed.length} of ${SAME.length} ordinary sentences unchanged`); assert.ok(SAME.length >= 40); assert.deepEqual(changed, []);
});
test('never makes a moderation order; a guessed name next to one is marked', () => {
  for (const s of ['kik this song', 'bun the lights', 'moot the video', 'play kik', 'worn me later', 'been here before']) assert.doesNotMatch(fix(s).text, /\b(?:kick|ban|mute|warn|timeout)\b/i, s);
  const r = fix('kick mezorr'); assert.equal(r.text, 'kick Mezor'); assert.equal(r.risky, true); assert.equal(fix('bring mezorr here').risky, false);
});
test('unsure: the sentence stays, the best names are hints', () => {
  const r = fix('put on that zawali magnulla thing'); assert.ok(r.hints.length <= 2 && r.hints.every((h) => h.maybe.length <= 3));
});
test('fast, also with a big library', () => {
  const syl = ['ka', 'lo', 'mi', 'ra', 'ten', 'shu', 'bo', 'del', 'fa', 'gir', 'no', 'vex']; const many = Array.from({ length: 3000 }, (_x, i) => ({ artist: `Artist ${syl[i % 12]}${syl[(i * 7) % 12]}${syl[(i >> 4) % 12]}`, title: `${syl[(i * 5) % 12]}${syl[(i >> 3) % 12]}${syl[(i >> 6) % 12]} ${syl[(i * 11) % 12]}${syl[(i >> 2) % 12]}`, plays: i % 9 }));
  let t = performance.now(); const big = baseIndex({ tracks: [...tracks, ...many] }); const built = performance.now() - t; for (const [s] of HEARD) correct(s, [live, big]);
  t = performance.now(); for (let i = 0; i < 10; i++) for (const s of [...SAME, ...HEARD.map((x) => x[0])]) correct(s, [live, big]);
  const each = (performance.now() - t) / 10 / (SAME.length + HEARD.length); console.log(`# autocorrect: ${each.toFixed(2)} ms per sentence, vocabulary of ${big.forms.length} built in ${built.toFixed(0)} ms`); assert.ok(each < 10, `${each}`);
});
test('Whisper hint: at most 800 characters, what plays now first; the vocabulary is cached', () => {
  const h = whisperHint({ now: tracks[0], here: ['Mesho', 'Mezor'], queue: tracks, artists: base.top, songs: base.songs }); assert.ok(h.length <= 800 && h.length > 150, `${h.length}`); assert.match(h, /^FEiN Playboi Carti, Mesho/i);
  const rows = tracks.map((r) => ({ r })); const o = { library: { rows: () => rows, playlists: () => [] }, player: { current: tracks[0], queue: [] }, people: [{ name: 'Mesho', here: true }], channels: [], recent: [] };
  const a = vocabulary('g', o); const b = vocabulary('g', o); assert.equal(a[1], b[1]); assert.equal(a[0], b[0]); const c = vocabulary('g', { ...o, people: [] }); assert.equal(c[1], a[1]); assert.notEqual(c[0], a[0]);
});
