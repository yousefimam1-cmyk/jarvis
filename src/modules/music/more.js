// More places that let other apps play their sound, all without a key.
// TERMS (checked 27 Dec 2026):
//  Podcasts          shows publish their feed so that any app can play it; Apple's public search API only finds the feed address
//  LibriVox          audiobooks in the public domain
//  Al Quran Cloud    recitations may be streamed, free, no account (alquran.cloud/terms-and-conditions)
//  Wikimedia Commons free licences or public domain; direct use of the files is allowed
//  Openverse         no: without an account its API refuses after a handful of searches
//  ccMixter          no: its server refuses the files to other apps. mp3quran.net: no written permission found
import { api } from './lib/net.js';
import { coverage, norm, parseTime, tokens } from './lib/text.js';
import { ALTERED } from './sources.js';

const http = (x) => (/^https?:\/\//i.test(x ?? '') ? String(x) : null);
const plain = (s) => String(s ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]*>/g, ' ')
  .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => { const c = parseInt(n, x ? 16 : 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ''; })
  .replace(/&(quot|apos|lt|gt|nbsp|amp);/g, (_, n) => ({ quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', amp: '&' }[n])).replace(/\s+/g, ' ').trim();
const digits = (s) => String(s).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
/** A service that says "too many requests" is left alone for as long as it asks. */
const rest = new Map();
async function polite(name, url, o) {
  if ((rest.get(name) ?? 0) > Date.now()) return null;
  try { return await api(url, o); } catch (e) { if (e.status === 429 || e.status === 403) rest.set(name, Date.now() + Math.min(86_400, Math.max(60, e.retryAfter || 900)) * 1000); throw e; }
}

// ---------- surahs ----------
const SURAHS = `الفاتحة,fatiha|البقرة,baqara|آل عمران,imran|النساء,nisa|المائدة,maida|الأنعام,anam|الأعراف,araf|الأنفال,anfal|التوبة,tawba|يونس,yunus|هود,hud|يوسف,yusuf|الرعد,rad|إبراهيم,ibrahim|الحجر,hijr|النحل,nahl|الإسراء,isra|الكهف,kahf|مريم,maryam|طه,taha|الأنبياء,anbiya|الحج,hajj|المؤمنون,muminun|النور,nur|الفرقان,furqan|الشعراء,shuara|النمل,naml|القصص,qasas|العنكبوت,ankabut|الروم,rum|لقمان,luqman|السجدة,sajda|الأحزاب,ahzab|سبأ,saba|فاطر,fatir|يس,yasin,ياسين|الصافات,saffat|ص,sad,صاد|الزمر,zumar|غافر,ghafir|فصلت,fussilat|الشورى,shura|الزخرف,zukhruf|الدخان,dukhan|الجاثية,jathiya|الأحقاف,ahqaf|محمد,muhammad|الفتح,fath|الحجرات,hujurat|ق,qaf,قاف|الذاريات,dhariyat|الطور,tur|النجم,najm|القمر,qamar|الرحمن,rahman|الواقعة,waqia|الحديد,hadid|المجادلة,mujadila|الحشر,hashr|الممتحنة,mumtahana|الصف,saff|الجمعة,jumua|المنافقون,munafiqun|التغابن,taghabun|الطلاق,talaq|التحريم,tahrim|الملك,mulk,تبارك|القلم,qalam|الحاقة,haqqa|المعارج,maarij|نوح,nuh|الجن,jinn|المزمل,muzzammil|المدثر,muddaththir|القيامة,qiyama|الإنسان,insan|المرسلات,mursalat|النبأ,naba|النازعات,naziat|عبس,abasa|التكوير,takwir|الانفطار,infitar|المطففين,mutaffifin|الانشقاق,inshiqaq|البروج,buruj|الطارق,tariq|الأعلى,ala|الغاشية,ghashiya|الفجر,fajr|البلد,balad|الشمس,shams|الليل,layl|الضحى,duha|الشرح,sharh,الانشراح|التين,tin|العلق,alaq|القدر,qadr|البينة,bayyina|الزلزلة,zalzala|العاديات,adiyat|القارعة,qaria|التكاثر,takathur|العصر,asr|الهمزة,humaza|الفيل,fil|قريش,quraysh|الماعون,maun|الكوثر,kawthar|الكافرون,kafirun|النصر,nasr|المسد,masad|الإخلاص,ikhlas|الفلق,falaq|الناس,nas`
  .split('|').map((x) => x.split(','));
const RECITERS = [
  { id: 'ar.alafasy', name: 'مشاري العفاسي', words: ['alafasy', 'afasy', 'mishary', 'mishary alafasy', 'مشاري', 'العفاسي', 'مشاري العفاسي', 'مشاري راشد', 'مشاري راشد العفاسي'] },
  { id: 'ar.abdulbasitmurattal', name: 'عبد الباسط عبد الصمد', words: ['abdul basit', 'abdulbasit', 'abdel basset', 'عبد الباسط', 'عبدالباسط', 'عبد الباسط عبد الصمد'] },
  { id: 'ar.abdullahbasfar', name: 'عبد الله بصفر', words: ['basfar', 'abdullah basfar', 'بصفر', 'عبد الله بصفر'] },
];
const fold = (s) => {
  let x = norm(s);
  if (/[\u0600-\u06FF]/.test(x)) return x.replace(/^ال\s*(?=..)/, '').replace(/ /g, '');
  x = x.replace(/^(aal|al|an|as|ash|ar|at|ad|adh|az|el|il)\s+(?:e |i )?/, '').replace(/ /g, '').replace(/ou|oo/g, 'u').replace(/ee/g, 'i').replace(/ei|ai/g, 'ay').replace(/(.)\1+/g, '$1');
  return x.length > 3 ? x.replace(/h$/, '') : x;
};
const NAMES = SURAHS.flatMap((n, i) => n.map((x) => [fold(x), i + 1]));
const near = (a, b) => { // one letter more, less or different
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
};
export function surahNumber(text) {
  const n = Number(digits(text).trim());
  if (n) return Number.isInteger(n) && n > 0 && n <= 114 ? n : null;
  const f = fold(text), forms = [f, f.replace(/^[ae]l(?=...)/, '')];
  for (const x of forms) { const hit = NAMES.find(([k]) => k === x); if (hit) return hit[1]; }
  for (const x of forms) { const hits = new Set(x.length > 4 ? NAMES.filter(([k]) => k.length > 3 && near(k, x)).map(([, i]) => i) : []); if (hits.size === 1) return [...hits][0]; }
  return null;
}
function askSurah(q) {
  const m = /^(?:(?:the |holy |القران |قران |quran )*)(?:sura|surah|surat|sourat|soorat|surit|سوره|سورت)\s+(.+)$/.exec(norm(q));
  if (!m) return null;
  const [, name, by] = /^(.+?)\s+(?:recited by|by|with|بصوت|للشيخ|للقاري|الشيخ|قراءه|تلاوه)\s+(?:sheikh |shaikh |الشيخ |القاري )?(.+)$/.exec(m[1]) ?? [null, m[1], null];
  return { kind: 'surah', n: surahNumber(name), by };
}
function surah({ n, by }) {
  const r = by ? RECITERS.find((x) => x.words.some((w) => norm(w) === by)) : RECITERS[0];
  if (!n || !r) return [];
  return [{ source: 'quran', title: `سورة ${SURAHS[n - 1][0]}`, artist: r.name, duration: 0, page: `https://alquran.cloud/surah/${n}`, license: null, art: null, quran: true, url: `https://cdn.islamic.network/quran/audio-surah/128/${r.id}/${n}.mp3` }];
}

// ---------- podcasts ----------
const NEW = '(?:latest|newest|last|new|most recent|recent)';
const EPISODE = '(?:episode|ep)';
function askPodcast(q) {
  const s = digits(q).trim().replace(/\s+/g, ' '), said = /\bpodcasts?\b|بودكاست/i.test(s);
  const show = (x) => x.replace(/\bpodcasts?\b|بودكاست/gi, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:called|named|اسمه)\s+/i, '');
  const out = (name, ep = {}) => (show(name) ? { kind: 'podcast', show: show(name), n: null, about: null, ...ep } : null);
  let m = new RegExp(`^(?:the )?${NEW} ${EPISODE}(?: (?:of|from|by|for))? (.+)$`, 'i').exec(s) ?? new RegExp(`^(.+?)(?:'s)? ${NEW} ${EPISODE}$`, 'i').exec(s);
  if (m) return out(m[1]);
  m = /^(?:آخر|اخر|أخر|احدث|أحدث) حلق[ةه](?: (?:من|في|بتاع[ةه]|بتاعت|ل))? (.+)$/.exec(s);
  if (m) return out(m[1]);
  m = new RegExp(`^(?:the )?${EPISODE} (?:number |no\\.? ?|#)?(\\d+) (?:of|from) (.+)$`, 'i').exec(s) ?? /^(?:ال)?حلق[ةه] (?:رقم )?(\d+) (?:من|في|بتاع[ةه]) (.+)$/.exec(s);
  if (m) return out(m[2], { n: Number(m[1]) });
  if (!said) return null;
  m = new RegExp(`^(.+?) ${EPISODE} (?:number |no\\.? ?|#)?(\\d+)$`, 'i').exec(s) ?? /^(.+?) (?:ال)?حلق[ةه] (?:رقم )?(\d+)$/.exec(s);
  if (m) return out(m[1], { n: Number(m[2]) });
  m = new RegExp(`^(?:the )?${EPISODE} (?:about |on |with |called )?(.+?) (?:of|from) (.+)$`, 'i').exec(s) ?? /^(?:ال)?حلق[ةه] (?:عن |مع )?(.+?) (?:من|في) (.+)$/.exec(s);
  if (m) return out(m[2], { about: m[1] });
  m = new RegExp(`^(.+?) ${EPISODE} (?:about |on |with |called )?(.+)$`, 'i').exec(s) ?? /^(.+?) (?:ال)?حلق[ةه] (?:عن |مع )?(.+)$/.exec(s);
  if (m) return out(m[1], { about: m[2] });
  return out(s);
}
const found = new Map();
/** The show with this name, or null. A show that only mentions the words is not taken. */
export function bestShow(name, list) {
  const want = norm(name).replace(/^the /, '');
  const s = list.filter((x) => http(x?.feedUrl) && x.collectionName).map((x) => {
    const t = norm(x.collectionName).replace(/^the /, '').replace(/ podcast$/, ''), own = tokens(t);
    const fit = t === want ? 3 : t.startsWith(`${want} `) && want.length > 3 ? 2 : coverage(want, t) >= 0.9 && coverage(own, want) >= 0.5 ? 1 : 0;
    return { x, fit };
  }).filter((r) => r.fit).sort((a, b) => b.fit - a.fit);
  return s[0]?.x ?? null;
}
export async function findShow(name, o) {
  const key = norm(name);
  if (found.has(key)) return found.get(key);
  const lists = await Promise.allSettled(['US', 'SA'].map((country) => polite('apple', `https://itunes.apple.com/search?${new URLSearchParams({ media: 'podcast', entity: 'podcast', limit: '15', country, term: name })}`, { ...o, timeoutMs: 2500 })));
  if (lists.every((x) => x.status === 'rejected')) throw lists[0].reason;
  const hit = bestShow(name, lists.flatMap((x) => x.value?.results ?? []));
  if (hit) { found.set(key, hit); if (found.size > 200) found.delete(found.keys().next().value); }
  return hit;
}
/** The start of a feed. Feeds of old shows are huge and the new episodes are at the top. */
async function readStart(res, max, ms) {
  const parts = []; let n = 0;
  const timer = setTimeout(() => res.destroy(new Error('feed is too slow')), ms);
  try { for await (const c of res) { parts.push(c); n += c.length; if (n >= max) break; } } finally { clearTimeout(timer); res.destroy(); }
  return Buffer.concat(parts).toString('utf8');
}
export function episodes(xml) {
  return xml.split(/<item[\s>]/).slice(1).filter((x) => x.includes('</item>')).map((x) => {
    const i = x.slice(0, x.indexOf('</item>'));
    const tag = (n) => { const a = i.indexOf(`<${n}`); if (a < 0) return ''; const b = i.indexOf('>', a), c = i.indexOf(`</${n}>`, b); return b < 0 || c < 0 || i[b - 1] === '/' ? '' : plain(i.slice(b + 1, c)); };
    const attr = (n, k) => { const e = new RegExp(`<${n}\\s[^>]*>`).exec(i)?.[0]; return plain(new RegExp(`\\s${k}\\s*=\\s*["']([^"']*)["']`).exec(e ?? '')?.[1]); };
    const url = http(attr('enclosure', 'url')), type = attr('enclosure', 'type');
    return { title: tag('title').slice(0, 200), url, audio: /^audio\//i.test(type) || (!/^video\//i.test(type) && /\.(mp3|m4a|ogg|opus|aac)(\?|$)/i.test(url ?? '')), at: Date.parse(tag('pubDate')) || 0, n: Number(tag('itunes:episode')) || null, kind: tag('itunes:episodeType'), duration: parseTime(tag('itunes:duration')) ?? 0, page: http(tag('link')), art: http(attr('itunes:image', 'href')) };
  }).filter((e) => e.url && e.audio && e.title);
}
export function pickEpisode(list, { n, about }) {
  const all = [...list].sort((a, b) => b.at - a.at), full = all.filter((e) => !/trailer|bonus/i.test(e.kind)), byDate = full.length ? full : all;
  if (n) return byDate.find((e) => e.n === n) ?? byDate.find((e) => new RegExp(`(?:^|#|\\bep(?:isode)?\\.? ?|حلق[ةه] ?)0*${n}(?!\\d)`, 'i').test(digits(e.title))) ?? null;
  if (about) return byDate.find((e) => coverage(about, e.title) >= 0.85) ?? null;
  return byDate[0] ?? null;
}
async function podcast(p, { open, ...o }) { return episodeOf(await findShow(p.show, o), p, open); }
async function episodeOf(show, p, open, near = false) {
  if (!show) return [];
  const { res } = await open(show.feedUrl, { timeoutMs: 5000, redirects: 6 });
  const list = episodes(await readStart(res, p.n || p.about ? 15e6 : 2e6, 8000));
  const e = pickEpisode(list, p) ?? (near ? pickEpisode(list, {}) : null);
  return e ? [{ source: 'podcast', title: e.title, artist: plain(show.collectionName).slice(0, 100), duration: e.duration, page: e.page ?? http(show.collectionViewUrl), license: null, art: e.art, url: e.url }] : [];
}
/** Not found exactly: the newest episode of that show, or the show that Apple's search puts first. */
export async function nearPodcast(p, { open, ...o }) {
  let show = await findShow(p.show, o).catch(() => null);
  if (!show) {
    const r = await polite('apple', `https://itunes.apple.com/search?${new URLSearchParams({ media: 'podcast', entity: 'podcast', limit: '15', country: 'US', term: p.show })}`, { ...o, timeoutMs: 2500 });
    show = (r?.results ?? []).find((x) => http(x?.feedUrl) && x.collectionName);
  }
  return episodeOf(show, p, open, true);
}

// ---------- audiobooks ----------
function askBook(q) {
  const s = digits(q).trim();
  if (!/\baudio ?books?\b|\blibrivox\b|كتاب (?:ال)?(?:صوتي|مسموع)|الكتاب الصوتي/i.test(s)) return null;
  const n = Number(/(?:\bchapter|\bpart|(?:ال)?فصل)\s*(?:رقم )?(\d+)/i.exec(s)?.[1]) || 1;
  const t = s.replace(/(?:\bchapter|\bpart|(?:ال)?فصل)\s*(?:رقم )?\d+(?:\s+(?:of|from|من))?/i, ' ').replace(/\b(?:the )?audio ?books?\b|\b(?:from |on )?librivox\b|كتاب (?:ال)?(?:صوتي|مسموع)|الكتاب الصوتي/gi, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:of|called)\s+/i, '');
  const [, title, by] = /^(.+?) by (.+)$/i.exec(t) ?? [null, t, null];
  return title ? { kind: 'book', title, by, n } : null;
}
async function book({ title, by, n }, { open: _open, ...o }) {
  const L = 'https://librivox.org/api/feed/audiobooks?format=json', bareTitle = title.replace(/^(?:the|a|an)\s+/i, '');
  const list = (await api(`${L}&limit=20&title=${encodeURIComponent(`^${bareTitle}`)}`, { ...o, timeoutMs: 5000 }).catch((e) => { if (e.status === 404) return {}; throw e; })).books;
  const author = (b) => [b.authors ?? []].flat().map((a) => `${a.first_name} ${a.last_name}`.trim()).join(', ');
  const want = norm(bareTitle);
  const hit = (Array.isArray(list) ? list : []).filter((b) => norm(String(b.title).replace(/\s*\([^)]*\)\s*$/, '').replace(/^(?:the|a|an)\s+/i, '')) === want && Number(b.num_sections) > 0 && (!by || coverage(by, author(b)) >= 0.85))[0];
  if (!hit) return [];
  const full = (await api(`${L}&extended=1&id=${encodeURIComponent(hit.id)}`, { ...o, timeoutMs: 6000 })).books?.[0];
  return [full?.sections ?? []].flat().sort((a, b) => a.section_number - b.section_number).filter((x) => http(x.listen_url) && Number(x.section_number) >= n).slice(0, 100)
    .map((x) => ({ source: 'librivox', title: plain(x.title).slice(0, 150), artist: plain(hit.title), duration: Number(x.playtime) || 0, page: http(hit.url_librivox), license: 'https://creativecommons.org/publicdomain/mark/1.0/', art: null, url: x.listen_url }));
}

/** Requests that name the kind of thing they want: a surah, a podcast, an audiobook. null for everything else. */
export const special = (q) => (/^https?:/i.test(q) ? null : askSurah(q) ?? askBook(q) ?? askPodcast(q));
export const openSpecial = async (s, o) => ({ surah, podcast, book }[s.kind](s, o));

// ---------- free music ----------
const MUSIC = /music|sonata|symphon|concert|compos|song|piano|orchestr|opera|waltz|nocturne|quartet|anthem|recordings? by/i;
/** Wikimedia Commons: mostly classical music and old recordings. All words must be in the file name. */
export async function commonsSearch(q, o) {
  const words = tokens(q).filter((w) => /^[\p{L}\p{N}]+$/u.test(w)).slice(0, 8);
  if (words.length < 2) return [];
  const p = new URLSearchParams({ action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: '10', gsrsearch: `filetype:audio ${words.map((w) => `intitle:${w}`).join(' ')}`, prop: 'imageinfo', iiprop: 'url|mime|size|extmetadata', iiextmetadatafilter: 'LicenseUrl|LicenseShortName|Artist|Categories' });
  const pages = Object.values((await polite('commons', `https://commons.wikimedia.org/w/api.php?${p}`, o))?.query?.pages ?? {});
  return pages.sort((a, b) => a.index - b.index).map((x) => ({ x, i: x.imageinfo?.[0], m: x.imageinfo?.[0]?.extmetadata ?? {} })).filter(({ x, i, m }) => i && /^(audio\/(?!midi|mid)|application\/ogg)/.test(i.mime) && i.duration >= 60 && m.LicenseShortName?.value && MUSIC.test(m.Categories?.value ?? '')
    && !(ALTERED.test(x.title) && !ALTERED.test(q)) && coverage(q, x.title) >= 0.95 && new URL(i.url).hostname === 'upload.wikimedia.org')
    .map(({ x, i, m }) => ({ source: 'commons', title: plain(x.title.replace(/^File:/, '').replace(/\.\w+$/, '').replace(/_/g, ' ')).slice(0, 150), artist: plain(m.Artist?.value).split(/\s*(?:►|https?:)/)[0].slice(0, 80) || null, duration: Math.round(i.duration), page: http(i.descriptionurl), license: http(m.LicenseUrl?.value) ?? m.LicenseShortName.value, art: null, url: i.url, score: 0.8 }));
}
/** [name, search] for every free music source that is switched on. */
export const songSources = (c) => [['commons', commonsSearch]].filter(([n]) => c[n] !== false);
