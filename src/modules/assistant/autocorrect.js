// Built-in autocorrect for heard sentences: no network, no LLM. It knows the words that are likely right now (songs, artists, the queue,
// stations, people in the room, channels, command words) and compares them by letters and by sound, across Arabic, Franco and English.
// A word is changed only when the match is clear; otherwise the best candidates go to the LLM as hints.
import { norm, skeleton, hasArabic, cleanTitle } from '../music/lib/text.js';
import { STATIONS } from '../music/stations.js';
import { sound } from './text.js';
import { data, list } from './lexicon-data.js';
import { conceptsOf } from './lexicon.js';

/* ---------- ordinary words: never "corrected" on their own ---------- */
const NORMAL = new Set(norm(`a about above actually add after again ago all almost alone along already also always am an and angry another any anybody anyone anything anyway are around as ask asked at away
 baby back bad ball band bass beat beautiful because bed been before behind being believe best better between big bit black blue boring born both box boy boys break bring bro broke brother but buy by
 call called calm came can cannot car card care cat catch change channel chat check chill city clean clear close cold color come coming cool could country crazy cry cut
 dad damn dance dark day days dead deal dear did die different do does dog doing done door down dream drink drive drop dude during
 each early easy eat else end english enough even ever every everybody everyone everything exactly eye eyes
 face fact fall family far fast father favorite feel feeling few fight film find fine fire first five fix fly follow food football for forever forget four free friend friends from front fuck full fun funny future
 game games gave get getting girl girls give go god goes going gold gone gonna good got great green guess guy guys
 had half hand hands happen happened happy hard has hate have he head hear heard heart heavy hell hello help her here hey hi high him his hit hold home hope hot hour hours house how hungry hurt
 i idea if in inside instead into is it its
 job joke jokes just keep kid kids kill kind king knew know knows
 lag lagging last late later laugh lazy lead least leave left less let lets life light like line list listen little live lol lonely long look looking lose lost lot loud love low
 mad made make making man many match matter may maybe me mean men mic middle might mine minute minutes miss mode moment money month mood more morning most mother move movie much mum music must my myself
 name need never new news next nice night no nobody none normal not nothing now number
 of off often oh ok okay old on once one only open or other our out outside over own
 paper part party pass past pay people perfect person phone photo pick picture pizza place plan play played player playing please point police power pretty problem pull push put
 question quick quiet quite rain ran random rap ready real really red relax relaxing remember rest rich ride right river road rock room round run
 sad safe said same save saw say saying school sea second see seen send serious seven sex shall she shit shoot short should show shower shut sick side sing singer single sister sit six slave sleep sleepy slow small smile smoke so sold some somebody someone something sometimes song songs soon sorry sound sounds south special speak stand star start started stay step still stop stopped story straight street strong stuff stupid such summer sun super sure swear sweet
 table take talk talking tea team tell ten test than thank thanks that the their them then there these they thing things think this those thought three through time times tired to today together told tomorrow tonight too took top touch town track train tried trip trouble true trust try turn tv twice two
 under understand until up upon us use used usually very video voice volume
 wait wake walk wall wanna want wanted war warm was watch water way we wear weather week weekend welcome well went were what whatever when where which while white who whole why wife wild will win window winter wish with without woman women won wonder word words work working world worry worse worst would wow write wrong
 yeah year years yellow yes yesterday yet you young your yours zero cardio
 ana enta enty ento e7na howa heya homa el il fe fel fi le lel ya w wel men mn 3ala 3la eh leh fen fein feen meen min emta ezay ezzay kam mesh msh mish mafish feeh keda kda di da dah deh dol bas ba2a yalla tab tayeb momken 3ayez 3ayz 3awez 3ayza ay aywa la la2 lsa lessa ha haga 7aga hagat 7agat habibi wallahi wallah inshallah kol kolo kollo nas shabab sa7by sahby ma3lesh delwa2ty dlw2ty bokra embare7 naharda tany tani kaman bardo awy awi khales gamed gamda helwa helw 7elw 7elwa hadya hady game
 انا انت انتي انتو احنا هو هي هما ده دي دول ايه ليه فين مين امتى ازاي كام مش مفيش فيه في من على عن الى مع بس بقى يلا طب طيب ممكن عايز عايزه عاوز اي ايوه لا لسه حاجه حاجات حبيبي والله ان شاء الله كل كله الناس شباب صاحبي معلش دلوقتي بكره امبارح النهارده تاني كمان برضه اوي قوي خالص جامد جامده حلو حلوه هاديه هادي كده كدا يعني عشان علشان لما لو او ولا و يا اللي كان كانت هنا هناك فوق تحت بيت شغل نوم اكل لعبه لعب نلعب العب كلام كلمه وقت ساعه يوم شكرا اهلا صباح مساء الخير النور عامل عامله اخبار اخبارك تعبان زهقان جعان مبسوط بحبك بحب حب كويس كويسه وحش غلط صح ماشي خلاص استنى تعالى روح قول قولي عرفت عارف فاهم مصر قلبي حياتي ليلة ليله الليل القمر`).split(' '));
