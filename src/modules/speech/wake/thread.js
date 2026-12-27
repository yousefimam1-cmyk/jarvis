// The keyword spotter (sherpa-onnx, CPU) runs here so a busy CPU never stalls the sound that Jarvis plays.
// In : {op:'feed', key, gen, pcm: s16le mono 16 kHz}  {op:'reset', key}
// Out: {ev:'ready'} {ev:'wake', key, gen, at (samples since reset)} {ev:'done'} after every feed
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { createLevel } from './level.js';

const { dir, keywords, score, threshold } = workerData;
const so = createRequire(import.meta.url)('sherpa-onnx-node');
const T = '-epoch-12-avg-2-chunk-16-left-64';
const list = path.join(os.tmpdir(), `jarvis-keywords-${process.pid}.txt`);
fs.writeFileSync(list, keywords.map(([name, tokens, own, low]) => `${tokens} :${own ?? score} #${low ?? threshold} @${name.replaceAll(' ', '_')}`).join('\n') + '\n');
const spotter = new so.KeywordSpotter({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: { transducer: { encoder: path.join(dir, `encoder${T}.int8.onnx`), decoder: path.join(dir, `decoder${T}.onnx`), joiner: path.join(dir, `joiner${T}.int8.onnx`) }, tokens: path.join(dir, 'tokens.txt'), numThreads: 1, provider: 'cpu' },
  keywordsFile: list, maxActivePaths: 8,
});
const streams = new Map();   // key -> { s, gen, n, level }
/** A new stream starts with a little silence: Discord sends nothing before the first word, and the model missed names that open a sentence. */
const open = () => { const s = spotter.createStream(); s.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(6400) }); return s; };

const floats = (b) => { const v = new DataView(b.buffer, b.byteOffset, b.byteLength), o = new Float32Array((b.byteLength >> 1) + 12800); for (let i = 0; i < b.byteLength >> 1; i++) o[i] = v.getInt16(i * 2, true) / 32768; return o; };
/** How this model writes down a short piece of speech, in its own pieces of words: that is what a keyword has to look like. */
let writer = null;
function write(pcm) {
  writer ??= new so.OnlineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { transducer: { encoder: path.join(dir, `encoder${T}.int8.onnx`), decoder: path.join(dir, `decoder${T}.onnx`), joiner: path.join(dir, `joiner${T}.int8.onnx`) }, tokens: path.join(dir, 'tokens.txt'), numThreads: 1, provider: 'cpu', debug: 0 }, decodingMethod: 'modified_beam_search', maxActivePaths: 4, enableEndpoint: false });
  const s = writer.createStream(); s.acceptWaveform({ sampleRate: 16000, samples: floats(pcm) });
  while (writer.isReady(s)) writer.decode(s);
  return writer.getResult(s).tokens;
}
function hears(pcm) {
  const s = open(), level = createLevel(), all = floats(pcm); let hit = false;
  for (let i = 0; i < all.length; i += 2560) s.acceptWaveform({ sampleRate: 16000, samples: level(all.slice(i, i + 2560)) });
  while (spotter.isReady(s)) { spotter.decode(s); if (spotter.getResult(s).keyword) { hit = true; break; } }
  return hit;
}

parentPort.on('message', (m) => {
  if (m.op === 'learn' || m.op === 'test') { try { parentPort.postMessage({ ev: 'answer', id: m.id, value: m.op === 'learn' ? write(m.pcm) : hears(m.pcm) }); } catch (e) { parentPort.postMessage({ ev: 'answer', id: m.id, error: e.message }); } return; }
  if (m.op === 'reset') { streams.delete(m.key); return; }
  let st = streams.get(m.key);
  if (!st || st.gen !== m.gen) { st = { s: open(), gen: m.gen, n: 0, level: createLevel() }; streams.set(m.key, st); }
  const samples = new Float32Array(m.pcm.byteLength >> 1);
  const view = new DataView(m.pcm.buffer, m.pcm.byteOffset, m.pcm.byteLength);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  st.n += samples.length;
  st.s.acceptWaveform({ sampleRate: 16000, samples: st.level(samples) });
  while (spotter.isReady(st.s)) {
    spotter.decode(st.s);
    if (spotter.getResult(st.s).keyword) { parentPort.postMessage({ ev: 'wake', key: m.key, gen: m.gen, at: st.n }); spotter.reset(st.s); }
  }
  parentPort.postMessage({ ev: 'done' });
});
parentPort.postMessage({ ev: 'ready' });
