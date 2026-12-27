// One player per server: queue, position, loop, filters, 24/7, reconnects. It knows nothing about Discord messages.
import { EventEmitter } from 'node:events';
import { FILTERS } from './lib/audio.js';

const LEVEL = 0.5;         // 100 % is half of full scale: in a call the music has to stay under people's voices

export const LOOPS = ['off', 'track', 'queue'];
const OWNER = 'music';
const MAX = 500;

export class Player extends EventEmitter {
  constructor({ guildId, voice, open, log, store, timing = {} }) {
    super();
    Object.assign(this, { guildId, voice, open, log, store });
    this.T = { idleMs: 300_000, aloneMs: 300_000, retryMs: 2_000, retryMax: 60_000, ...timing };
    const s = store?.load() ?? {};
    this.saved = s;                                // what was playing before a restart
    this.queue = s.queue ?? []; this.history = []; this.current = null;
    this.loop = s.loop ?? 'off'; this.filter = s.filter ?? 'none'; this.volume = s.volume ?? 60;
    this.always = s.always ?? null;                // 24/7: { channelId, track }
    this.channelId = s.channelId; this.textId = s.textId;
    this.paused = false; this.h = null; this.src = null; this.gen = 0; this.base = 0; this.fails = 0; this.votes = new Set(); this.nowTitle = null;
  }
  save() {
    this.store?.save({ queue: this.queue, loop: this.loop, filter: this.filter, volume: this.volume, always: this.always, current: this.current, pos: Math.floor(this.position()), channelId: this.channelId, textId: this.textId, at: Date.now() });
  }
  touch() { this.save(); this.emit('change'); }
  get rate() { return this.current?.quran ? 1 : FILTERS[this.filter]?.rate ?? 1; }
  position() { return this.current && !this.current.live ? this.base + ((this.h?.positionMs ?? 0) / 1000) * this.rate : 0; }

