// The server's own songs: files in <library_dir>/<guild id>/ (and shared/), indexed in SQLite with tags, loudness and search words.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { cleanTitle, coverage, fixMojibake, fromFilename, norm, tokens } from './lib/text.js';
import { expand } from './lib/aliases.js';
import { measureGain, probe } from './lib/audio.js';

export const MIGRATIONS = [`
CREATE TABLE music_tracks (id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, file TEXT NOT NULL UNIQUE, title TEXT NOT NULL, artist TEXT, album TEXT, duration REAL NOT NULL, gain REAL NOT NULL DEFAULT 0,
  size INTEGER NOT NULL, mtime INTEGER NOT NULL, hash TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '', added_by TEXT, added_at INTEGER NOT NULL, plays INTEGER NOT NULL DEFAULT 0);
CREATE INDEX music_tracks_guild ON music_tracks(guild_id, hash);
CREATE TABLE music_playlists (guild_id TEXT NOT NULL, owner TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, tracks TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (guild_id, owner, key));
CREATE TABLE music_requests (id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, text TEXT NOT NULL, by TEXT, at INTEGER NOT NULL, channel_id TEXT, done INTEGER NOT NULL DEFAULT 0, track_id INTEGER);
CREATE TABLE music_votes (request_id INTEGER NOT NULL REFERENCES music_requests(id) ON DELETE CASCADE, user_id TEXT NOT NULL, PRIMARY KEY (request_id, user_id));
`];
const EXT = /\.(mp3|m4a|aac|ogg|oga|opus|flac|wav|wma|aiff?|webm|mp4|amr|ape|wv)$/i;
const safeName = (s) => String(s).normalize('NFC').replace(/[^\p{L}\p{N} ._()-]+/gu, '_').replace(/^\.+/, '').slice(0, 90).trim() || 'song';
export class LibError extends Error { constructor(code) { super(code); this.code = code; } }