const stem = (w) => w.replace(/(?:ing|in|ed|es|s|ly|er)$/, '');
const ordinary = (w) => w.length < 3 || /^\d+$/.test(w) || NORMAL.has(w) || Boolean(conceptsOf(w)?.size) || (!hasArabic(w) && w.length > 4 && (NORMAL.has(stem(w)) || NORMAL.has(`${stem(w)}e`))) || (hasArabic(w) && NORMAL.has(w.replace(/^(?:وال|بال|لل|ال|و|ب|ل|ف)(?=..)/, '')));

/* ---------- the sound of a phrase ---------- */
const soundKey = (words) => words.map(skeleton).join('').replace(/z/g, 's').replace(/(.)\1+/g, '$1');
const PAIR = new Set(['td', 'dt', 'bp', 'pb', 'kg', 'gk', 'sz', 'zs', 'fv', 'vf', 'gj', 'jg', 'ck', 'kc', 'ei', 'ie', 'ou', 'uo', 'iy', 'yi', 'ao', 'oa', 'ae', 'ea']);
/** Edits between two words; a swapped pair of neighbours is one edit, letters that sound alike count half. */
function edits(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_x, i) => { const r = new Float32Array(b.length + 1); r[0] = i; return r; });
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    const x = a[i - 1]; const y = b[j - 1];
    let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x === y ? 0 : PAIR.has(x + y) ? 0.5 : 1));
    if (i > 1 && j > 1 && x === b[j - 2] && a[i - 2] === y) v = Math.min(v, d[i - 2][j - 2] + 0.7);
    d[i][j] = v;
  }
  return d[a.length][b.length];
}
const like = (a, b) => (a === b ? 1 : 1 - edits(a, b) / Math.max(a.length, b.length, 1));
const cuts = (k) => { const o = []; for (let i = 0; i < k.length; i++) o.push(k.slice(0, i) + k.slice(i + 1)); return o; };

