// One recording: folder, call.json and one track per person. Knows nothing about Discord, so it can be tested alone.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { OggTrack, RATE, repair } from './ogg.js';
import { Placer } from './placer.js';

export const clock = { now: () => performance.now(), wall: () => Date.now() };
const HOLD = 1500;                 // ms: silence is written only this far behind "now", so late packets still fit
const pad = (n) => String(n).padStart(2, '0');

export function folderName(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}
export function safeName(name) {
  let s = String(name ?? '').normalize('NFC').replace(/[<>:"/\\|?*\p{C}]/gu, '').replace(/\s+/g, ' ').trim();
  s = [...s].slice(0, 40).join('').replace(/^[. ]+|[. ]+$/g, '');
  return !s || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? `user${s}` : s;
}
export function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, JSON.stringify(data, null, 1)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);         // the old file stays complete until the new one is
}

export class CallSession {
  constructor({ root, guild, channel, time = clock, onError = () => {}, io }) {
    this.time = time;
    this.io = io;
    this.onError = onError;
    this.t0 = time.now();           // steady clock: does not jump when the computer's clock is changed
    const start = time.wall();
    fs.mkdirSync(root, { recursive: true });
    for (let i = 0; ; i++) {        // the same second (or the repeated hour when the clock goes back) gets the next free name
      this.dir = path.join(root, folderName(new Date(start + i * 1000)));
      try { fs.mkdirSync(this.dir); break; } catch (e) { if (e.code !== 'EEXIST' || i > 7200) throw e; }
    }
    this.meta = { version: 1, started_utc_ms: start, ended_utc_ms: null, guild, channel, tracks: [], events: [] };
    this.people = new Map();        // user_id -> { track, present, ok, ogg, placer }
    this.ended = false;
    this.save();
  }
  get id() { return String(this.meta.started_utc_ms); }
  ms(t = this.time.now()) { return Math.max(0, Math.round(t - this.t0)); }
  samples(t) { return Math.max(0, (t - this.t0) * RATE / 1000); }
  save() { writeJson(path.join(this.dir, 'call.json'), this.meta); }
  event(type, userId) { this.meta.events.push({ t_ms: this.ms(), type, user_id: String(userId) }); }

  join(userId, { name, username }) {
    if (this.ended) return null;
    let p = this.people.get(userId);
    if (p?.present) return p;
    if (!p) {
      let file; let n = 4;          // two people with the same name and the same last digits: more digits
      do { file = `${safeName(name)}_${userId.slice(-n)}.ogg`; n++; } while (n < 25 && this.meta.tracks.some((t) => t.file.toLowerCase() === file.toLowerCase()));
      p = { track: { user_id: userId, name, username, file, joined_ms: [], left_ms: [], consent: 'asked' }, ok: false, ogg: null, placer: new Placer() };
      this.meta.tracks.push(p.track);
      this.people.set(userId, p);
      this.event('join', userId);
    } else this.event('reconnect', userId);
    p.present = true;
    p.placer.reset();
    p.track.joined_ms.push(this.ms());
    this.save();
    return p;
  }
  leave(userId, type = 'leave') {
    const p = this.people.get(userId);
    if (this.ended || !p?.present) return;
    p.present = false;
    p.track.left_ms.push(this.ms());
    this.event(type, userId);
    this.save();
  }
  /** 'yes' | 'no'. Only a yes opens a file. */
  setConsent(userId, value) {
    const p = this.people.get(userId);
    if (this.ended || !p || p.track.consent === value) return false;
    p.ok = value === 'yes';
    p.track.consent = value;
    p.placer.reset();
    this.event('consent', userId);
    if (p.ok && !p.ogg) this.guard(() => { p.ogg = new OggTrack(path.join(this.dir, p.track.file), { io: this.io }); p.ogg.padTo(this.samples(this.time.now() - HOLD)); p.ogg.flush(); });
    this.save();
    return true;
  }
  packet(userId, opus, t, meta) {
    const p = this.people.get(userId);
    if (this.ended || !p?.ok || !p.present || !p.ogg) return false;
    return this.guard(() => p.ogg.write(opus, p.placer.place(opus, this.samples(t), meta)));
  }
  /** About once per second: fill silence and write to disk. */
  tick(sync = false) {
    if (this.ended) return;
    const until = this.samples(this.time.now() - HOLD);
    for (const p of this.people.values()) if (p.ogg) this.guard(() => { p.ogg.padTo(until); p.ogg.flush(); if (sync) p.ogg.sync(); });
  }
  gap(botId) { if (this.ended) return; for (const p of this.people.values()) p.placer.reset(); this.event('gap', botId); this.save(); }
  back(botId) { if (this.ended) return; for (const p of this.people.values()) p.placer.reset(); this.event('reconnect', botId); this.save(); }

