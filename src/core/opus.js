// Opus <-> PCM (48 kHz, stereo, signed 16-bit little endian). WebAssembly/JS, so nothing to compile on arm64 or x64.
import OpusScript from 'opusscript';
export const RATE = 48000;
export const CHANNELS = 2;
export const FRAME = 960;                          // samples per channel in 20 ms
export const FRAME_BYTES = FRAME * CHANNELS * 2;
export const SILENCE = Buffer.from([0xf8, 0xff, 0xfe]);

// opusscript 0.1.1 asks for half the bytes its own two sound views cover and places them at twice their address, so from the
// fifth coder on they overwrite each other and the whole library aborts. Point the views at the memory that was really given.
function make() {
  const o = new OpusScript(RATE, CHANNELS, OpusScript.Application.AUDIO);
  for (const k of ['inPCM', 'outPCM']) o[k] = new Uint16Array(o[k].buffer, o[`${k}Pointer`], o[`${k}Length`] / 2);   // fits frames up to 30 ms; Discord sends 20
  return o;
}

/** decode(packet) -> Buffer of PCM. Call close() when done, or its memory stays allocated. */
export function createDecoder() {
  const o = make();
  return { decode: (p) => Buffer.from(o.decode(p)), close: () => o.delete() };
}
export function createEncoder({ bitrate = 96000 } = {}) {
  const o = make();
  o.setBitrate(bitrate);
  return { encode: (pcm) => Buffer.from(o.encode(pcm, FRAME)), close: () => o.delete() };
}
/** Length of an Opus packet in samples at 48 kHz, 0 if it is not valid. */
export function packetSamples(p) {
  if (!p?.length) return 0;
  const c = p[0] >> 3;
  const size = c < 12 ? [480, 960, 1920, 2880][c & 3] : c < 16 ? [480, 960][c & 1] : [120, 240, 480, 960][c & 3];
  const code = p[0] & 3;
  const n = code === 0 ? 1 : code < 3 ? 2 : p.length > 1 ? p[1] & 63 : 0;
  const total = size * n;
  return total > 5760 ? 0 : total;
}