export class Library {
  constructor({ db, dir, log, maxFileMb = 200, maxTotalMb = 20_000, maxHours = 6 }) {
    Object.assign(this, { db, dir, log, maxFileMb, maxTotalMb, maxHours });
    this.cache = new Map();
    this.chain = Promise.resolve();
  }
  folder(guildId) { return path.join(this.dir, guildId); }
  used(guildId) { return this.db.prepare('SELECT COALESCE(SUM(size),0) AS n FROM music_tracks WHERE guild_id = ?').get(guildId).n; }
  count(guildId) { return this.db.prepare("SELECT COUNT(*) AS n FROM music_tracks WHERE guild_id IN (?, 'shared')").get(guildId).n; }
  get(id, guildId) { return this.db.prepare("SELECT * FROM music_tracks WHERE id = ? AND guild_id IN (?, 'shared')").get(id, guildId); }
  toTrack(r) { return { source: 'library', id: r.id, title: r.title, artist: r.artist, duration: r.duration, file: r.file, gain: r.gain }; }
  rows(guildId) {
    let c = this.cache.get(guildId);
    if (!c) {
      c = this.db.prepare("SELECT * FROM music_tracks WHERE guild_id IN (?, 'shared') ORDER BY artist, title").all(guildId)
        .map((r) => ({ r, title: tokens(r.title), all: tokens(`${r.artist ?? ''} ${r.title} ${r.aliases}`) }));
      this.cache.set(guildId, c);
    }
    return c;
  }
  changed() { this.cache.clear(); }
  search(guildId, query, limit = 10) {
    const forms = [...new Set([query, expand(query)])];
    if (forms.length > 1) {                          // the best of both spellings, once per song
      const m = new Map();
      for (const f of forms) for (const r of this._search(guildId, f)) if (!(m.get(r.id)?.score >= r.score)) m.set(r.id, r);
      return [...m.values()].sort((a, b) => b.score - a.score || b.plays - a.plays).slice(0, limit);
    }
    return this._search(guildId, query).slice(0, limit);
  }
  /** The song to play at once: clearly the right one, or a fair match that no other song comes near. */
  pick(guildId, query) {
    const [a, b] = this.search(guildId, query, 2);
    return a && (a.score >= 0.78 || (a.score >= 0.62 && a.score - (b?.score ?? 0) >= 0.1)) ? a : null;
  }
  _search(guildId, query) {
    const q = tokens(query);
    if (!q.length) return [];
    return this.rows(guildId).map((x) => {
      const got = coverage(q, x.all);
      if (got < 0.55) return null;
      return { ...x.r, score: Math.min(1, got * 0.85 + coverage(x.title, q) * 0.15 + (norm(query) === norm(x.r.title) ? 0.05 : 0)) };
    }).filter(Boolean).sort((a, b) => b.score - a.score || b.plays - a.plays);
  }
  /** Adds one file that is already on disk (temp or in the folder). One at a time, to keep the small server quiet. */
  add(...a) { const p = this.chain.then(() => this._add(...a)); this.chain = p.catch(() => {}); return p; }
  async _add(src, { guildId, name, by = null, inPlace = false, title, artist }) {
    const st = await fsp.stat(src);
    if (st.size > this.maxFileMb * 1048576) throw new LibError('TOO_BIG');
    if (!inPlace && this.used(guildId) + st.size > this.maxTotalMb * 1048576) throw new LibError('FULL');
    const hash = await fileHash(src);
    const twin = this.db.prepare("SELECT * FROM music_tracks WHERE hash = ? AND guild_id IN (?, 'shared')").get(hash, guildId);
    if (twin && !(inPlace && twin.file === src) && fs.existsSync(twin.file)) throw Object.assign(new LibError('DUPLICATE'), { track: twin });
    let info;
    try { info = await probe(src); } catch { throw new LibError('NOT_AUDIO'); }
    if (!(info.duration > 0.5) || info.duration > this.maxHours * 3600) throw new LibError('NOT_AUDIO');
    const f = fromFilename(name);
    const tag = (k) => { const v = cleanTitle(fixMojibake(info.tags[k])); return v && !/^(track ?\d*|unknown.*|untitled)$/i.test(v) ? v.slice(0, 150) : null; };
    const meta = { title: title || tag('title') || f.title.slice(0, 150), artist: artist || tag('artist') || tag('album_artist') || f.artist, album: tag('album') };
    const gain = await measureGain(src).catch(() => 0);
    let file = src;
    if (!inPlace) {
      await fsp.mkdir(this.folder(guildId), { recursive: true });
      const ext = (EXT.exec(name)?.[0] ?? '.audio').toLowerCase();
      file = path.join(this.folder(guildId), `${safeName([meta.artist, meta.title].filter(Boolean).join(' - '))} [${randomBytes(3).toString('hex')}]${ext}`);
      await fsp.copyFile(src, file);
    }
    const s2 = await fsp.stat(file);
    const alias = coverage(f.title, `${meta.artist ?? ''} ${meta.title}`) < 0.9 ? `${f.artist ?? ''} ${f.title}`.trim() : '';   // words of the file name stay searchable
    this.db.prepare('DELETE FROM music_tracks WHERE file = ?').run(file);
    const id = this.db.prepare('INSERT INTO music_tracks (guild_id, file, title, artist, album, duration, gain, size, mtime, hash, aliases, added_by, added_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(guildId, file, meta.title, meta.artist, meta.album, info.duration, gain, s2.size, Math.floor(s2.mtimeMs), hash, alias, by, Date.now()).lastInsertRowid;
    this.changed();
    return this.db.prepare('SELECT * FROM music_tracks WHERE id = ?').get(id);
  }
  /** Finds files that were copied into the folders by hand, and forgets files that are gone. */
  async scan(guildIds, { settleMs = 5000 } = {}) {
    const out = { added: [], removed: 0, failed: [] };
    for (const g of [...guildIds, 'shared']) {
      const root = this.folder(g);
      if (!fs.existsSync(root)) { if (this.used(g)) this.log?.warn(`library folder ${g} is missing; the index is kept`); continue; }
      for (const e of await fsp.readdir(root, { withFileTypes: true, recursive: true })) {
        if (!e.isFile() || !EXT.test(e.name) || e.name.startsWith('.')) continue;
        const file = path.join(e.parentPath, e.name);
        const st = await fsp.stat(file).catch(() => null);
        if (!st || Date.now() - st.mtimeMs < settleMs) continue;            // still being copied
        const old = this.db.prepare('SELECT mtime, size FROM music_tracks WHERE file = ?').get(file);
        if (old && old.mtime === Math.floor(st.mtimeMs) && old.size === st.size) continue;
        try { out.added.push(await this.add(file, { guildId: g, name: e.name, inPlace: true })); } catch (x) { if (x.code !== 'DUPLICATE') { out.failed.push(e.name); this.log?.warn(`library: ${e.name}: ${x.message}`); } }
      }
      for (const r of this.db.prepare('SELECT id, file FROM music_tracks WHERE guild_id = ?').all(g)) if (!fs.existsSync(r.file)) { this.db.prepare('DELETE FROM music_tracks WHERE id = ?').run(r.id); out.removed++; }
    }
    this.changed();
    return out;
  }
  edit(id, guildId, { title, artist, aliases }) {
    const r = this.get(id, guildId); if (!r) return null;
    this.db.prepare('UPDATE music_tracks SET title = ?, artist = ?, aliases = ? WHERE id = ?').run(title ?? r.title, artist ?? r.artist, aliases ?? r.aliases, id);
    this.changed();
    return this.get(id, guildId);
  }
  async remove(id, guildId) {
    const r = this.db.prepare('SELECT * FROM music_tracks WHERE id = ? AND guild_id = ?').get(id, guildId);
    if (!r) return null;
    await fsp.rm(r.file, { force: true });
    this.db.prepare('DELETE FROM music_tracks WHERE id = ?').run(id);
    this.changed();
    return r;
  }
  played(id) { this.db.prepare('UPDATE music_tracks SET plays = plays + 1 WHERE id = ?').run(id); }

  // ---------- playlists: owner '' = the whole server ----------
  playlists(guildId, userId) { return this.db.prepare("SELECT owner, name, tracks, updated FROM music_playlists WHERE guild_id = ? AND owner IN ('', ?) ORDER BY name").all(guildId, userId ?? '').map((p) => ({ name: p.name, shared: p.owner === '', count: JSON.parse(p.tracks).length, updated: p.updated })); }
  playlist(guildId, userId, name) {
    const all = this.db.prepare("SELECT * FROM music_playlists WHERE guild_id = ? AND owner IN ('', ?) ORDER BY owner DESC").all(guildId, userId ?? '');
    const p = all.find((x) => x.key === norm(name)) ?? all.map((x) => ({ x, c: Math.min(coverage(name, x.name), coverage(x.name, name)) })).filter((y) => y.c >= 0.8).sort((a, b) => b.c - a.c)[0]?.x;
    if (!p) return null;
    // the file of a library song may have moved: read it again by id
    const tracks = JSON.parse(p.tracks).map((t) => { if (t.source !== 'library') return t; const r = this.get(t.id, guildId); return r ? this.toTrack(r) : null; }).filter(Boolean);
    return { name: p.name, owner: p.owner, tracks };
  }
  savePlaylist(guildId, owner, name, tracks) {
    const key = norm(name); if (!key) return false;
    this.db.prepare('INSERT INTO music_playlists VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET name = excluded.name, tracks = excluded.tracks, updated = excluded.updated')
      .run(guildId, owner, key, String(name).trim().slice(0, 60), JSON.stringify(tracks.slice(0, 500)), Date.now());
    return true;
  }
  deletePlaylist(guildId, owner, name) { return this.db.prepare('DELETE FROM music_playlists WHERE guild_id = ? AND owner = ? AND key = ?').run(guildId, owner, norm(name)).changes > 0; }

  // ---------- wish list ----------
  requests(guildId) { return this.db.prepare('SELECT r.*, (SELECT COUNT(*) FROM music_votes v WHERE v.request_id = r.id) AS votes FROM music_requests r WHERE guild_id = ? AND done = 0 ORDER BY votes DESC, at').all(guildId); }
  request(guildId, text, userId, channelId) {
    const clean = String(text).replace(/\s+/g, ' ').trim().slice(0, 150);
    const open = this.requests(guildId);
    const old = open.find((x) => coverage(clean, x.text) >= 0.8 && coverage(x.text, clean) >= 0.8);
    if (!old && open.length >= 300) throw new LibError('FULL');
    const id = old?.id ?? Number(this.db.prepare('INSERT INTO music_requests (guild_id, text, by, at, channel_id) VALUES (?,?,?,?,?)').run(guildId, clean, userId, Date.now(), channelId ?? null).lastInsertRowid);
    this.vote(id, guildId, userId);
    return { ...this.requests(guildId).find((x) => x.id === id), isNew: !old };
  }
  vote(id, guildId, userId, toggle = false) {
    if (!this.db.prepare('SELECT 1 FROM music_requests WHERE id = ? AND guild_id = ? AND done = 0').get(id, guildId)) return false;
    const had = this.db.prepare('SELECT 1 FROM music_votes WHERE request_id = ? AND user_id = ?').get(id, userId);
    if (had && toggle) this.db.prepare('DELETE FROM music_votes WHERE request_id = ? AND user_id = ?').run(id, userId);
    if (!had) this.db.prepare('INSERT INTO music_votes VALUES (?, ?)').run(id, userId);
    return true;
  }
  closeRequest(id, guildId, trackId = null) { return this.db.prepare('UPDATE music_requests SET done = 1, track_id = ? WHERE id = ? AND guild_id = ? AND done = 0').run(trackId, id, guildId).changes > 0; }
  /** Closes and returns the wishes that a new song fulfils. */
  fulfil(row, guildId) {
    return this.requests(guildId).filter((r) => coverage(r.text, `${row.artist ?? ''} ${row.title} ${row.aliases}`) >= 0.75).filter((r) => this.closeRequest(r.id, guildId, row.id));
  }
  forget(userId) {
    const d = this.db;
    d.prepare('DELETE FROM music_votes WHERE user_id = ?').run(userId);
    d.prepare('DELETE FROM music_requests WHERE id IN (SELECT r.id FROM music_requests r WHERE r.by = ? AND NOT EXISTS (SELECT 1 FROM music_votes v WHERE v.request_id = r.id))').run(userId);
    d.prepare('UPDATE music_requests SET by = NULL WHERE by = ?').run(userId);
    d.prepare('DELETE FROM music_playlists WHERE owner = ?').run(userId);
    const n = d.prepare('UPDATE music_tracks SET added_by = NULL WHERE added_by = ?').run(userId).changes;
    this.changed();
    return n;
  }
}
function fileHash(file) { return new Promise((ok, no) => { const h = createHash('sha256'); fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no); }); }
export const isAudioName = (n) => EXT.test(n ?? '');
