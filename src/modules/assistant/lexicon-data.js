// Reads the word files once at start. my-words.json is the owner's file: a mistake in it is reported and skipped, never fatal.
import fs from 'node:fs';
import { fold } from './text.js';

const dir = new URL('./lexicon/', import.meta.url);
const read = (f) => JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8').replace(/^\uFEFF/, ''));
export const problems = [];
let mine = {};
try {
  mine = process.env.JARVIS_WORDS_FILE ? JSON.parse(fs.readFileSync(process.env.JARVIS_WORDS_FILE, 'utf8').replace(/^\uFEFF/, '')) : read('my-words.json');
  for (const k of Object.keys(mine)) if (!mine[k] || typeof mine[k] !== 'object' || Array.isArray(mine[k])) { problems.push(`my-words.json: "${k}" must be { ... }`); delete mine[k]; }
} catch (e) { if (e.code !== 'ENOENT') problems.push(`my-words.json is not used: ${e.message}`); mine = {}; }
export const data = { words: read('words.json'), actions: read('actions.json'), artists: read('artists.json'), games: read('games.json'), crew: read('crew.json'), mine };
export const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[,،]/)).map((x) => String(x).trim()).filter(Boolean);
/** One spelling for comparing: folded, no apostrophes, stretched letters shortened ("شغغغل" = "شغل"). */
export const squash = (w) => w.replace(/(\p{L})\1{2,}/gu, '$1').replace(/'/g, '');
export const keyOf = (s) => squash(fold(s).replace(/[^\p{L}\p{N}#%'\s]/gu, ' ').replace(/\s+/g, ' ').trim());
