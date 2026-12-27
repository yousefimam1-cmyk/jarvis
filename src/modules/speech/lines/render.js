// Renders lines/slade.json once with the owner's own ElevenLabs voice. It SPENDS CREDITS, so without --spend it only counts.
//   node src/modules/speech/lines/render.js                      count
//   node src/modules/speech/lines/render.js --spend --max 4500   render what is missing, never more than --max characters
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, loadEnv } from '../../../core/config.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { lines } = JSON.parse(fs.readFileSync(new URL('./slade.json', import.meta.url), 'utf8'));
const dir = path.join(loadConfig(root).data_dir, 'speech', 'slade_lines');
const todo = lines.filter((l) => !fs.existsSync(path.join(dir, `${l.id}.mp3`)));
const chars = todo.reduce((a, l) => a + l.text.length, 0);
console.log(`${lines.length} lines, ${todo.length} not rendered yet: ${chars} characters (about ${chars} credits if the model costs 1 credit per character; check the plan page).`);
if (process.argv.includes('--spend')) {
  const max = Number(process.argv[process.argv.indexOf('--max') + 1]);
  if (!process.argv.includes('--max') || !(max >= chars)) { console.error(`Stopped: add --max ${chars} or more to allow it.`); process.exit(1); }
  const env = loadEnv(root, ['ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID']);
  if (!env.ELEVENLABS_API_KEY || !/^\w{10,40}$/.test(env.ELEVENLABS_VOICE_ID ?? '')) { console.error('ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID must be in .env'); process.exit(1); }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const l of todo) {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${env.ELEVENLABS_VOICE_ID}?output_format=mp3_44100_128`, { method: 'POST', redirect: 'error', headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ text: l.text, model_id: 'eleven_v4' }) });
    if (!r.ok) { console.error(`${l.id}: ElevenLabs answered ${r.status}, stopped. Finished lines are kept.`); process.exit(1); }
    fs.writeFileSync(path.join(dir, `${l.id}.mp3`), Buffer.from(await r.arrayBuffer()), { mode: 0o600 }); console.log(l.id);
  }
}
