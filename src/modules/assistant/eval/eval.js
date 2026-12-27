// Measures the matcher on utterances.txt. node eval/eval.js [tune|extra|heldout|blind|blind2|all] [-v]   (-v lists the misses; never use it on heldout while tuning)
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fold } from '../text.js';

export const members = [['mesho', 'Mesho'], ['mezor', 'Mezor'], ['fadi', 'Fadi'], ['wakeel', 'Wakeel'], ['a5o', 'A5O'], ['ahmed', 'Ahmed'], ['slade', 'Slade'], ['hamdi', 'Hamdi'], ['nour', 'Nour'], ['karim', 'xKarimx']].map(([id, n]) => ({ id, label: n, names: [n] }));
export const channels = [['gen', 'General'], ['r1', 'Room 1'], ['r2', 'Room 2'], ['r3', 'Room 3'], ['valo', 'Valorant'], ['lol', 'League'], ['afk', 'AFK']].map(([id, n]) => ({ id, label: n, names: [n] }));

const EXTRA = { extra: './extra-tune.txt', blind: './blind.txt', blind2: './blind2.txt' };
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0; return h; };
export const isHeldout = (sentence) => hash(sentence) % 10 < 4;
export function load(file = new URL('./utterances.txt', import.meta.url)) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l) => {
    const [lang, text, want] = l.split(/(?<!\\)\|/).map((x) => x.trim());
    const [name, ...rest] = want.split(' '); const args = {};
    for (const m of rest.join(' ').matchAll(/(\w+)=(.*?)(?=\s\w+=|$)/g)) args[m[1]] = m[2].replace(/\\\|/g, '|');
    return { lang, text, name, args, heldout: isHeldout(text) };
  });
}
const same = (a, b) => fold(String(a)).replace(/\s+/g, ' ').trim() === fold(b).replace(/\s+/g, ' ').trim();
/** -> {intent, full, got} */
export function score(row, r) {
  const got = !r ? 'none' : r.ask ? 'ask' : r.hint && !r.calls ? `~${r.hint}` : r.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join(' + ');
  if (row.name === 'none' || row.name === 'ask') { const ok = got === row.name; return { intent: ok, full: ok, got }; }
  const c = r?.calls?.length === 1 ? r.calls[0] : null;
  if (row.name.startsWith('~')) { const ok = r?.hint === row.name.slice(1) || c?.name === row.name.slice(1); return { intent: ok, full: ok, got }; }
  const intent = c?.name === row.name;
  return { intent, full: intent && Object.entries(row.args).every(([k, v]) => same(c.args[k], v)), got };
}
export function evaluate(match, rows) {
  const by = {}; const misses = []; let ms = 0; let max = 0;
  for (const row of rows) {
    const t = performance.now(); const r = match(row.text, { members, channels, speaker: 'slade', spoken: row.lang === 'stt' }); const d = performance.now() - t; ms += d; max = Math.max(max, d);
    const s = score(row, r); const b = by[row.lang] ??= { n: 0, intent: 0, full: 0, wrong: 0 };
    b.n++; b.intent += s.intent; b.full += s.full;
    if (!s.full) { misses.push({ ...row, got: s.got }); if (r?.calls && !s.intent) b.wrong++; }        // wrong = it would have DONE something else
  }
  return { by, misses, avgMs: ms / rows.length, maxMs: max };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const part = process.argv[2] ?? 'tune'; const file = process.env.MATCHER ?? '../matcher.js';
  const { match } = await import(file); const rows = EXTRA[part] ? load(new URL(EXTRA[part], import.meta.url)) : load().filter((r) => part === 'all' || r.heldout === (part === 'heldout'));
  match('warm up', { members, channels, speaker: 'slade' });
  const r = evaluate(match, rows); console.log(`${part}: ${rows.length} sentences, ${r.avgMs.toFixed(2)} ms average, ${r.maxMs.toFixed(1)} ms slowest`); console.table(r.by);
  if (process.argv.includes('-v')) for (const m of r.misses) console.log(`${m.lang} | ${m.text} | want ${m.name} ${JSON.stringify(m.args)} | got ${m.got}`);
}
