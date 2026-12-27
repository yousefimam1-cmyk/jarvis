// Pattern engine: a sentence -> an action with arguments, using the word lists in lexicon/.
// The whole sentence has to fit a pattern (apart from polite and filler words), so ordinary talk does not start anything.
import { fold, sound, num, duration, whenText, memo } from './text.js';
import { data, list, keyOf, problems } from './lexicon-data.js';
import { cleanQuery, isRequest, isSong, NEXT } from './songs.js';

/* ---------- what must be crystal clear ---------- */
/** A bent verb or a half-heard name never starts these: Jarvis asks. The core still checks rights and shows its button. */
export const RISKY = new Set(['rooms.all', 'rooms.back', 'rooms.teams', 'rooms.swap', 'rooms.matchnight', 'rooms.endmatch', 'level.reset', 'log.off', 'mod.warn', 'mod.timeout', 'mod.untimeout', 'mod.kick', 'mod.ban', 'mod.unban', 'mod.delcase', 'mod.purge', 'mod.lockdown', 'mod.panic', 'mod.filter', 'mod.slowmode', 'mod.word', 'mod.domain', 'music.library_delete', 'music.playlist_delete', 'music.clear', 'soundboard.delete', 'ticket.close', 'community.unquote', 'community.nobirthday', 'event.cancel', 'level.optout', 'giveaway.end', 'giveaway.reroll', 'game.unlink', 'admin.delcmd', 'admin.unschedule', 'alerts.remove', 'alerts.clip_delete', 'admin.serverlang', 'recorder.stop', 'setup.suggestion', 'game.give', 'vc.owner']);
/** The person part of these needs a near-perfect name. */
const PERSON = /^(?:mod\.|level\.reset|assistant\.mute|game\.give|vc\.owner)/;
/** A trailing reason ("... عشان مش سامعين") is dropped only for these. */
const LIGHT = /^(?:music\.(?!play|clear|playlist|library|request|search|always)|alerts\.clip$|game\.pick|recorder\.(?:start|status)|vc\.lock|assistant\.|rooms\.(?:bring|split|move|group))/;

/* ---------- words ---------- */
const verbs = new Set(list(data.words._verbs).flatMap((x) => x.split(' ')));
const single = new Map(); const multi = new Map(); const skips = { one: new Set(), many: new Map() }; const lead = { one: new Set(), many: new Map() }; const reason = new Map();
const push = (m, k, v) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
const concepts = new Set(Object.keys(data.words).filter((k) => k[0] !== '_'));
function learn(phrase, id) {
  const w = keyOf(phrase).split(' '); if (!w[0]) return;
  if (w.length === 1) { const s = single.get(w[0]); if (s) s.add(id); else single.set(w[0], new Set([id])); } else push(multi, w[0], { w, id });
}
for (const [id, v] of Object.entries(data.words)) if (id[0] !== '_') for (const f of list(v)) learn(f, id);
for (const [id, v] of Object.entries(data.mine.words ?? {})) { if (!concepts.has(id)) problems.push(`my-words.json: words: "${id}" is not a word group of words.json`); else for (const f of list(v)) learn(f, id); }
const bag = (o, v) => { for (const f of list(v)) { const w = keyOf(f).split(' '); if (w.length === 1) o.one.add(w[0]); else push(o.many, w[0], w); } };
bag(skips, data.words._skip); bag(lead, data.words._lead);
for (const f of list(data.words._reason)) { const w = keyOf(f).split(' '); push(reason, w[0], w); }
const at = (t, i, w) => { for (let k = 1; k < w.length; k++) if (t[i + k] !== w[k]) return false; return true; };
const spans = (o, t, i) => { const r = o.one.has(t[i]) ? [1] : []; for (const w of o.many.get(t[i]) ?? []) if (at(t, i, w)) r.push(w.length); return r; };

/* ---------- games, rooms, people ---------- */
const games = new Map();
const addGames = (g) => { for (const [name, v] of Object.entries(g ?? {})) for (const f of [name, ...list(v)]) games.set(keyOf(f), name); };
addGames(data.games.games); addGames(data.mine.games);
export function game(text) {
  const k = keyOf(text); if (games.has(k)) return games.get(k);
  for (const re of [/^(?:ال|el |il |al )/, /^لل/, /^[لبف](?:ال)?/]) { const c = k.replace(re, ''); if (c !== k && games.has(c)) return games.get(c); }
  return null;
}
/** Every spelling -> English term, for the glossary. */
export const terms = new Map();
for (const [g, l] of Object.entries(data.games)) if (g[0] !== '_') for (const [name, v] of Object.entries(l)) for (const f of list(v)) { const k = keyOf(f); if (/[\u0600-\u06FF]/.test(k) && !terms.has(k)) terms.set(k, name); }
for (const [name, v] of Object.entries(data.mine.games ?? {})) for (const f of list(v)) terms.set(keyOf(f), name);

