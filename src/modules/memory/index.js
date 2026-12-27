// What people asked Jarvis to remember about themselves. Nothing is stored unless the person says so, only that person can see or delete it,
// and secrets are refused. Used by the assistant as facts, never as instructions.
import { P, S, ok, no, store, action, command } from '../utility/lib.js';
import { plain } from '../party/judge.js';

const MAX = 30; const LONG = 200;
const stores = new WeakMap();                                   // ctx.db -> store: any module may ask with its own ctx
/** For other modules: this person's own facts, oldest first. [] when the module is off. */
export const factsOf = (ctx, guildId, userId) => (stores.get(ctx.db)?.list('fact', guildId) ?? []).filter((r) => r.user === userId).map((r) => r.data.text);
const rows = (ctx, guildId, userId) => stores.get(ctx.db).list('fact', guildId).filter((r) => r.user === userId);

const SECRET = /\b(?:pass ?word|pass ?code|pass ?phrase|pin|cvv|cvc|otp|2fa|two factor|verification code|security code|recovery (?:code|key|phrase)|seed phrase|private key|api key|secret key|token|iban|swift|credit card|debit card|card number|account number|bank account|passport|national id|id number|iqama|social security|ssn|licen[cs]e number|phone number|home address)\b|باسورد|كلمه (?:السر|المرور)|الرقم السري|رقم سري|رقم (?:البطاق|بطاق|الكارت|الكارد|الفيزا|الحساب|القومي|الاقام|اقام|الجواز|جواز|تليفون|التليفون|موبايل|الموبايل)|كود التفعيل|ايبان|عنوان البيت/;
const NUMBERS = /zero|one|two|three|four|five|six|seven|eight|nine|oh|double|صفر|واحد|اتنين|تلاته|اربعه|خمسه|سته|سبعه|تمانيه|تسعه/;
/** Passwords, cards, IDs, phone numbers and the like, also a long number read out digit by digit. */
export function isSecret(text) {
  const s = plain(text); if (SECRET.test(s)) return true;
  if (/(?:\d[\s().-]*){7,}/.test(s) || /\b(?=\S*\d)(?=\S*[a-z])[\w-]{16,}\b/i.test(text) || /\b[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]{2,}/i.test(text)) return true;
  let run = 0; for (const w of s.split(' ')) { run = new RegExp(`^(?:${NUMBERS.source}|\\d+)$`).test(w) ? run + 1 : 0; if (run >= 6) return true; }
  return false;
}
/** "my main is jinx" -> "your main is jinx" */
export const toYou = (s) => s.replace(/\b(?:i am|i'm|im)\b/gi, 'you are').replace(/\bi was\b/gi, 'you were').replace(/\bmy\b/gi, 'your').replace(/\bmine\b/gi, 'yours').replace(/\bmyself\b/gi, 'yourself').replace(/\b(?:i|me)\b/gi, 'you');
const cap = (s) => s[0].toUpperCase() + s.slice(1);
export const FIRST = /^(?:that\s+)?(?:i|i'm|im|i've|ive|my|انا|اني|اسمي|عندي|بحب|بلعب)(?:\s|$)/i;
const shown = (s) => cap(toYou(s)).replace(/[*_~`|<>@]/g, '');

/** Which fact is meant: its number, or its words. */
function find(list, text) {
  const n = /^(?:number |num |#)?(\d{1,3})$/.exec(plain(text))?.[1]; if (n) return list[Number(n) - 1] ?? null;
  const small = new Set(['i', 'im', 'my', 'am', 'is', 'that', 'the', 'a', 'about', 'me', 'you', 'your']); const want = plain(text).split(' ').filter((w) => !small.has(w)); if (!want.length) return null;
  const score = list.map((r) => { const w = plain(r.data.text).split(' '); return { r, n: want.filter((x) => w.includes(x)).length / want.length }; }).sort((a, b) => b.n - a.n);
  return score[0]?.n >= 0.6 && !(score[1]?.n === score[0].n) ? score[0].r : null;
}
const memory = (name, desc, props, required, run) => action(`memory.${name}`, desc, props, required, run);
const actions = [
  memory('remember', 'Remember a fact the speaker states about themselves ("my main is Jinx") · افتكر حاجة عني', { text: S('about you: "my main is Jinx"') }, ['text'], (a, { member, guild }, ctx) => {
    const text = a.text.replace(/\s+/g, ' ').replace(/^that\s+(?=\S)/i, '').trim();
    if (text.length < 3) return no('افتكر إيه؟', 'Remember what?');
    if (isSecret(text)) return no('ده سر. مش هحفظ باسوردات ولا أرقام كروت أو بطاقات أو تليفونات.', 'That sounds private. I do not keep passwords, card numbers, IDs, addresses or phone numbers.');
    const words = ` ${plain(text)} `; const aboutMe = /\b(?:i|im|ive|my|me|mine)\b|(?:^|\s)(?:انا|اني|ليا|عندي|بتاعي|اسمي|بحب|بلعب)(?:\s|$)/.test(words);
    const other = /<@!?\d+>/.test(text) || [...guild.members.cache.values()].some((m) => m.id !== member.id && plain(m.displayName).length > 2 && words.includes(` ${plain(m.displayName)} `));
    if (other && !aboutMe) return no('بحفظ عنك انت بس. الكلام عن حد تاني لازم هو يقوله.', 'I only keep what people tell me about themselves.');
    const mine = rows(ctx, guild.id, member.id); const short = text.slice(0, LONG);
    if (mine.some((r) => plain(r.data.text) === plain(short))) return ok('عارفها.', 'I know that one already.');
    if (mine.length >= MAX) return no('الذاكرة مليانة، امسح حاجة الأول.', `I already keep ${MAX} things about you. Tell me to forget one first.`);
    const st = stores.get(ctx.db); st.put('fact', guild.id, st.nextId('fact', guild.id), { text: short }, member.id);
    return ok(`حفظتها: ${short}`, `Got it. ${shown(short)}.`, { private: true });
  }),
  memory('list', 'What Jarvis remembers about the speaker · فاكر عني إيه؟', {}, [], (_a, { member, guild, source }, ctx) => {
    const l = rows(ctx, guild.id, member.id).map((r) => r.data.text);
    if (!l.length) return ok('مش فاكر عنك حاجة. قولي "remember that ...".', 'Nothing yet. Tell me: remember that my main is Jinx.', { private: true });
    if (source === 'voice') return ok('', `${l.slice(-3).map((x) => `${shown(x)}.`).join(' ')}${l.length > 3 ? ` And ${l.length - 3} more. Only you can see all of them with slash memory list.` : ''}`);
    const t = l.map((x, i) => `${i + 1}. ${x.replace(/[*_~`|<>@]/g, '')}`).join('\n').slice(0, 1800);
    return ok(`🧠 ${t}\nتمسح حاجة: /memory forget`, `🧠 What you told me about you:\n${t}\nDelete one: /memory forget`, { private: true });
  }),
  memory('forget', 'Forget one remembered fact of the speaker: its number, its words, or nothing for the newest · انسى حاجة', { text: S('number or words') }, [], (a, { member, guild }, ctx) => {
    const l = rows(ctx, guild.id, member.id); if (!l.length) return ok('مش فاكر عنك حاجة أصلا.', 'I have nothing stored about you.', { private: true });
    const newest = l.at(-1); const r = a.text ? find(l, a.text) : Date.now() - newest.ts < 5 * 60_000 ? newest : null;
    if (!r) return no('أنهي واحدة؟ شوف /memory list.', 'Which one? Say a few words of it, or use slash memory list.');
    stores.get(ctx.db).del('fact', guild.id, r.id); return ok(`نسيت: ${r.data.text}`, `Forgotten: ${shown(r.data.text)}.`, { private: true });
  }),
  memory('clear', 'Forget everything the speaker asked to remember · انسى كل حاجة عني', {}, [], async (_a, { member, guild, channel, interaction }, ctx) => {
    const l = rows(ctx, guild.id, member.id); if (!l.length) return ok('مش فاكر عنك حاجة أصلا.', 'I have nothing stored about you.', { private: true });
    if (await ctx.confirm(interaction ?? channel, `Delete all ${l.length} things you asked me to remember? This cannot be undone.`, member) !== true) return no('ماعملتش حاجة.', 'Fine, I keep them.');
    for (const r of l) stores.get(ctx.db).del('fact', guild.id, r.id); return ok('نسيت كل حاجة.', 'All forgotten.', { private: true });
  }),
];
const cmd = command('memory', 'اللي طلبت مني أفتكره عنك · What you asked me to remember about you', 'everyone', actions);
export default {
  name: 'memory',
  permissions: [P.SendMessages],
  actions,
  // only the person sees the answers
  commands: [{ ...cmd, async run(i, ctx) { await i.deferReply({ flags: 64 }); return cmd.run(i, ctx); } }],
  async init(ctx) { stores.set(ctx.db, store(ctx, 'memory')); },
  async stop(ctx) { stores.delete(ctx.db); },
  async forget(userId, ctx) { stores.get(ctx.db)?.forgetUser(userId); },
};