  async join(channel) { await this.voice.join(channel, OWNER); this.channelId = channel.id; }
  /** Returns how many were added, and whether the first one started now. */
  async add(tracks, { next = false } = {}) {
    const list = tracks.slice(0, Math.max(0, MAX - this.queue.length));
    if (next) this.queue.unshift(...list); else this.queue.push(...list);
    clearTimeout(this.idle);
    const started = Boolean(list.length) && !this.current;
    if (started) await this.advance(); else this.touch();
    return { added: list.length, started };
  }
  async advance() {
    const t = this.queue.shift();
    if (t) await this.start(t); else this.finishAll();
  }
  async start(track, seek = 0) {
    const gen = ++this.gen;
    clearTimeout(this.idle); clearTimeout(this.retryTimer);
    this.closeSource();
    this.current = track; this.base = seek; this.votes.clear(); this.paused = false; this.nowTitle = null;
    let src;
    try {
      src = await this.open(track, { seek, filter: track.quran ? 'none' : this.filter, onTitle: (x) => { if (gen === this.gen && x !== this.nowTitle) { this.nowTitle = x; this.emit('change'); } } });
    } catch (e) { if (gen === this.gen) await this.broken(track, e); return; }
    if (gen !== this.gen) { src.kill(); return; }
    let h;
    try { h = this.voice.play(this.guildId, src.stream, { kind: 'music', type: 'raw', volume: (this.volume / 100) * LEVEL }); } catch (e) { src.kill(); this.reset(); this.touch(); throw e; }
    this.src = src; this.h = h;
    h.on('end', (reason) => { if (gen === this.gen) void this.ended(track, reason, h.positionMs, src).catch((e) => this.log?.error('music:', e)); });
    this.emit('start', track);
    this.touch();
  }
  async ended(track, reason, ms, src) {
    if (reason === 'stopped' || reason === 'replaced') { this.reset(); this.touch(); return; }   // voice closed, or another module took the music slot
    if (track.live) { if (ms > 60_000) this.fails = 0; this.retry(track); return; }              // a station never ends: reconnect
    if (ms < 400 && !(track.duration && track.duration - this.base < 1)) { await this.broken(track, new Error(src.error || 'no sound came out')); return; }
    this.fails = 0;
    this.closeSource();
    this.remember(track);
    if (this.loop === 'track') { await this.start(track); return; }
    if (this.loop === 'queue') this.queue.push(track);
    await this.advance();
  }
  remember(t) { this.history.push(t); if (this.history.length > 50) this.history.shift(); }
  retry(track) {
    this.closeSource();
    const gen = ++this.gen;
    this.fails++;
    if (this.fails > 6 && !this.always) { void this.broken(track, new Error('the station stopped answering'), true).catch(() => {}); return; }
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => { if (gen === this.gen && this.current === track) void this.start(track).catch((e) => this.log?.warn('radio:', e)); }, Math.min(this.T.retryMax, this.T.retryMs * 2 ** Math.min(this.fails - 1, 6)));
  }
  async broken(track, e, final = false) {
    this.log?.warn(`cannot play a ${track.source} track: ${e.message}`);
    if (track.live && !final) { this.retry(track); return; }
    this.fails++;
    this.gen++; this.closeSource(); this.current = null;
    this.emit('failed', track, e);
    if (this.fails >= 4) { this.fails = 0; this.queue = []; }
    await this.advance();
  }
  closeSource() { const { h, src } = this; this.h = null; this.src = null; h?.stop(); src?.kill(); }
  reset() { this.gen++; clearTimeout(this.retryTimer); this.closeSource(); this.current = null; this.paused = false; this.votes.clear(); }
  finishAll() {
    this.reset();
    this.touch();
    clearTimeout(this.idle);
    if (this.always) { void this.start(this.always.track).catch((e) => this.log?.warn('radio:', e)); return; }
    this.idle = setTimeout(() => { if (!this.current) this.voice.leave(this.guildId, OWNER); }, this.T.idleMs);
    this.idle.unref?.();
  }
  async skip() {
    const t = this.current;
    if (!t) return null;
    this.gen++; clearTimeout(this.retryTimer);
    this.remember(t);
    if (this.loop === 'queue' && !t.live) this.queue.push(t);
    this.closeSource(); this.current = null;
    await this.advance();
    return t;
  }
  async previous() {
    const t = this.history.pop();
    if (!t) return null;
    if (this.current) this.queue.unshift(this.current);
    await this.start(t);
    return t;
  }
  stop({ leave = true } = {}) {
    this.queue = []; this.always = null; this.saved = {}; this.autoPaused = false;
    clearTimeout(this.idle); clearTimeout(this.alone);
    this.reset(); this.touch();
    if (leave) this.voice.leave(this.guildId, OWNER);
  }
  pause() {
    if (!this.current || this.paused) return false;
    this.paused = true;
    if (this.current.live) { this.gen++; clearTimeout(this.retryTimer); this.closeSource(); } else this.h?.pause();   // no use downloading a station nobody hears
    this.touch();
    return true;
  }
  async resume() {
    if (!this.current || !this.paused) return false;
    this.paused = false; this.autoPaused = false;
    if (this.h) { this.h.resume(); this.touch(); } else await this.start(this.current, this.position());
    return true;
  }
  setVolume(p) { this.volume = Math.max(0, Math.min(150, Math.round(p))); this.h?.setVolume((this.volume / 100) * LEVEL); this.touch(); return this.volume; }
  async seek(sec) {
    const t = this.current;
    if (!t || t.live || (t.duration && sec >= t.duration)) return false;
    await this.start(t, Math.max(0, sec));
    return true;
  }
  async setFilter(f) {
    if (!FILTERS[f]) return false;
    const pos = this.position(), was = this.paused, t = this.current;
    this.filter = f;
    if (!t || t.quran || (was && t.live)) { this.touch(); return true; }
    await this.start(t, pos);
    if (was) this.pause();
    return true;
  }
  shuffle() { const q = this.queue; for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [q[i], q[j]] = [q[j], q[i]]; } this.touch(); return q.length; }
  remove(pos) { const [t] = this.queue.splice(pos - 1, 1); if (t) this.touch(); return t ?? null; }
  move(from, to) { if (!this.queue[from - 1]) return null; const [t] = this.queue.splice(from - 1, 1); this.queue.splice(Math.max(0, to - 1), 0, t); this.touch(); return t; }
  async setAlways(track) {
    this.always = track ? { track, channelId: this.channelId } : null;
    if (track) { this.queue = []; await this.start(track); } else this.touch();
  }
  /** Called when the number of people in the room changes. */
  people(n) {
    clearTimeout(this.alone);
    if (n > 0) { if (this.autoPaused) { this.autoPaused = false; void this.resume().catch((e) => this.log?.warn('music:', e)); } return; }
    if (this.current && !this.paused) { this.pause(); this.autoPaused = true; }
    if (this.always) return;
    this.alone = setTimeout(() => { this.autoPaused = false; this.reset(); this.touch(); this.voice.leave(this.guildId, OWNER); }, this.T.aloneMs);
    this.alone.unref?.();
  }
  close() { this.save(); this.gen++; for (const x of [this.idle, this.alone, this.retryTimer]) clearTimeout(x); this.closeSource(); }
}