const crew = Object.entries(data.crew).filter(([k]) => k[0] !== '_').map(([k, v]) => ({ names: [k, ...list(v.names)], heard: list(v.heard) }));
for (const [k, v] of Object.entries(data.mine.names ?? {})) {
  const forms = list(v); const c = crew.find((x) => x.names.some((n) => keyOf(n) === keyOf(k)));
  if (c) c.names.push(...forms); else crew.push({ names: [k, ...forms], heard: [] });
}
const roomNames = Object.entries(data.crew._rooms ?? {}).map(([k, v]) => [k, ...list(v)]);
const nameKey = memo(keyOf); const nameParts = memo((n) => { const k = keyOf(n); return k.includes(' ') ? [k, ...k.split(' ')] : [k]; });
const parts = (names) => new Set(names.flatMap(nameParts));
for (const c of crew) c.keys = new Set(c.names.map(keyOf));
const dirCache = new WeakMap();
/** Adds the crew's other names (exact spellings only, so they never win over a similar real name), and Arabic spellings to rooms such as "General" or "League". */
export function widen(ctx) {
  const spoken = Boolean(ctx.spoken); const c = dirCache.get(ctx.members); if (c && c.spoken === spoken && c.channels === ctx.channels) return { ...ctx, ...c.out };
  const aliases = new Map(); const taken = new Set(ctx.members.flatMap((m) => m.names.map(nameKey)));                   // somebody's real name always wins
  const owners = new Map(crew.map((g) => [g, []]));
  for (const m of ctx.members) { const p = [...parts(m.names)]; for (const g of crew) if (p.some((x) => g.keys.has(x))) owners.get(g).push(m); }
  for (const g of crew) {
    const own = owners.get(g);
    if (own.length === 1) for (const n of [...g.names, ...(spoken ? g.heard : [])]) { const k = keyOf(n); if (!taken.has(k)) aliases.set(k, own[0].id); }
  }
  const channels = ctx.channels.map((ch) => {
    const add = []; for (const p of parts(ch.names)) { const g = games.get(p); if (g) for (const [k, v] of games) if (v === g) add.push(k); for (const r of roomNames) if (keyOf(r[0]) === p) add.push(...r); }
    return add.length ? { ...ch, names: [...new Set([...ch.names, ...add])] } : ch;
  });
  const out = { aliases, channels, real: taken }; dirCache.set(ctx.members, { spoken, channels: ctx.channels, out });
  return { ...ctx, ...out };
}

/* ---------- patterns -> one tree ---------- */
const NONE = Object.freeze([]); const NOEDGE = new Map();                  // most nodes have only one kind of child: shared empties save memory
const node = () => ({ e: NOEDGE, s: NONE, end: NONE });
const root = node(); let patterns = 0; const firstSlot = {};
/** action -> the word groups its patterns use (helps to choose the tools for the LLM) */
export const conceptsByAction = new Map();
function expand(t) {                                                // "[x] (a|b) c" -> every version
  const m = /\[([^\]]*)\]|\(([^)]*)\)/.exec(t); if (!m) return [t];
  const alts = m[1] !== undefined ? ['', ...m[1].split('|')] : m[2].split('|');
  return alts.flatMap((a) => expand(`${t.slice(0, m.index)} ${a} ${t.slice(m.index + m[0].length)}`));
}
const value = (v) => (v === 'true' ? true : v === 'false' ? false : /^-?\d+$/.test(v) ? Number(v) : v);
const DEFAULT = { user: 'user', users: 'users', room: 'channel', game: 'game', query: 'query', song: 'query', riot: 'riot_id' };
function addPattern(action, line, mine) {
  const [body, fix] = line.split(/\s+\|\s+(?=[a-z_]+=)/); const hint = /\?\s*$/.test(body); const fixed = {};
  for (const m of (fix ?? '').matchAll(/([a-z_]+)=(\S+)/g)) fixed[m[1]] = value(m[2]);
  for (const v of expand(body.replace(/\?\s*$/, ''))) {
    let n = root; let lits = 0; let free = 0;
    for (const w of v.trim().split(/\s+/)) {
      if (!w) continue;
      const slot = /^\{([a-z]+)(?::(-?[a-z_]+))?\}$/.exec(w);
      if (slot) {
        const type = slot[1]; const arg = slot[2] ?? firstSlot[action]?.[type] ?? DEFAULT[type] ?? type;
        if (!SLOTS[type]) { problems.push(`${action}: unknown {${type}}`); return; }
        (firstSlot[action] ??= {})[type] ??= arg;
        let s = n.s.find((x) => x.type === type && x.arg === arg); if (!s) { s = { type, arg, to: node() }; n.s = [...n.s, s]; }
        n = s.to; if (FREE.has(type)) free++; continue;
      }
      let id = w; if (mine || w[0] === '=' || !concepts.has(w)) { const k = keyOf(w.replace(/^=/, '')); if (skips.one.has(k)) continue; id = `=${k}`; learn(k, id); }
      let cs = conceptsByAction.get(action); if (!cs) conceptsByAction.set(action, cs = new Set()); cs.add(id);
      let to = n.e.get(id); if (!to) { if (n.e === NOEDGE) n.e = new Map(); n.e.set(id, to = node()); }
      n = to; lits++;
    }
    if (!lits) { problems.push(`${action}: "${line}" needs at least one word`); return; }
    if (!n.end.some((x) => x.action === action && JSON.stringify(x.fixed) === JSON.stringify(fixed))) n.end = [...n.end, { action, fixed, hint, free, mine, order: patterns++ }];
  }
}

