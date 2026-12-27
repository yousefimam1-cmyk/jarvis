// /clip: moments to edit later. data/markers/<date>.json, UTC milliseconds, so they can be matched to an OBS recording.
import fsp from 'node:fs/promises';
import path from 'node:path';

export const dayOf = (ms, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const hms = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, '0')).join(':'); };

export class Markers {
  constructor(dir, timeZone) { this.dir = dir; this.tz = timeZone; this.chain = Promise.resolve(); }
  file(day) { return path.join(this.dir, `${day}.json`); }
  async read(day) {
    try { return JSON.parse(await fsp.readFile(this.file(day), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return { version: 1, date: day, time_zone: this.tz, markers: [] }; throw e; }
  }
  /** One writer at a time, and a full file or none: a crash cannot break the list. */
  change(day, fn) {
    const p = this.chain.then(async () => {
      const d = await this.read(day), r = fn(d);
      await fsp.mkdir(this.dir, { recursive: true });
      const tmp = `${this.file(day)}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(d, null, 1)); await fsp.rename(tmp, this.file(day));
      return r;
    });
    this.chain = p.catch(() => {});
    return p;
  }
  add({ at, note, member, guildId, back = 0, stream = null }) {
    const utc = at - back * 1000;
    return this.change(dayOf(at, this.tz), (d) => {
      const m = { id: (d.markers.at(-1)?.id ?? 0) + 1, utc_ms: utc, pressed_utc_ms: at, iso: new Date(utc).toISOString(), note: note ?? '', by: member.displayName, by_id: member.id, guild_id: guildId };
      if (stream) Object.assign(m, { stream: { platform: stream.platform, id: stream.id, title: stream.title }, stream_offset_ms: Math.max(0, utc - stream.started) });
      d.markers.push(m); return m;
    });
  }
  remove(day, id, guildId) { return this.change(day, (d) => { const i = d.markers.findIndex((m) => m.id === id && m.guild_id === guildId); return i < 0 ? null : d.markers.splice(i, 1)[0]; }); }
  async days() { try { return (await fsp.readdir(this.dir)).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).map((f) => f.slice(0, 10)).sort(); } catch { return []; } }
  async count(from, to, guildId) { let n = 0; for (const day of new Set([dayOf(from, this.tz), dayOf(to, this.tz)])) n += (await this.read(day)).markers.filter((m) => m.guild_id === guildId && m.utc_ms >= from - 60_000 && m.utc_ms <= to).length; return n; }
  async forget(userId) { for (const day of await this.days()) if ((await this.read(day)).markers.some((m) => m.by_id === userId)) await this.change(day, (d) => { d.markers = d.markers.filter((m) => m.by_id !== userId); }); }
}
/** Position of every marker inside a recording that began at startUtcMs (OBS: time in the file name). */
export const inRecording = (markers, startUtcMs, lengthMs = Infinity) => markers.map((m) => ({ ...m, offset_ms: m.utc_ms - startUtcMs })).filter((m) => m.offset_ms >= 0 && m.offset_ms <= lengthMs).map((m) => ({ ...m, timecode: hms(m.offset_ms) }));
export { hms };