  deleteTrack(userId) {
    const p = this.people.get(userId);
    if (!p) return false;
    p.ok = false;
    if (p.track.consent === 'yes') { p.track.consent = 'no'; this.event('consent', userId); }
    const had = Boolean(p.ogg);
    p.ogg?.close();
    p.ogg = null;
    fs.rmSync(path.join(this.dir, p.track.file), { force: true });
    this.save();
    return had;
  }
  /** /forgetme: audio, name and events of this person leave the running recording. */
  forget(userId) {
    if (!this.people.has(userId)) return;
    this.deleteTrack(userId);
    this.people.delete(userId);
    this.meta.tracks = this.meta.tracks.filter((t) => t.user_id !== userId);
    this.meta.events = this.meta.events.filter((e) => e.user_id !== userId);
    this.save();
  }
  hasAudio(userId) { return Boolean(this.people.get(userId)?.ogg); }
  stop() {
    if (this.ended) return;
    const t = this.time.now();
    for (const [id, p] of this.people) if (p.present) this.leaveQuiet(id, p);
    this.ended = true;
    for (const p of this.people.values()) if (p.ogg) this.guard(() => p.ogg.finish(Math.round(this.samples(t))));
    this.meta.ended_utc_ms = this.meta.started_utc_ms + this.ms(t);
    this.save();
  }
  leaveQuiet(_id, p) { p.present = false; p.track.left_ms.push(this.ms()); }
  guard(fn) { try { return fn(); } catch (e) { this.onError(e); return false; } }   // disk full, disk gone
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const FOLDER = /^\d{4}-\d\d-\d\d \d\d-\d\d-\d\d$/;
export function listCalls(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && FOLDER.test(d.name)).map((d) => {
    const dir = path.join(root, d.name);
    const files = fs.readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile());
    const bytes = files.reduce((a, f) => a + fs.statSync(path.join(dir, f.name)).size, 0);
    return { name: d.name, dir, bytes, meta: readJson(path.join(dir, 'call.json')), mtimeMs: fs.statSync(dir).mtimeMs };
  }).sort((a, b) => (a.name < b.name ? -1 : 1));
}
/** Recordings that a crash left open: cut torn pages, fill in the end time. */
export function recover(root) {
  const fixed = [];
  for (const c of listCalls(root)) {
    if (!c.meta || c.meta.ended_utc_ms !== null) continue;
    let end = Math.max(0, ...c.meta.events.map((e) => e.t_ms));
    for (const t of c.meta.tracks) {
      const f = path.join(c.dir, path.basename(t.file));
      if (!fs.existsSync(f)) continue;
      try { const s = repair(f); if (s !== null) end = Math.max(end, Math.round(s * 1000 / RATE)); } catch { /* keep the file as it is */ }
    }
    for (const t of c.meta.tracks) if (t.left_ms.length < t.joined_ms.length) t.left_ms.push(end);
    c.meta.ended_utc_ms = c.meta.started_utc_ms + end;
    writeJson(path.join(c.dir, 'call.json'), c.meta);
    fixed.push(c.name);
  }
  return fixed;
}
/** Deletes recordings older than keepDays, then the oldest ones until the rest fits into maxBytes. `skip`: the running one. */
export function cleanup(root, { keepDays, maxBytes, now = Date.now(), skip = [] }) {
  const removed = [];
  let list = listCalls(root).filter((c) => !skip.includes(c.dir));
  const drop = (c) => { fs.rmSync(c.dir, { recursive: true, force: true }); removed.push(c.name); };
  if (keepDays > 0) list = list.filter((c) => { const end = c.meta?.ended_utc_ms ?? c.meta?.started_utc_ms ?? c.mtimeMs; if (now - end <= keepDays * 86_400_000) return true; drop(c); return false; });
  if (maxBytes > 0) { let sum = listCalls(root).reduce((a, c) => a + c.bytes, 0); while (sum > maxBytes && list.length) { const c = list.shift(); sum -= c.bytes; drop(c); } }
  return removed;
}
/** Removes one person's audio and name from saved recordings. onlyId: one recording. */
export function forgetInCalls(root, userId, { onlyId, skip = [], keepName = false } = {}) {
  let n = 0;
  for (const c of listCalls(root)) {
    const t = c.meta?.tracks.find((x) => x.user_id === userId);
    if (!t || skip.includes(c.dir) || (onlyId && String(c.meta.started_utc_ms) !== onlyId)) continue;
    const f = path.join(c.dir, path.basename(t.file));
    if (fs.existsSync(f)) { fs.rmSync(f); n++; }
    if (keepName) t.consent = 'no';
    else { c.meta.tracks = c.meta.tracks.filter((x) => x !== t); c.meta.events = c.meta.events.filter((e) => e.user_id !== userId); }
    writeJson(path.join(c.dir, 'call.json'), c.meta);
  }
  return n;
}
