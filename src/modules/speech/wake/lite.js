// "Jarvis" out loud on a 1 GB server, with no Python: a small local wake word here, speech to text in the cloud (stt.js, Groq),
// and spoken answers only from lines rendered beforehand (prerendered.js). Same shape as worker.js, so the speech module does not care which it has.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { NAME_ONLY } from '../stt.js';
import { createPrerendered } from '../prerendered.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const KWS = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01';
export const MODEL_FILES = ['encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx', 'decoder-epoch-12-avg-2-chunk-16-left-64.onnx', 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx', 'tokens.txt'];
// [name, pieces of the word as the model spells it]. The last three are how it hears the Arabic "جارفيس".
export const KEYWORDS = [['JARVIS', '▁JA R VI S'], ['JAFFEES', '▁JA FF E ES'], ['JAR FEES', '▁JA R ▁FE ES'], ['JAR VIS', '▁JA R ▁VI S']];

// How the model writes the name when it is said the Egyptian way, with a hard G, or with another accent. Found by letting
// it write down such speech: these doubled the hits (43 -> 86 of 120) with no false alarm in 60 everyday sentences.
export const HEARD_AS = ("JERVIS JEVIS JAVIS JARVES JARVEZ JARVICE JARFIS JARFEES JOFFIECE JAFFIECE JEFFIECE JOFFIS JOFFI'S JARPHYS JARPHY'S JALAPHYS JAVAVICE JAVABEES "
  + "GARVIS GARVICE GALVIS GAVICE GALLAVICE GARFIS GARFIECE GOFFEES GUFFIECE GOPHE'S GOLAPHYS CHARVIS CHARFIECE CHARFY'S CHAFFIS SHALLAVICE SHAFIES SHARVIS JAFFACE JAPFACE JOBIECE CHARBES").split(' ')
  // said with a soft J and an open R the model writes everyday words. Waking too often is better here than missing the name.
  .concat('YARD OF THIS', 'DART OF THIS', 'SORT OF THIS', 'OUT OF THIS', 'JAW THIS', 'DAUGHTERVIE', 'SORT OF US', 'OUT OF US', 'THOUGHT OF US', 'THAT OF US');
// Every likely mix of the sounds in the name: how it starts (a soft J is heard as D, Y, TH, S or nothing), the open vowel, and how it ends.
const mix = (...parts) => parts.reduce((all, p) => all.flatMap((x) => p.split(' ').map((y) => x + y.replaceAll('_', ' ').replace('-', ''))), ['']);
export const SOUNDS_LIKE = [
  ...mix('J D G CH SH Y TH S T H', 'AR OR ER A', 'VIS VES VICE VEES VOUS VAS VITH FIS FICE FEES FUS BIS BUS BITH'),
  ...mix('AR OR', 'VIS VES VICE VOUS'),
  ...mix('JAR YARD DART DARK SORT SHORT OUT THOUGHT THAT DOOR YOUR FOR FOUR START PART HEART HARD OUR JAW', '_OF_', 'THIS US HIS THESE'),
  ...mix('JAR YOUR DOOR FOR OUR DAR JAW', '_', 'THIS VICE FACE FEES'),
];
// Too close to office, gave us, harvest, for this and the Arabic "ya b...": these woke him in everyday talk.
const NEVER = /^(?:GAVES|ARVICE|HARVES|FORTHIS|SAVES|SAVAS|HAVAS|DAVES|YAVES|HAR[VB].*|FOR(?:FEES|FACE)|YOUR(?:FACE|FEES)|YABI.*|YORBI.*)$/;
// Also heard in everyday talk, but they do catch the name: a smaller push and a stricter limit.
const CAREFUL = new Set('HAFICE SORTOFHIS TORVICE SORVIS DAVIS YOURVICE YAVAS HERBIS GERVAS HERVICE OUROFUS YABUS HEARTOFHIS DARTOFUS OUTOFHIS YORFUS HEARTOFTHIS TORVIS HERVIS'.split(' '));
/** Extra score and limit of one keyword; undefined means the general ones. */
const strict = (name, phrase) => (name === 'ARVIS' ? [1.5, 0.25] : CAREFUL.has(name) ? [1.5, 0.15] : phrase ? [2, 0.15] : []);

/** A word in the pieces of the model, longest first; null when it has none for a letter. */
export function spell(word, tokens) {
  let s = '▁' + word.replaceAll(' ', '▁'); const out = [];
  while (s) { let n = s.length; while (n && !tokens.has(s.slice(0, n))) n--; if (!n) return null; out.push(s.slice(0, n)); s = s.slice(n); }
  return out.join(' ');
}
export function allKeywords(dir) {
  let tokens; try { tokens = new Set(fs.readFileSync(path.join(dir, 'tokens.txt'), 'utf8').split('\n').map((l) => l.split(' ')[0])); } catch { return KEYWORDS; }
  const have = new Set(KEYWORDS.map((k) => k[1])), out = [...KEYWORDS];
  const real = HEARD_AS.length;
  [...HEARD_AS, ...SOUNDS_LIKE].forEach((w, i) => {
    const p = spell(w, tokens), name = w.replace(/[^A-Z]/g, ''); if (!p || have.has(p) || (i >= real && NEVER.test(name))) return;
    have.add(p); out.push([name, p, ...strict(name, i < real && w.includes(' '))]);
  });
  return out;
}

const FILLER = /^\u2581(?:A|AN|AH|OH|I|HEY|YEAH|YES|THE|UM|UH|HI|OK|OKAY|SO|AND|YOU|KNOW|NOW)$/;
/** Pieces the model wrote for "Jarvis" -> a keyword, or null when it is too short or too long to be safe. */
export function toKeyword(pieces) {
  const p = [...(pieces ?? [])].map((x) => x.replace(/^ /, '\u2581')); while (p.length && FILLER.test(p[0]) && (p[1] ?? '').startsWith('\u2581')) p.shift();
  const s = p.join(' '), letters = s.replace(/[^A-Z]/g, '').length, words = (s.match(/\u2581/g) ?? []).length;
  return p.length >= 2 && letters >= 5 && letters <= 14 && words >= 1 && words <= 3 ? s : null;
}

export const modelDir = (dataDir) => [process.env.JARVIS_WAKE_DIR, path.join(ROOT, 'models-wake'), path.join(dataDir, 'models', KWS)]
  .filter(Boolean).find((d) => MODEL_FILES.every((f) => fs.existsSync(path.join(d, f)))) ?? null;
export const installed = () => { try { createRequire(import.meta.url).resolve('sherpa-onnx-node'); return true; } catch { return false; } };

export function createWakeLite({ dataDir, config, log, onWake, spawn = (data) => new Worker(new URL('./thread.js', import.meta.url), { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 32 } }), find = modelDir, lines = createPrerendered() }) {
  let thread = null; let up = null; let backlog = 0;
  const gens = new Map();                                   // key -> generation, raised at every reset so a late answer is ignored
  const gone = () => { thread = null; up = null; backlog = 0; api.features = {}; api.running = false; };

  let learned = [], ids = 0; const asked = new Map();
  const ask = async (op, pcm) => { await start(); return new Promise((resolve, reject) => { const id = ++ids, t = setTimeout(() => { asked.delete(id); reject(new Error('the wake word engine did not answer')); }, 15_000); const end = (f) => (x) => { clearTimeout(t); f(x); }; asked.set(id, { resolve: end(resolve), reject: end(reject) }); thread.postMessage({ op, id, pcm: new Uint8Array(pcm) }); }); };
  function start() {
    if (up) return up;
    const dir = find(dataDir);
    if (!dir) return Promise.reject(new Error('the wake word files are missing'));
    up = new Promise((resolve, reject) => {
      let t; try { t = spawn({ dir, keywords: [...new Map([...(config.wake_keywords ?? allKeywords(dir)), ...learned.map((x) => [`MINE_${x.replace(/[^A-Z]/g, "")}`, x, 3, 0.06])].map((k) => [k[1], k])).values()], score: config.wake_score ?? 3.5, threshold: config.wake_threshold ?? 0.03 }); } catch (e) { gone(); reject(e); return; }
      thread = t;
      t.on('message', (m) => {
        if (m.ev === 'ready') { t.unref?.(); api.running = true; api.features = { wake: true, stt: null, tts: null }; resolve(api.features); }
        else if (m.ev === 'answer') { const w = asked.get(m.id); asked.delete(m.id); if (m.error) w?.reject(new Error(m.error)); else w?.resolve(m.value); }
      else if (m.ev === 'done') backlog = Math.max(0, backlog - 1);
        else if (m.ev === 'wake' && m.gen === (gens.get(m.key) ?? 0)) onWake?.(m.key, m.at);
      });
      t.on('error', (e) => { log.warn(`wake word: ${e.message}`); if (thread === t) gone(); reject(e); });
      t.on('exit', () => { if (thread === t) gone(); reject(new Error('the wake word engine stopped')); });
    });
    return up;
  }

  const api = {
    lite: true, running: false, features: {}, start,
    feed(key, pcm) {
      if (!thread || backlog > 100) return;                  // far behind: drop sound rather than fill the memory
      backlog++;
      const copy = new Uint8Array(pcm);                      // our own copy, moved to the thread
      thread.postMessage({ op: 'feed', key, gen: gens.get(key) ?? 0, pcm: copy }, [copy.buffer]);
    },
    /** Ways of saying the name that people taught (/teach). A running engine starts again with them. */
    async teach(list) { learned = [...list]; if (!thread) return; const t = thread; gone(); await t.terminate?.(); await start(); },
    write: (pcm) => ask('learn', pcm), hears: (pcm) => ask('test', pcm),
    reset(key) { gens.set(key, (gens.get(key) ?? 0) + 1); thread?.postMessage({ op: 'reset', key }); },
    async stt() { throw new Error('there is no local speech to text on the small server'); },
    async tts() { throw new Error('there is no local voice on the small server'); },
    /** A sentence rendered beforehand (prerendered.js): {pcm, partial} or null. */
    make: (text) => lines.make(text),
    stop() { const t = thread; gone(); void t?.terminate?.(); },
  };
  return api;
}

