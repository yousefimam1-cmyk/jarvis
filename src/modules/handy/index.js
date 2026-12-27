// Small useful answers by voice: weather (Open-Meteo), money (open.er-api.com), sums, and "what can you do?". No keys.
import { P, S, ok, no, QUIET, action, command, limiter } from '../utility/lib.js';
import { getJson } from '../utility/net.js';
import { calc, tidy } from './calc.js';

const SKY = [[0, 'clear', 'صافي'], [2, 'partly cloudy', 'سحاب خفيف'], [3, 'cloudy', 'مغيم'], [48, 'foggy', 'شبورة'], [57, 'drizzling', 'رذاذ'], [67, 'rainy', 'مطر'], [77, 'snowy', 'تلج'], [82, 'rain showers', 'زخات مطر'], [86, 'snow showers', 'تلج'], [99, 'thunderstorms', 'عواصف رعدية']];
const sky = (c) => SKY.find(([n]) => c <= n) ?? SKY.at(-1);
const cache = new Map();                                        // key -> {t, v}: the services are free, so ask them rarely
async function cached(key, ms, load) { const c = cache.get(key); if (c && Date.now() - c.t < ms) return c.v; const v = await load(); cache.set(key, { t: Date.now(), v }); if (cache.size > 100) cache.delete(cache.keys().next().value); return v; }
let limit;
const json = (ctx, url) => getJson(url, { fetchFn: ctx.config.fetchFn ?? fetch, timeout: 5000 });
/** No city said: the one of the bot's own time zone ("Asia/Riyadh"), or config modules.handy.city. */
const home = (ctx) => ctx.config.city ?? (ctx.appConfig?.modules?.assistant?.timezone ?? 'Asia/Riyadh').split('/').pop().replace(/_/g, ' ');

const MONEY = { USD: ['dollar', 'dollars', 'usd', 'buck', 'bucks', 'us dollar', 'دولار'], EUR: ['euro', 'euros', 'eur', 'يورو'], GBP: ['pound sterling', 'british pound', 'british pounds', 'sterling', 'gbp', 'استرليني'], EGP: ['egyptian pound', 'egyptian pounds', 'pound', 'pounds', 'egp', 'le', 'gneh', 'geneh', 'جنيه', 'جنيه مصري'], SAR: ['riyal', 'riyals', 'saudi riyal', 'saudi riyals', 'sar', 'real', 'reals', 'ريال', 'ريال سعودي'], AED: ['dirham', 'dirhams', 'aed', 'درهم'], KWD: ['kuwaiti dinar', 'kuwaiti dinars', 'kwd', 'dinar', 'dinars', 'دينار', 'دينار كويتي'], QAR: ['qatari riyal', 'qatari riyals', 'qar'], TRY: ['lira', 'liras', 'turkish lira', 'try', 'ليره'], JPY: ['yen', 'japanese yen', 'jpy', 'ين'], CNY: ['yuan', 'cny'], INR: ['rupee', 'rupees', 'inr'], CAD: ['canadian dollar', 'canadian dollars', 'cad'], AUD: ['australian dollar', 'australian dollars', 'aud'] };
const SAY = { USD: 'dollars', EUR: 'euros', GBP: 'British pounds', EGP: 'Egyptian pounds', SAR: 'riyals', AED: 'dirhams', KWD: 'Kuwaiti dinars', QAR: 'Qatari riyals', TRY: 'lira', JPY: 'yen', CNY: 'yuan', INR: 'rupees', CAD: 'Canadian dollars', AUD: 'Australian dollars' };
export function currency(s) { const k = String(s ?? '').toLowerCase().replace(/[^\p{L} ]/gu, '').replace(/^(?:the|to|in|ال)\s*/, '').trim(); for (const [c, l] of Object.entries(MONEY)) if (l.includes(k)) return c; return /^[a-z]{3}$/.test(k) ? k.toUpperCase() : null; }

const GROUPS = [
  ['🎮 Games in the call', 'play trivia · guess the song · who am I game · would you rather · word chain · stop the game', '/party'],
  ['📣 Announcer', 'roast Mesho · hype me up · introduce the players · flip a coin · roll a dice · who goes first · random champion · give us a challenge', '/hype'],
  ['🎵 Music and sounds', 'play ... · skip · volume up · play the radio · play sound ...', '/play /music /sound'],
  ['🎙️ Rooms', 'move Mesho to room 2 · bring everyone here · split us in two teams · lock my room', '/room'],
  ['⏲️ Handy', 'set a timer for 10 minutes · remind me in an hour to ... · weather · 100 dollars in riyals · what is 15 percent of 240', '/handy /util'],
  ['🧠 Memory', 'remember that my main is Jinx · what do you remember about me · forget that', '/memory'],
  ['🎬 Stream', 'clip that · record the call · who is live', '/record /alerts'],
];
const SAMPLES = ['play trivia', 'guess the song', 'roast somebody', 'split us in two teams', 'remember that my main is Jinx', 'set a timer for ten minutes', 'clip that', 'give us a challenge', 'play some music', 'what is the weather'];