/* ---------- vocabulary ---------- */
/** "FE!N" is said "fein", "A$AP" is said "asap". */
const sayable = (s) => s.replace(/(?<=\p{L})!(?=\p{L})/gu, 'i').replace(/\$/g, 's');
const songName = (s) => sayable(cleanTitle(s)).replace(/\s*[([].*?[)\]]/g, '').replace(/\s+(?:feat|ft|featuring|prod)\b.*$/i, '').trim();
export function createIndex() {
  const forms = []; const at = new Map(); const exact = new Set(); const also = new Map();     // also: known other spelling -> name
  const put = (k, i) => { const l = at.get(k); if (!l) at.set(k, [i]); else if (l.at(-1) !== i) l.push(i); };
  return {
    forms, exact, also,
    /** kind: song | artist | station | playlist | person | room | command | recent */
    add(text, kind, others = [], weight = 0) {
      const name = String(text ?? '').trim(); if (!name) return;
      const seen = new Set();
      for (const f of [name, ...others]) {
        const words = norm(sayable(String(f))).split(' ').filter(Boolean); if (!words.length || words.length > 5) continue;
        const flat = words.join(''); if (flat.length < 3 || seen.has(flat)) continue; seen.add(flat);
        const key = soundKey(words); exact.add(words.join(' ')); if (f !== name && (kind === 'artist' || kind === 'command')) also.set(words.join(' '), { name, kind }); if (words.length === 1 || kind === 'person') for (const w of words) if (w.length > 2) exact.add(w);
        const i = forms.push({ name, kind, weight, flat, key, n: words.length, arabic: hasArabic(flat), snd: sound(words.join('')) }) - 1;
        put(key, i); if (key.length > 2) for (const c of cuts(key)) put(c, i);
      }
    },
    near(key) { const o = new Set(at.get(key)); if (key.length > 2) for (const c of cuts(key)) for (const i of at.get(c) ?? []) o.add(i); return [...o].map((i) => forms[i]); },
  };
}
/** Everything that changes rarely: the library, playlists, stations, known artists, the owner's own words. tracks: [{title, artist, aliases, plays}] */
export function baseIndex({ tracks = [], playlists = [] } = {}) {
  const x = createIndex(); const artists = new Map();
  for (const src of [data.artists, data.mine.artists]) for (const [n, v] of Object.entries(src ?? {})) if (!n.startsWith('_')) artists.set(norm(n), { n, forms: list(v), plays: 0 });
  for (const t of tracks) {
    if (t.title) x.add(songName(t.title), 'song', list(t.aliases), Math.min(0.03, (t.plays ?? 0) / 500));
    for (const a of String(t.artist ?? '').split(/\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?)\s*/i)) { const k = norm(a); if (!k) continue; const o = artists.get(k) ?? { n: a.trim(), forms: [], plays: 0 }; o.plays += 1 + (t.plays ?? 0); artists.set(k, o); }
  }
  for (const a of artists.values()) x.add(sayable(a.n), 'artist', a.forms, Math.min(0.03, a.plays / 300));
  for (const s of STATIONS) x.add(s.en, 'station', [s.name, ...(s.alias ?? [])]);
  for (const p of playlists) x.add(p, 'playlist');
  for (const [n, v] of Object.entries(data.mine.names ?? {})) x.add(n, 'person', list(v));
  // Harmless orders only. A heard word is never turned into kick, ban, mute or timeout.
  for (const [n, v] of Object.entries(ORDERS)) x.add(n, 'command', v);
  x.top = [...artists.values()].filter((a) => a.plays).sort((a, b) => b.plays - a.plays).slice(0, 40).map((a) => a.n);
  x.songs = [...tracks].sort((a, b) => (b.plays ?? 0) - (a.plays ?? 0)).slice(0, 40).map((t) => songName(t.title));
  return x;
}
const ORDERS = { play: ['blay', 'bley', 'plai', 'pley', 'playe'], pause: ['bause', 'pauze', 'bawz'], skip: ['skib', 'skeep', 'skiip'], stop: ['stob', 'stopp'], resume: ['rezume', 'rizume'], next: ['nixt', 'nekst'], shuffle: ['shufel', 'chuffle'], volume: ['volum', 'folume', 'volyoum'], shaghal: ['shaghel', 'shaghaal', 'shagal', 'chaghal'], شغل: ['شغال', 'شعل', 'شغيل'] };
/** What is true at this moment. people/channels: [{name, others}] ; now, queue: tracks; recent: Jarvis's last lines */
export function liveIndex({ people = [], channels = [], now, queue = [], recent = [] } = {}) {
  const x = createIndex();
  for (const p of people) x.add(p.name, 'person', p.others, p.here ? 0.05 : 0);
  for (const c of channels) x.add(c.name, 'room', c.others);
  for (const t of [now, ...queue].filter(Boolean)) { if (t.title) x.add(songName(t.title), 'song', [], 0.05); if (t.artist) x.add(sayable(t.artist), 'artist', [], 0.05); }
  for (const w of new Set(recent.flatMap((s) => norm(s).split(' ')))) if (w.length > 4 && !ordinary(w)) x.add(w, 'recent');
  return x;
}

