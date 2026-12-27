// The local voice in its own thread with low priority: the music on the main thread never waits for it.
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

try { os.setPriority(10); } catch { /* not allowed: normal priority */ }
const so = createRequire(import.meta.url)('sherpa-onnx-node'), f = (n) => path.join(workerData.dir, n);
const tts = new so.OfflineTts({ model: { vits: { model: f('en_GB-alan-medium.onnx'), tokens: f('tokens.txt') }, numThreads: 1, provider: 'cpu', debug: 0 }, maxNumSentences: 1 });
parentPort.on('message', ({ id, points }) => {
  try {
    const a = tts.generate({ text: '', enableExternalBuffer: false, generationConfig: { sid: 0, speed: 1.05, phonemeCodepoints: [points] } });
    parentPort.postMessage({ id, samples: new Float32Array(a.samples), rate: a.sampleRate });
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