export const PROMPT = 'Jarvis, play Playboy Carti. يا جارفيس شغل أغنية. skip, pause, resume, stop, volume up. وطي الصوت، علي الصوت، اللي بعدها، وقف. move Mesho to room 2, mute, GG, clutch, lobby, rank, Valorant, Minecraft, Roblox.';

/** The words Whisper should expect, at most ~800 characters (it reads no more). */
export async function sttPrompt(load = () => import('../../assistant/prompt.js')) {
  try {
    const text = (await load()).WHISPER_PROMPT;
    if (typeof text === 'string' && text.trim()) return text.slice(0, 800);
  } catch { /* no glossary: the short built-in one */ }
  return PROMPT;
}

/**
 * Turns the speech module's settings into the small-server ones and returns the engine that replaces the Python worker.
 * The owner adding GROQ_API_KEY switches cloud speech to text on; "cloud_audio": false in config.json keeps it off.
 */
export function useWakeLite(ctx, { dataDir, onWake, ...more }) {
  const c = ctx.config;
  c.stt = 'groq'; c.stt_fallback = null;
  c.cloud_audio = ctx.appConfig?.modules?.speech?.cloud_audio !== false;
  c.max_seconds = Math.min(c.max_seconds, 8);
  c.cache_mb = Math.min(c.cache_mb, 50);
  // English song names are said inside Arabic sentences: unless stt_language is set, Groq detects the language. The hint words
  // come from the assistant's glossary when it has one.
  const language = c.stt_language ?? 'auto';
  const send = c.fetchFn ?? fetch;
  let hint = null;
  sttPrompt(more.glossary).then((h) => { hint ??= h; }, () => {}); // loaded now, not at the first sentence
  c.fetchFn = async (url, init) => {
    if (String(url).includes('/audio/transcriptions') && init?.body?.set) {
      if (language === 'auto') init.body.delete('language'); else init.body.set('language', language);
      if (init.body.get('prompt') === NAME_ONLY) return send(url, init);
      hint ??= await sttPrompt(more.glossary);
      const live = await import('../../assistant/autocorrect.js').then((m) => m.liveHint(), () => ''); // the words most likely right now
      init.body.set('prompt', live || hint);
    }
    return send(url, init);
  };
  return createWakeLite({ dataDir, config: c, log: ctx.log, onWake, ...more });
}

/** When there is no prepared line, the answer is written in the room's chat so the speaker still sees it. */
export async function writeReply(ctx, reply) {
  const channel = ctx.client.guilds.cache.get(reply.guildId)?.channels.cache.get(reply.channelId);
  await channel?.send({ content: String(reply.text).slice(0, 1900), allowedMentions: { parse: [] } }).catch((e) => ctx.log.warn(`could not write the answer: ${e.message}`));
}
