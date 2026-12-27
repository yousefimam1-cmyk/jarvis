// One mixer per server: music underneath, TTS (one at a time, queued) and sound effects on top. TTS/SFX duck the music.
// It is pulled every 20 ms by the audio player: frame() returns 20 ms of PCM, or null when nothing is left to play.
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { FRAME_BYTES, createDecoder } from './opus.js';

const DUCK = 0.2;
const RAMP = 0.08;       // gain change per frame: about 200 ms from full to ducked
const MAX_SFX = 6;
const MAX_DRY = 600;      // frames (12 s) a voice or an effect may stay silent before it is given up
const clampVol = (v) => Math.min(2, Math.max(0, Number(v) || 0));

class Source extends EventEmitter {
  constructor(input, { kind, type = 'raw', volume = 1 }, onGone) {
    super();
    Object.assign(this, { kind, volume: clampVol(volume), paused: false, ended: false, frames: 0, dry: 0, onGone, input });
    this.on('error', () => {});                       // an unhandled 'error' must not stop the bot
    if (type === 'opus') { this.decoder = createDecoder(); this.left = Buffer.alloc(0); }
    else if (type === 'raw') this.buffer(input);
    else this.openFfmpeg(input);
    const fail = (e) => { if (!this.ended) { this.emit('error', e); this.finish('error'); } };
    input.on('error', fail);
    for (const ev of ['end', 'close']) (this.pcm ?? input).once(ev, () => { this.eof = true; });
  }
  /** Own buffer (about 1 s): when a process exits, Node throws away what nobody has read from its stdout yet. */
  buffer(from) {
    this.pcm = new PassThrough({ highWaterMark: 96_000 });
    from.pipe(this.pcm);
    from.once('close', () => { if (!this.pcm.writableEnded) this.pcm.end(); });
  }
  openFfmpeg(input) {
    // Input only from the pipe: ffmpeg gets no files and no network.
    this.proc = spawn('ffmpeg', ['-v', 'error', '-protocol_whitelist', 'pipe', '-i', 'pipe:0', '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.proc.on('error', (e) => { if (!this.ended) { this.emit('error', new Error(`ffmpeg: ${e.message}`)); this.finish('error'); } });
    this.proc.stdin.on('error', () => {});            // ffmpeg may close early
    input.pipe(this.proc.stdin);
    this.buffer(this.proc.stdout);
  }
  /** 20 ms of PCM, or null when there is nothing (yet). */
  pull() {
    if (this.decoder) {                               // object stream, one Opus packet per read()
      while (this.left.length < FRAME_BYTES) {
        const p = this.input.read();
        if (p === null) break;
        try { this.left = Buffer.concat([this.left, this.decoder.decode(p)]); } catch { /* broken packet: skip */ }
      }
      if (this.left.length >= FRAME_BYTES || (this.eof && this.left.length)) {
        const out = this.left.subarray(0, FRAME_BYTES);
        this.left = this.left.subarray(FRAME_BYTES);
        return out;
      }
    } else {
      const chunk = this.pcm.read(FRAME_BYTES);       // at the end this returns the shorter rest
      if (chunk?.length) return chunk;
    }
    if (this.eof) this.finish('finished');
    return null;
  }
  finish(reason) {
    if (this.ended) return;
    this.ended = true;
    this.input.unpipe?.();
    this.input.destroy?.();
    this.pcm?.destroy();
    this.proc?.kill('SIGKILL');
    this.decoder?.close();
    this.decoder = null;
    this.left = null;
    this.onGone(this);
    try { this.emit('end', reason); } catch (e) { this.onFail?.(e); }   // a listener's bug must not end the sound of everybody else, or stop Jarvis from leaving
  }
}

export class Mixer {
  constructor({ onError } = {}) { this.onError = onError; this.music = null; this.tts = []; this.sfx = []; this.gain = 1; this.quietUntil = 0; }

  add(input, opts = {}) {
    const kind = opts.kind ?? 'music';
    if (!['music', 'tts', 'sfx'].includes(kind)) throw new Error(`unknown kind ${kind}`);
    if (typeof input?.read !== 'function') throw new Error('play() needs a Readable stream');
    const s = new Source(input, { ...opts, kind }, (x) => this.drop(x));
    s.onFail = this.onError;
    if (kind === 'music') { const old = this.music; this.music = s; old?.finish('replaced'); }
    else if (kind === 'tts') this.tts.push(s);
    else { if (this.sfx.length >= MAX_SFX) this.sfx[0].finish('replaced'); this.sfx.push(s); }
    return {
      kind,
      stop: () => s.finish('stopped'),
      pause: () => { s.paused = true; },
      resume: () => { s.paused = false; },
      setVolume: (v) => { s.volume = clampVol(v); },
      on: (ev, fn) => { s.on(ev, fn); }, once: (ev, fn) => { s.once(ev, fn); }, off: (ev, fn) => { s.off(ev, fn); },
      get volume() { return s.volume; }, get paused() { return s.paused; }, get ended() { return s.ended; },
      get positionMs() { return s.frames * 20; },
    };
  }
  /** Music goes down for a moment, because somebody talks. */
  duck(ms) { this.quietUntil = Math.max(this.quietUntil, Date.now() + ms); }
  drop(s) {
    if (this.music === s) this.music = null;
    this.tts = this.tts.filter((x) => x !== s);
    this.sfx = this.sfx.filter((x) => x !== s);
  }
  get sources() { return [this.music, ...this.tts, ...this.sfx].filter(Boolean); }
  /** Something still wants to be heard (a paused song alone does not). */
  get busy() { return this.sources.some((s) => !s.paused); }
  stopAll(reason = 'stopped') { for (const s of this.sources) s.finish(reason); }

  frame() {
    if (!this.busy) return null;
    const over = [this.tts[0], ...this.sfx].filter((s) => s && !s.paused);
    this.gain += Math.max(-RAMP, Math.min(RAMP, (over.length || this.quietUntil > Date.now() ? DUCK : 1) - this.gain));
    const mix = new Float32Array(FRAME_BYTES / 2);
    let heard = false;
    for (const s of [this.music, ...over]) {
      if (!s || s.paused || s.ended) continue;
      const pcm = s.pull();
      if (!pcm) { if (s.kind !== 'music' && !s.ended && ++s.dry > MAX_DRY) s.finish('stalled'); continue; }   // else it blocks every later answer and keeps the music down
      heard = true;
      s.dry = 0;
      s.frames++;
      const g = s.volume * (s.kind === 'music' ? this.gain : 1);
      for (let i = 0, n = pcm.length >> 1; i < n; i++) mix[i] += pcm.readInt16LE(i * 2) * g;
    }
    const out = Buffer.alloc(FRAME_BYTES);
    if (heard) for (let i = 0; i < mix.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(mix[i]))), i * 2);
    return out;
  }
}
