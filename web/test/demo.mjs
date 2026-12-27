// Runs the page with invented songs, no Discord and no keys: node web/test/demo.mjs [port]. Prints a login link; never use it on a public address.
import { createTestBot } from '../../src/core/testkit.js';
import mod, { deps, linkFor } from '../../src/modules/webplayer/index.js';

const T = [['ليالي المعادي', 'فرقة الكورنيش'], ['Sokkar Zyada', 'Nour & The Tram'], ['قهوة على البحر', 'سلمى فؤاد'], ['Metro El Sa3a 6', 'Khaled Beats'], ['فين أيامنا', 'عم حسن'], ['Orange Sky', 'The Nile Boys'], ['يا طالع الجبل بدري والطريق طويل أوي على رجليا', 'فرقة الكورنيش مع سلمى فؤاد']];
const song = (i) => ({ source: 'library', id: i, title: T[i % T.length][0] + (i >= T.length ? ` ${i}` : ''), artist: T[i % T.length][1], duration: 150 + (i * 37) % 160 });
const rows = Array.from({ length: Number(process.env.SONGS ?? 2000) }, (_, i) => ({ r: song(i) }));
const p = { current: null, queue: [], paused: false, volume: 60, loop: 'off', nowTitle: null, channelId: null, t: 0, position() { return this.current ? (this.paused ? 41 : (Date.now() - this.t) / 1000) : 0; } };
export async function demo({ port = 0, key = null, fetchFn } = {}) {
  let bot; const ch = () => bot.bus.emit('music.state', { guildId: bot.guild.id }), R = (say_ar) => ({ ok: true, say_ar, say_en: say_ar });
  const wishes = [{ id: 1, text: 'أغنية فرح أخويا', votes: 5 }, { id: 2, text: 'Tram El Raml', votes: 2 }];
  const lib = { rows: () => rows, search: (_g, q) => rows.map((x) => x.r).filter((r) => `${r.title} ${r.artist}`.toLowerCase().includes(q.toLowerCase())), playlists: () => [{ name: 'سهرة الجمعة', shared: true, count: 24 }, { name: 'لعب', shared: false, count: 11 }], requests: () => wishes, vote: (id) => { const w = wishes.find((x) => x.id === id); if (w) w.votes++; return Boolean(w); } };
  deps.music = async () => ({ playerOf: () => p, libraryOf: () => lib, stationList: () => ['نجوم إف إم', 'إذاعة القرآن الكريم', 'راديو مصر'].map((title) => ({ title, live: true })) });
  if (fetchFn) deps.fetchFn = fetchFn;
  const start = (s) => { p.current = { ...s, by: 'Slade' }; p.t = Date.now(); p.paused = false; p.channelId = bot.room.id; ch(); };
  const a = (name, run, properties = {}) => ({ name: `music.${name}`, description: name, level: 'everyone', danger: 'none', args: { type: 'object', properties }, run });
  const s = { type: 'string' };
  const actions = [a('play', ({ query, next }) => { const x = lib.search(0, query.split(' ').slice(-1)[0])[0] ?? song(1); if (p.current) { p.queue[next ? 'unshift' : 'push']({ ...x, by: 'Slade' }); ch(); return R(`${x.title} في القايمة.`); } start(x); return R(`شغلت ${x.title}`); }, { query: s, next: { type: 'boolean' } }),
    a('pause', () => { p.paused = true; ch(); return R('وقفتها مؤقتا.'); }), a('resume', () => { p.paused = false; ch(); return R('كملنا.'); }), a('skip', () => { const x = p.queue.shift(); if (x) start(x); else { p.current = null; ch(); } return R('عديتها.'); }), a('volume', ({ percent }) => { p.volume = percent; ch(); return R(`الصوت بقى ${percent}%.`); }, { percent: { type: 'integer' } }), a('search', () => ({ ...R(''), tracks: [] }), { query: s }), a('request', ({ song: q }) => { wishes.push({ id: 9, text: q, votes: 1 }); return R('كتبتها في الطلبات.'); }, { song: s })];
  bot = await createTestBot({ modules: [mod, { name: 'music', commands: [], actions }], config: { modules: { webplayer: { port, allow_localhost: true } } }, env: key ? { YOUTUBE_API_KEY: key } : {} });
  start(song(2)); p.queue = Array.from({ length: 80 }, (_, i) => ({ ...song(i + 3), by: ['Slade', 'Mesho', 'Bob'][i % 3] })); ch();
  return { bot, p, link: () => linkFor(bot.ctx, bot.owner), ch };
}
if (process.argv[1]?.endsWith('demo.mjs')) { const d = await demo({ port: Number(process.argv[2] ?? 8788) }); console.log(d.link()); }