/* ---------- one sentence ---------- */
const PLAY = /^(?:play|blay|put|shaghal|sha3'al|shaghally|shaghalna|sma3na|شغل|شغلي|شغلنا|شغللي|سمعني|سمعنا|queue|find|search)$/;
const MUSIC = /^(?:song|songs|track|album|artist|by|radio|station|playlist|music|اغنيه|اغاني|لـ|بتاع|بتاعت|راديو|اذاعه|البوم|aghneya|oghneya|beta3)$/;
const PERSON = /^(?:bring|move|send|call|tell|invite|mute|unmute|kick|ban|timeout|warn|unban|hat|hatly|geeb|gib|n2ol|en2el|wady|wadi|sakket|etrod|هات|هاتلي|جيب|انقل|نقل|ودي|ابعت|اسكت|سكت|اطرد|بان|كتم|اكتم|قول|كلم|where|فين)$/;
const RISK = /^(?:move|send|put|mute|unmute|kick|ban|unban|timeout|warn|n2ol|en2el|wady|wadi|sakket|etrod|انقل|نقل|ودي|ابعت|اسكت|سكت|اطرد|بان|كتم|اكتم)$/;
const TO = /^(?:to|into|room|channel|روم|اوضه|قناه|الى|oda|rom)$/;
const MODWORD = /(?:^|\s)(?:kick|ban|banned|mute|timeout|warn|purge|اطرد|بان|اسكت|اكتم|ميوت|انذار)(?:\s|$)/i;
const RADIO = /^(?:radio|station|راديو|اذاعه)$/;
const FITS = { play: ['song', 'artist', 'station', 'playlist'], person: ['person'], room: ['room'] };
const LEAD = /^(?:please|can|could|would|you|jarvis|hey|yo|ok|okay|just|now|and|then|lets|let|us|ya|يا|ممكن|لو|سمحت|طب|طيب|يلا|yalla|momken|tab)$/;

/**
 * correct(text, [index, ...]) -> { text, fixes: [{heard, to, kind, score}], hints: [{heard, maybe: [names]}], risky }
 * risky: a person's name was changed next to a word such as move, mute or kick: the caller must ask first.
 */
export function correct(text, indexes) {
  const raw = String(text ?? '').trim().split(/\s+/).filter(Boolean); const out = { text: raw.join(' '), fixes: [], hints: [], risky: false };
  if (!raw.length || raw.length > 30) return out;
  const w = raw.map((x) => (/^<|https?:|^zurl/.test(x) ? '' : norm(sayable(x)))); const known = w.map((x) => !x || x.includes(' ') || ordinary(x) || indexes.some((v) => v.exact.has(x)));
  const start = w.findIndex((x) => !LEAD.test(x)); const order = indexes.map((v) => v.also.get(w[start])).find((x) => x?.kind === 'command');
  if (order) { out.fixes.push({ heard: raw[start], to: order.name, kind: 'command', score: 1 }); raw[start] = order.name; w[start] = norm(order.name); known[start] = true; out.text = raw.join(' '); }
  if (known.every(Boolean) && !w.some((x) => indexes.some((v) => v.also.has(x)))) return out;
  const taken = new Array(w.length).fill(false); const swap = [];
  const around = (i) => {                                                    // what kind of word belongs here
    if (i > 0 && TO.test(w[i - 1]) && w.some((x) => PERSON.test(x))) return 'room';
    for (let k = i - 1; k >= 0; k--) { if (PLAY.test(w[k]) || MUSIC.test(w[k])) return 'play'; if (PERSON.test(w[k])) return i - k <= 4 ? 'person' : null; }
    return null;
  };
  const rank = (i, n) => {
    const words = w.slice(i, i + n); const flat = words.join(''); const key = soundKey(words); if (!key || flat.length < 3) return [];
    const arabic = hasArabic(flat); const ctx = around(i) ?? (n > 1 && i === start && PLAY.test(words[0]) ? 'play' : null); const snd = sound(words.join('')); const best = new Map();
    for (const v of indexes) for (const f of v.near(key)) {
      if (Math.abs(f.n - n) > 2 || (f.kind === 'command' && (i !== start || n > 1))) continue;
      const k = like(key, f.key); const l = f.arabic === arabic ? like(flat, f.flat) : like(snd, f.snd);
      let s = 0.5 * k + 0.5 * l + f.weight + (f.arabic === arabic ? 0.01 : 0);
      if (ctx) s += FITS[ctx].includes(f.kind) ? 0.08 : -0.12; else if (f.kind !== 'command') s -= 0.05;
      if (f.key.length < 3 && f.kind !== 'command') s -= f.key.length < 2 ? 0.2 : l >= 0.8 ? 0.02 : 0.08;
      if (flat[0] !== f.flat[0] && !PAIR.has(flat[0] + f.flat[0]) && f.arabic === arabic) s -= k < 1 ? 0.06 : 0.1;
      if (l < 0.55) s -= 0.1;
      if (RADIO.test(w[i - 1] ?? '') && f.kind !== 'station') s -= 0.3;
      if (MODWORD.test(f.name) && ctx !== 'play') s -= 0.3;
      const o = best.get(f.name); if (!o || o.s < s) best.set(f.name, { s, f });
    }
    return [...best.values()].sort((a, b) => b.s - a.s);
  };
  for (let n = Math.min(5, w.length); n > 1; n--) for (let i = 0; i + n <= w.length; i++) { const p = w.slice(i, i + n).join(' '); if (!taken.slice(i, i + n).some(Boolean) && indexes.some((v) => v.exact.has(p) && !v.also.has(p))) taken.fill(true, i, i + n); }   // already right
  // longer pieces first: "play boy cardi" before "cardi"
  for (let n = Math.min(4, w.length); n; n--) for (let i = 0; i + n <= w.length; i++) {
    if (taken.slice(i, i + n).some(Boolean) || w.slice(i, i + n).some((x) => !x)) continue;
    const odd = known.slice(i, i + n).filter((x) => !x).length; if (!odd) continue;
    if (n > 1 && (known[i + n - 1] && known[i] && odd < n - 2)) continue;
    const phrase = w.slice(i, i + n); if (n > 1 && phrase.some((x, k) => PERSON.test(x) || (PLAY.test(x) && !(k === 0 && i === start)))) continue;
    const r = rank(i, n); if (!r.length) continue;
    let [a] = r; a = r.find((x) => x.f.key === a.f.key && x.f.kind === a.f.kind && x.f.arabic === hasArabic(phrase[0]) && x.s >= a.s - 0.2) ?? a; const b = r.find((x) => x !== a && x.f.key !== a.f.key);    // Amr Diab and عمرو دياب are one answer
    const ctx = around(i); const verb = n > 1 && i === start && PLAY.test(phrase[0]);
    // ordinary words inside a longer piece ("me shaw") need more certainty
    const need = (a.f.kind === 'command' ? 0.78 : ctx ? 0.79 : 0.87) + (n > 1 && odd < n ? 0.01 : 0) + (verb ? 0.04 : 0);
    if (a.s >= need && (!b || a.s - b.s >= 0.05 || (a.s >= 0.98 && a.s - b.s >= 0.02))) {
      const plain = norm(a.f.name) === phrase.join(' '); if (plain) { taken.fill(true, i, i + n); continue; }
      const risky = a.f.kind === 'person' && w.some((x) => RISK.test(x));
      swap.push({ i, n, to: verb ? `${raw[i]} ${a.f.name}` : a.f.name, f: a.f }); taken.fill(true, i, i + n); out.risky ||= risky;
      out.fixes.push({ heard: raw.slice(i, i + n).join(' '), to: a.f.name, kind: a.f.kind, score: Math.round(a.s * 100) / 100 });
    }
  }
  // a known other spelling of an artist, asked for by name
  for (let n = Math.min(4, w.length); n; n--) for (let i = 0; i + n <= w.length; i++) {
    const x = taken.slice(i, i + n).some(Boolean) || around(i) !== 'play' ? null : indexes.map((v) => v.also.get(w.slice(i, i + n).join(' '))).find((o) => o?.kind === 'artist');
    if (!x || (n === 1 && NORMAL.has(w[i])) || norm(x.name) === w.slice(i, i + n).join(' ')) continue;
    swap.push({ i, n, to: x.name }); taken.fill(true, i, i + n); out.fixes.push({ heard: raw.slice(i, i + n).join(' '), to: x.name, kind: 'artist', score: 1 });
  }
  for (let n = Math.min(3, w.length); n; n--) for (let i = 0; i + n <= w.length && out.hints.length < 2; i++) {
    if (taken.slice(i, i + n).some(Boolean) || known[i] || known[i + n - 1] || w.slice(i, i + n).some((x) => !x)) continue;
    const r = rank(i, n).filter((x) => x.s >= (around(i) ? 0.66 : 0.76) && x.f.kind !== 'command' && w.slice(i, i + n).join('').length > 3).slice(0, 3); if (r.length) { out.hints.push({ heard: raw.slice(i, i + n).join(' '), maybe: r.map((x) => x.f.name) }); taken.fill(true, i, i + n); }
  }
  if (swap.length) { const res = []; for (let i = 0; i < raw.length;) { const s = swap.find((x) => x.i === i); if (s) { res.push(s.to); i += s.n; } else res.push(raw[i++]); } out.text = res.join(' '); }
  return out;
}

/* ---------- live data, cached per server ---------- */
const cache = new Map(); let hint = ''; // guildId -> {base, live, sign}
/** Whisper reads only the last 224 tokens of its prompt: estimated here so that nothing is cut off. */
const cost = (s) => [...s].reduce((n, c) => n + (/[\u0600-\u06FF]/.test(c) ? 1 : 0.38), 0);
const STYLE = 'يا جارفيس شغل، وقف، سكيب، وطي الصوت. Jarvis, play, skip, volume.';
export function whisperHint({ now, queue = [], here = [], songs = [], artists = [] }, max = 215) {
  const label = (t) => [songName(t.title ?? ''), sayable(t.artist ?? '')].filter(Boolean).join(' ');
  const words = [...new Set([now && label(now), ...here, ...queue.slice(0, 8).map(label), ...artists.slice(0, 25), ...songs.slice(0, 25)].filter(Boolean).map((s) => String(s).replace(/[\r\n,]+/g, ' ').slice(0, 60)))];
  let s = ''; for (const x of words) { const y = s ? `${s}, ${x}` : x; if (cost(y) + cost(STYLE) > max || y.length + STYLE.length > 790) continue; s = y; }
  return s ? `${s}. ${STYLE}` : '';
}
/** For the speech module: the words most likely right now, or '' (then its own fixed text is used). */
export const liveHint = () => hint;

/** The vocabulary of this server; rebuilt only when the library, the room, the queue or the last turns changed. */
export function vocabulary(guildId, { library, player, people, channels, recent, userId }) {
  const c = cache.get(guildId) ?? {}; cache.set(guildId, c);
  let rows; try { rows = library?.rows(guildId); } catch { /* no library */ }
  if (!c.base || c.rows !== rows || Date.now() - c.t > 600_000) {                     // rows() returns the same list until something changes
    let playlists = []; try { playlists = (library?.playlists(guildId, userId) ?? []).map((p) => p.name).filter(Boolean); } catch { /* none */ }
    c.base = baseIndex({ tracks: (rows ?? []).map((x) => x.r ?? x), playlists }); c.rows = rows; c.t = Date.now(); c.sign = null;
  }
  const now = player?.current; const queue = (player?.queue ?? []).slice(0, 30);
  const sign = JSON.stringify([people, channels, now?.title, now?.artist, queue.map((t) => t.title), recent]);
  if (c.sign !== sign) {
    c.live = liveIndex({ people, channels, now, queue, recent }); c.sign = sign;
    hint = whisperHint({ now, queue, here: people.filter((p) => p.here).map((p) => p.name), songs: c.base.songs, artists: c.base.top });
  }
  return [c.live, c.base];
}