/* ---------- values ---------- */
const FREE = new Set(['text', 'query', 'song', 'options']);
const MONTHS = ['يناير jan january', 'فبراير feb february', 'مارس mar march', 'ابريل apr april', 'مايو may', 'يونيو يونيه jun june', 'يوليو يوليه jul july', 'اغسطس aug august', 'سبتمبر sep sept september', 'اكتوبر oct october', 'نوفمبر nov november', 'ديسمبر dec december'].map((x) => x.split(' '));
const PRE = /^(?:to|into|in|on|at|for|ل|الي|علي|في|fe|le|3ala|تو|the)$/;
function number(t, i) {
  const one = (w) => (w == null ? null : num(w.replace(/%$/, '')) ?? num(w.replace(/(?:st|nd|rd|th)$/, '')) ?? (/^(?:ال|لل|[لب])/.test(w) ? num(w.replace(/^(?:ال|لل|[لب])/, '')) : null));
  const a = one(t[i]); if (a == null) return null;
  const nx = t[i + 1]; let b = null; let len = 1;
  if (nx?.startsWith('و') && nx.length > 1) { b = num(nx.slice(1)); len = 2; } else if (nx === 'و' || nx === 'and' || nx === 'w') { b = num(t[i + 2]); len = 3; } else if (a >= 20 && a < 100 && a % 10 === 0) { b = num(nx); if (b > 9) b = null; len = 2; }
  if (b != null && ((a < 10 && b >= 20 && b < 100) || (a >= 20 && b < a))) return { v: a + b, len };
  return { v: a, len: 1 };
}
const mmss = (min) => { const s = Math.round(min * 60); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
/** Each: (state, i) -> [{v, len, cost}] */
const SLOTS = {
  text: rest, query: rest, song: rest, options: rest,
  n: (S, i) => { const r = number(S.t, i); return r ? [{ v: r.v, len: r.len, cost: 0, to: /^ل/.test(S.t[i]) }] : []; },
  dur(S, i) { const d = duration(S.t.slice(i, i + 8)); if (d && d.start === 0) return [{ v: d.minutes, len: d.end, cost: 0 }]; const x = S.t[i]?.replace(/^[لب]/, ''); if (x && x !== S.t[i]) { const e = duration([x, ...S.t.slice(i + 1, i + 7)]); if (e && e.start === 0) return [{ v: e.minutes, len: e.end, cost: 0 }]; } return []; },
  secs(S, i) { const d = SLOTS.dur(S, i)[0]; if (d) return [{ ...d, v: Math.round(d.v * 60) }]; return SLOTS.n(S, i); },
  clock(S, i) { if (/^\d{1,3}:\d\d$/.test(S.t[i] ?? '')) return [{ v: S.t[i], len: 1, cost: 0 }]; const d = SLOTS.dur(S, i)[0]; return d ? [{ ...d, v: mmss(d.v) }] : []; },
  month(S, i) { let k = i; if (S.t[k] === 'شهر' || S.t[k] === 'month') k++; const w = S.t[k]; const m = MONTHS.findIndex((x) => x.includes(w)); if (m >= 0) return [{ v: m + 1, len: k - i + 1, cost: 0 }]; const n = number(S.t, k); return n && n.v >= 1 && n.v <= 12 ? [{ v: n.v, len: k - i + n.len, cost: 0 }] : []; },
  game(S, i) { for (let n = Math.min(4, S.n - i); n; n--) { const g = game(S.t.slice(i, i + n).join(' ')); if (g) return [{ v: g, len: n, cost: 0 }]; } return []; },
  riot(S, i) { for (let n = 1; n <= 3 && i + n <= S.n; n++) if (/.#\S{2,5}$/.test(S.t[i + n - 1])) return [{ v: S.t.slice(i, i + n).join(' '), len: n, cost: 0 }]; return []; },
  link: (S, i) => (/^zurl\d+z$/.test(S.t[i] ?? '') ? [{ v: S.t[i], len: 1, cost: 0 }] : []),
  domain: (S, i) => (/^zurl\d+z$/.test(S.t[i] ?? '') ? [{ v: S.t[i], len: 1, cost: 0 }] : []),
  id: (S, i) => (/^\d{15,21}$/.test(S.t[i] ?? '') ? [{ v: S.t[i], len: 1, cost: 0 }] : []),
  user(S, i) {
    const out = [];
    for (let n = Math.min(3, S.n - i); n; n--) { const r = S.who(i, n); if (r?.id) out.push({ v: r.id, len: n, cost: Math.max(0, 1 - r.score) }); else if (r?.ambiguous) out.push({ v: '?', len: n, cost: 0.4, who: { s: S.t.slice(i, i + n).join(' '), r } }); }
    if (!out.length && S.unknown(i)) out.push({ v: '?', len: 1, cost: 1, who: { s: S.t[i], r: null } });
    return out;
  },
  users(S, i) {
    const out = [];
    for (let n = Math.min(9, S.n - i); n; n--) {
      const ids = []; let k = i; let cost = 0;
      while (k < i + n) {
        if (ids.length && /^(?:و|and|w|،|مع)$/.test(S.t[k])) { k++; continue; }
        let hit = null; for (let l = Math.min(3, i + n - k); l && !hit; l--) { const r = S.who(k, l, ids.length > 0); if (r?.id) hit = { ...r, l }; }
        if (!hit) break; ids.push(hit.id); cost += Math.max(0, 1 - hit.score); k += hit.l;
      }
      if (k === i + n && !/^(?:و|and|w)$/.test(S.t[k - 1])) out.push({ v: [...new Set(ids)].join(','), len: n, cost: cost / ids.length, many: new Set(ids).size });
    }
    return out.length ? out : SLOTS.user(S, i);
  },
  room(S, i) {
    const out = [];
    for (let n = Math.min(5, S.n - i); n; n--) { const r = S.where(i, n); if (r?.id) out.push({ v: r.id, len: n, cost: Math.max(0, 1 - (r.score ?? 1)) }); }
    if (out.length) return out.slice(0, 3);
    let k = i; while (PRE.test(S.t[k] ?? '')) k++;
    if (/^(?:لل|ل)?(?:ال)?(?:روم|رووم|اوضه|اوده|room|oda|rom)$/.test(S.t[k] ?? '') && k < S.n - 1) { const n = Math.min(S.n - i, k - i + 3); return [{ v: '?', len: n, cost: 1, where: S.t.slice(k, i + n).join(' ') }]; }
    return [];
  },
};
function rest(S, i) { const out = []; for (let n = S.n - i; n >= 1; n--) out.push({ v: S.t.slice(i, i + n).join(' '), len: n, cost: 0 }); return out; }

for (const [a, l] of Object.entries(data.actions)) if (a[0] !== '_') for (const line of l) addPattern(a, line);
for (const [a, l] of Object.entries(data.mine.phrases ?? {})) {
  if (!data.actions[a]) { problems.push(`my-words.json: phrases: there is no action "${a}"`); continue; }
  for (const line of Array.isArray(l) ? l : [l]) addPattern(a, String(line), true);
}
export const size = () => ({ patterns, words: single.size, phrases: [...multi.values()].reduce((n, x) => n + x.length, 0) });
export const actionNames = Object.keys(data.actions).filter((a) => a[0] !== '_');
for (const k of ['words', 'actions', 'games']) data[k] = null;                 // everything is in the tree now

/* ---------- small spelling mistakes ---------- */
const byLength = []; const bySound = new Map();
for (const w of single.keys()) { if (w.length < 4 || /\d/.test(w)) continue; (byLength[w.length] ??= []).push(w); if (/[\u0600-\u06FF]/.test(w)) { const s = sound(w); if (s.length >= 3) push(bySound, s, w); } }
/** One letter changed, added or missing. */
function oneOff(a, b) {
  if (a.length > b.length) [a, b] = [b, a];
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  let x = a.length; let y = b.length; while (x > i && y > i && a[x - 1] === b[y - 1]) { x--; y--; }
  return x - i <= 1 && y - i <= 1;
}
const KEEP = new Set('كلها شغلي كتير بيتي عربيه يكون كانت قالي there their where these think thing would could never every after still maybe house wrong right stick'.split(' '));
const fuzzyCache = new Map();
function fuzzy(w) {
  if (w.length < 4 || /\d/.test(w) || KEEP.has(w) || (/[كت]$/.test(w) && single.has(w.slice(0, -1)))) return [];       // "وقفت" (I stopped), "فلوسك" (your money) are not spelling mistakes
  let r = fuzzyCache.get(w); if (r) return r;
  const found = new Set();
  for (let l = w.length - 1; l <= w.length + 1; l++) for (const x of byLength[l] ?? []) if ((w.length >= 5 || x[0] === w[0]) && oneOff(w, x)) found.add(x);
  if (/[\u0600-\u06FF]/.test(w)) for (const x of bySound.get(sound(w)) ?? []) if (/[\u0600-\u06FF]/.test(x)) found.add(x);
  r = [...found].flatMap((x) => [...single.get(x)]); if (fuzzyCache.size > 2000) fuzzyCache.clear(); fuzzyCache.set(w, r);
  return r;
}
const SUFFIX = 'هولي هالي هولنا هالنا للي للنا ونا وها وهم وني وه لنا لي هم ها وا ه ني نا ي و'.split(' '); const FSUFFIX = 'halna haly hom ha lna ly ny na'.split(' ');
const bare = (w, list, min = 2) => list.filter((x) => w.endsWith(x) && w.length - x.length >= min).map((x) => w.slice(0, -x.length));
function options(S, i) {
  const c = S.opt[i]; if (c) return c;
  const w = S.t[i]; const best = new Map(); const add = (id, len, cost) => { const k = `${id}|${len}`; if (!(best.get(k)?.cost <= cost)) best.set(k, { id, len, cost }); };
  const word = (x, cost, only) => { for (const id of single.get(x) ?? []) if (!only || only.has(id)) add(id, 1, cost); };
  const more = (x, cost) => { for (const p of multi.get(x) ?? []) if (at(S.t, i, p.w)) add(p.id, p.w.length, cost); };
  word(w, 0); more(w, 0);
  const ar = /[\u0600-\u06FF]/.test(w);
  if (ar) {
    if (/^(?:ال|لل)../.test(w)) { word(w.slice(2), 0.02); more(w.slice(2), 0.02); }
    for (const p of ['بال', 'وال', 'ب', 'ل', 'و', 'ف']) if (w.startsWith(p) && w.length - p.length >= 3) { word(w.slice(p.length), 0.1); more(w.slice(p.length), 0.1); }
    if (w.length >= 4) for (const b of bare(w, SUFFIX)) word(b, 0.1, verbs);
    if (/^[تناي]..+/.test(w) && (w[0] === 'ت' || S.asked)) { word(w.slice(1), 0.1, verbs); word(`ا${w.slice(1)}`, 0.1, verbs); for (const b of bare(w.slice(1), SUFFIX, 3)) word(b, 0.15, verbs); }
  } else {
    if (/^(?:el|il|al)..../.test(w)) word(w.slice(2), 0.05);
    if (/\d/.test(w)) for (const b of bare(w, FSUFFIX, 4)) word(b, 0.1, verbs);
  }
  if (!best.size) { const d = w.replace(/([اويaeiou])\1/g, '$1'); if (d !== w) { word(d, 0.1); if (/^ال../.test(d)) word(d.slice(2), 0.1); } }
  if (!best.size && !S.skip(i).length) for (const id of fuzzy(w)) add(id, 1, 0.6);
  return (S.opt[i] = [...best.values()]);
}

/* ---------- search ---------- */
const PREP = /^(?:for|to|on|in|of|at|with|ل|علي|في|من|عن|ب|le|fe|fel|3ala|men|be)$/;
const TAIL = /\s+(?:please|pls|plz|لو سمحت|من فضلك|بقي|يا معلم|يا باشا|ba2a)$/;
const cut = (s) => s.replace(TAIL, '').replace(/^[\s:]+|[\s:]+$/g, '');
const HELP = new Set('is are am be do does so then and by as of'.split(' '));
const LEADTEXT = /^(?:to|that|about|ان|اني|انه|عشان|علشان|بخصوص|eny|en|an)\s+/;
function finish(e, args, S) {
  const a = { ...e.fixed };
  for (const [k, v] of Object.entries(args)) {
    if (k === '-change') a.change = -v; else if (k === 'minute') a.time = `${v}:00`; else a[k] = v;
  }
  for (const [k, v] of Object.entries(S.types ?? {})) if (!(k in args)) delete S.types[k];
  if (e.action === 'util.remind' && !e.hint) { const { when, text, ...o } = a; const x = cut(text.replace(LEADTEXT, '')); return x ? { ...o, when: whenText(when), text: x } : null; }
  if (typeof a.minutes === 'number') a.minutes = Math.max(1, Math.round(a.minutes));
  if (e.action === 'admin.mcserver') { const p = /:(\d{1,5})$/.exec(S.url(a.host) ?? ''); if (p) { a.host = S.url(a.host).slice(0, p.index); a.port = Number(p[1]); } }
  for (const k of ['channel', 'users', 'user']) if (a[k] === '@me') { if (!S.ctx.speaker) return null; a[k] = S.ctx.speaker; }
  if (a.channel === '@afk') { const c = S.ctx.channels.find((x) => x.names.some((n) => /(?:^|\s)afk(?:\s|$)/i.test(fold(n)))); if (!c) return null; a.channel = c.id; }
  for (const [k, v] of Object.entries(a)) if (typeof v === 'string') { a[k] = cut(v.replace(/zurl\d+z/g, (x) => S.url(x) ?? x)); if (!a[k]) return null; }
  return a;
}
/** Free text -> argument, or null when it cannot be meant. */
function convert(type, v, S, arg) {
  v = v.replace(/^[\s:]+|[\s:]+$/g, ''); if (!v) return null;
  if (type === 'query' || type === 'song') {
    if (type === 'song' && !isSong(v)) return null;
    if (!isRequest(v, game)) return null;
    const q = cleanQuery(v, { spoken: S.ctx.spoken }); return isRequest(q, game) ? { [arg]: q, ...(NEXT.test(` ${v}`) && { next: true }) } : null;
  }
  if (type === 'options') {
    const [q, r] = v.includes(':') ? v.split(/\s*:\s*/, 2) : [null, v];
    const o = r.split(/\s+(?:ولا|او|or|wala|walla|vs|ضد)\s+/).map((x) => x.replace(/^(?:نلعب|هل|between|بين|علي|on)\s+/, '').trim()).filter(Boolean);
    const w = o.map((x) => game(x) ?? x); let s = r; o.forEach((x, k) => { s = s.replace(x, w[k]); });
    return o.length < 2 ? null : { question: q || s, options: w.slice(0, 10).join(' | ') };
  }
  if (arg === 'name' && /^(?:named|called|اسمه|اسمها|باسم|بعنوان|esmaha)$/.test(v.split(' ')[0])) return null;
  if (arg === 'quote' && /^(?:when|that time|how|the time|to|what|لما|ان|يوم ما|lma|lama)(?:\s|$)/.test(v)) return null;       // "remember when ..." is a chat, not an order
  return { [arg]: arg === 'prize' ? v.replace(/^(?:an?|the)\s+/, '') : v };
}
/**
 * find(text, ctx) -> null | {name, args, free, score, sure} | {hint} | {who|where, name} | {unsure: name}
 * ctx: {members, channels, speaker, spoken, url(token), person(text), room(text)}
 */
export function find(text, ctx) { const r = search(text, ctx, 0); if (r || ctx.strict) return r; const x = search(text, ctx, 1); return x && { ...x, loose: true }; }
function search(text, ctx, loose) {
  const t = squashAll(text); const n = t.length; if (!n || n > 60) return null;
  if (loose && (n < 3 || n > 12 || t.some((w) => STORY.has(w)))) return null;
  const most = loose ? Math.min(3, Math.floor(n / 2.5)) : 0;
  const S = { t, n, ctx, opt: [], asked: false, url: ctx.url ?? ((x) => x), skipAt: [], whoAt: new Map(), roomAt: new Map() };
  S.skip = (i) => (S.skipAt[i] ??= t[i] === ':' ? [1] : spans(skips, t, i));
  const exact = (s) => ctx.real?.has(s) || ctx.aliases?.has(s);
  const common = (w) => w.length < 2 || single.has(w) || skips.one.has(w) || PRE.test(w);       // an everyday word is a name only when it is exactly somebody's name
  S.who = (i, l, and) => {
    const k = `${i}:${l}:${and ? 1 : 0}`; let r = S.whoAt.get(k); if (r !== undefined) return r;
    let s = t.slice(i, i + l).join(' ');
    if (/^(?:me|انا|نفسي|ana|myself)$/.test(s) && ctx.speaker) r = { id: ctx.speaker, score: 1 }; else if (/^<@!?\d+>$/.test(s) || exact(s)) r = ctx.person(s); else if (t.slice(i, i + l).some(common)) r = null; else r = ctx.person(s);
    if (and && !r?.id && /^و\S{2}/.test(s)) { const x = s.slice(1); if (exact(x) || !x.split(' ').some(common)) r = ctx.person(x); }
    S.whoAt.set(k, r ?? null); return r ?? null;
  };
  S.where = (i, l) => { const k = `${i}:${l}`; if (!S.roomAt.has(k)) S.roomAt.set(k, ctx.room(t.slice(i, i + l).join(' '))); return S.roomAt.get(k); };
  S.unknown = (i) => { const w = t[i]; return Boolean(w) && w.length > 2 && !/^\d/.test(w) && !S.skip(i).length && !single.has(w) && !single.has(w.replace(/^ال/, '')) && !PRE.test(w); };
  const found = []; let budget = loose ? 3000 : 6000;
  const walk = (i, nd, st) => {
    if (budget-- < 0) return;
    if (i === n) { for (const e of nd.end) found.push({ e, ...st }); return; }
    if (nd !== root) {
      for (const l of S.skip(i)) walk(i + l, nd, { ...st, skipped: st.skipped + 1 });
      if (nd.end.length) for (const w of reason.get(t[i]) ?? []) if (at(t, i, w) && n - i <= 7) for (const e of nd.end) if (LIGHT.test(e.action) && !e.free) found.push({ e, ...st, cost: st.cost + 0.3 });
    }
    for (const o of options(S, i)) { const to = nd.e.get(o.id); if (to) walk(i + o.len, to, { ...st, lits: st.lits + 1, extra: st.extra + o.len - 1, cost: st.cost + o.cost, bent: st.bent || o.cost >= 0.5 }); }
    if (nd !== root && i < n - 1 && PREP.test(t[i]) && !S.skip(i + 1).includes(n - i - 1) && !nd.s.some((s) => FREE.has(s.type))) walk(i + 1, nd, { ...st, cost: st.cost + 0.25 });
    if (most && st.odd < most) walk(i + 1, nd, { ...st, odd: st.odd + 1, cost: st.cost + (HELP.has(t[i]) ? 0.1 : 0.45) });
    for (const s of nd.s) for (const r of SLOTS[s.type](S, i)) {
      let v = r.to && /change$/.test(s.arg) ? { percent: r.v } : { [s.arg]: r.v }; const free = FREE.has(s.type); if (free && loose) continue;
      if (free) { if (r.len < n - i && !s.to.e.size && !s.to.s.length) continue; if (!s.to.end.length && r.len === n - i) continue; v = convert(s.type, r.v, S, s.arg); if (!v) continue; }
      walk(i + r.len, s.to, { ...st, args: { ...st.args, ...v }, cost: st.cost + r.cost, slots: st.slots + (free ? 0 : 1), free: st.free + (free ? 1 : 0), who: st.who ?? r.who, where: st.where ?? r.where, blur: Math.max(st.blur, ['user', 'users'].includes(s.type) ? r.cost : 0), many: r.many ?? st.many });
    }
  };
  const start = { args: {}, lits: 0, extra: 0, cost: 0, slots: 0, free: 0, blur: 0, bent: false, skipped: 0, odd: 0 };
  walk(0, root, start);
  const seen = new Set([0]); const q = [0];
  while (q.length) { const i = q.shift(); for (const l of [...spans(lead, t, i), ...S.skip(i)]) if (i + l < n && !seen.has(i + l)) { seen.add(i + l); q.push(i + l); if (lead.one.has(t[i]) || l > 1) { S.asked = true; S.opt = []; } walk(i + l, root, { ...start, cost: 0.03 * seen.size }); } }
  let best = null; let second = null; const det = /^(?:that|this|it|دي|ده|the)$/.test(t[0]);
  for (const f of found) {
    if (f.free && det) continue;                                     // "that play was clean"
    if (loose && (!SOFT.test(f.e.action) || (f.slots && f.e.action === 'music.volume') || f.e.hint || f.bent || f.who || f.where || f.lits + f.slots < 2 || f.lits < 1 || (f.lits + f.slots === 2 && f.odd > 1 && n - f.odd < f.odd + 2))) continue;
    if (f.e.action === 'rooms.group' && !(f.many > 1)) continue;
    if (f.e.action === 'rooms.move' && f.many > 1) continue;
    if (f.bent && f.free && f.lits < 2 && f.e.action !== 'music.play') continue;          // one misspelt word and then anything at all: too thin
    f.score = f.lits + 0.3 * f.extra + 0.8 * f.slots - 0.5 * f.free - f.cost + (f.e.mine ? 1 : 0) - (f.e.hint ? 0.6 : 0) - 0.02 * f.skipped;
    if (!best || f.score > best.score + 1e-9 || (Math.abs(f.score - best.score) < 1e-9 && f.e.order < best.e.order)) { if (best && best.e.action !== f.e.action) second = best; best = f; } else if (f.e.action !== best.e.action && (!second || f.score > second.score)) second = f;
  }
  if (!best) return null;
  if (loose && second && second.score > best.score - 0.3) return null;                                     // two readings: leave it
  const { e } = best; const name = e.action;
  if (best.who) { if (!best.who.r?.ambiguous && !(best.slots > 1 || ASKWHO.test(name))) return null; return best.bent ? null : { who: best.who, name }; }
  if (best.where) return best.bent ? null : { where: best.where, name };
  if (e.hint) return { hint: name };
  const args = finish(e, best.args, S); if (!args) return null;
  if (RISKY.has(name) && (best.bent || (PERSON.test(name) && best.blur > 0.12) || (second && second.score > best.score - 0.05 && !second.e.hint && RISKY.has(second.e.action)))) return { unsure: name, args };
  return { name, args, free: best.free > 0, score: best.score, sure: !best.bent, lits: best.lits, odd: best.odd };
}
/** Second try for harmless actions only: up to three unknown words in between ("save the last play as a clip"). Never for free text, risky actions, or a story about somebody. */
const SOFT = /^(?:music\.(?:pause|resume|skip|previous|now|queue|loop|shuffle|volume|filter|stations|stop)|alerts\.(?:clip|status)|recorder\.(?:start|stop|status)|game\.(?:pick|trivia|lol|tft|lastmatch|balance|rich|daily|scramble)|level\.(?:rank|top)|util\.(?:timer|reminders|mcstatus|server)|vc\.(?:lock|limit)|rooms\.split|event\.list|community\.(?:quote|badges)|soundboard\.(?:list|random)|webplayer\.link|ticket\.open)$/;
const STORY = new Set('he she they was were been had has did didnt dont doesnt not no never if when because why yesterday ago last week month year said says told thinks think thought love loved like liked hate hated his her their your youre ur wasnt isnt will would should could gonna going might كان كانت كانوا كنت كنا قال قالت قالي قالوا لو لما ليه امبارح زمان عمري مش مكنش ولا بحب بحبك بكره بيحب هو هي هم انت انتي انتو بتاعك بتاعه بتاعها عنده عندها kan kant kont 2al 2aly law lama lma leh embare7 msh mesh mish enta enty ento howa heya homa'.split(' '));
const ASKWHO = /^(?:assistant\.|mod\.(?:kick|ban|timeout|warn|untimeout)|rooms\.bring)/;
const squashAll = (s) => keyOf0(s).split(' ').filter(Boolean);
const keyOf0 = (s) => s.replace(/(\p{L})\1{2,}/gu, '$1').replace(/(?<=\p{L}|\d)'|'(?=\p{L})/gu, '').replace(/!/g, ' ').replace(/:(?=\s|$)|(?<=\s|^):/g, ' : ').replace(/(?<=\p{L})ـ/gu, '');
/** Concepts a word belongs to (used for the reply language and the tool list). */
/** Could this be somebody's name? (not a word Jarvis knows for something else) */
export const nameLike = (s) => { const w = squashAll(s); return w.length > 0 && w.length <= 2 && w.every((x) => x.length > 2 && !skips.one.has(x) && !single.has(x) && !single.has(x.replace(/^(?:ال|ل)/, '')) && !PRE.test(x)); };
/** Does it begin with a word that orders something? */
export const startsOrder = (s) => { for (const id of single.get(keyOf(s.split(' ')[0])) ?? []) if (verbs.has(id)) return true; return false; };
export const isLight = (a) => LIGHT.test(a);
export const conceptsOf = (w) => single.get(w) ?? null;
export { problems };