const handy = (name, desc, props, required, run) => action(`handy.${name}`, desc, props, required, run);
const actions = [
  handy('weather', 'Weather now and today, in any city · الطقس', { city: S('المدينة · city') }, [], async (a, { member }, ctx) => {
    if (!limit(member.id)) return no('استنى شوية.', 'One moment, please.');
    const city = (String(a.city ?? '').replace(/\s*\b(?:today|tonight|now|right now|tomorrow|please|outside)\b|\s*(?:النهارده|دلوقتي)/gi, '').trim() || home(ctx)).slice(0, 60);
    try {
      const g = await cached(`g:${city.toLowerCase()}`, 7 * 86_400_000, async () => (await json(ctx, `https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(city)}`)).results?.[0] ?? null);
      if (!g) return no(`مش لاقي مدينة اسمها ${city}.`, `I cannot find a city called ${city}.`);
      const w = await cached(`w:${g.id}`, 15 * 60_000, () => json(ctx, `https://api.open-meteo.com/v1/forecast?latitude=${g.latitude}&longitude=${g.longitude}&current=temperature_2m,apparent_temperature,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1`));
      const r = Math.round; const t = r(w.current.temperature_2m); const f = r(w.current.apparent_temperature); const [, en, ar] = sky(w.current.weather_code); const hi = r(w.daily.temperature_2m_max[0]); const lo = r(w.daily.temperature_2m_min[0]); const rain = w.daily.precipitation_probability_max?.[0] ?? 0;
      return ok(`🌤️ ${g.name}: ${t}°، ${ar}. النهارده ${lo}° لـ ${hi}°${rain >= 30 ? `، احتمال مطر ${rain}%` : ''}.`, `${g.name}: ${t} degrees and ${en}${Math.abs(f - t) >= 3 ? `, feels like ${f}` : ''}. Today between ${lo} and ${hi}${rain >= 30 ? `, ${rain} percent chance of rain` : ''}.`);
    } catch (e) { ctx.log.info(`weather: ${e.message}`); return no('خدمة الطقس مش بترد دلوقتي.', 'The weather service is not answering right now.'); }
  }),
  handy('convert', 'Convert money at today\'s rate · تحويل عملات', { amount: { type: 'number', description: 'المبلغ · amount', minimum: 0, maximum: 1e12 }, from: S('من · from: dollars, EGP'), to: S('إلى · to: riyals, EUR') }, ['amount', 'from', 'to'], async (a, _w, ctx) => {
    const from = currency(a.from); const to = currency(a.to); if (!from || !to) return no(`مش عارف العملة دي: ${from ? a.to : a.from}`, `I do not know the currency ${from ? a.to : a.from}.`);
    try {
      const r = (await cached('rates', 6 * 3600_000, async () => { const x = await json(ctx, 'https://open.er-api.com/v6/latest/USD'); if (x.result !== 'success') throw new Error('no rates'); return x; })).rates;
      if (!r[from] || !r[to]) return no('مفيش سعر للعملة دي.', `I have no rate for ${r[from] ? to : from}.`);
      const v = a.amount / r[from] * r[to]; const n = tidy(Number(v >= 100 ? v.toFixed(0) : v.toFixed(2))); const line = `${tidy(a.amount)} ${SAY[from] ?? from} is about ${n} ${SAY[to] ?? to}.`;
      return ok(`💱 ${tidy(a.amount)} ${from} = ${n} ${to} تقريبا (Rates By Exchange Rate API)`, line);
    } catch (e) { ctx.log.info(`rates: ${e.message}`); return no('خدمة العملات مش بترد دلوقتي.', 'The currency service is not answering right now.'); }
  }),
  handy('math', 'Quick sums: 12 * 8, 15% of 240, sqrt(81) · حساب سريع', { sum: S('15% of 240'), a: { type: 'number', description: 'first number' }, op: S('what to do', { enum: ['plus', 'minus', 'times', 'over', 'percent'] }), b: { type: 'number', description: 'second number' } }, [], (x) => {
    const sum = x.sum ?? (x.op && x.a !== undefined && x.b !== undefined ? `(${x.a}) ${{ plus: '+', minus: '-', times: '*', over: '/', percent: '/100*' }[x.op]} (${x.b})` : null);
    if (!sum) return no('احسب إيه؟', 'What should I work out?'); if ((x.op === 'over' && x.b === 0) || /\/\s*0+(?![\d.])/.test(sum)) return no('القسمة على صفر؟ لا يا نجم.', 'Dividing by zero? Not on my watch.');
    const v = calc(sum); return v === null ? no('مش فاهم الحسبة دي.', 'I cannot work that one out.') : ok(`🧮 ${tidy(v)}`, `${tidy(v)}.`);
  }),
  handy('commands', 'What can Jarvis do? Three examples and a list · تقدر تعمل إيه؟', {}, [], (_a, { channel, source }) => {
    const l = [...SAMPLES]; const three = [0, 1, 2].map(() => l.splice(Math.floor(Math.random() * l.length), 1)[0]);
    const list = `**What I can do** (say "Jarvis", then:)\n${GROUPS.map(([t, x, c]) => `**${t}** \`${c}\`\n${x}`).join('\n')}\nEverything else: \`/help\``;
    if (source === 'slash') return ok(list, list);
    void Promise.resolve(channel?.send?.({ content: list, allowedMentions: QUIET })).catch(() => {});
    return ok(`مثلا: "${three.join('"، "')}". والباقي في الشات.`, `Quite a lot. Try: ${three.slice(0, 2).join(', ')}, or ${three[2]}. The full list is in the chat.`);
  }),
];
export default {
  name: 'handy',
  permissions: [P.SendMessages],
  defaults: { city: null },
  actions,
  commands: [command('handy', 'طقس وعملات وحساب · Weather, money, sums, what can you do', 'everyone', actions)],
  async init() { limit = limiter(6, 60_000); cache.clear(); },
};
