// One-time login links and sessions. Only SHA-256 hashes are stored, never the values themselves.
import { createHash, randomBytes } from 'node:crypto';

export const MIGRATIONS = [`
CREATE TABLE webplayer_links (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, guild_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE webplayer_sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, guild_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE webplayer_saved (user_id TEXT NOT NULL, video TEXT NOT NULL, title TEXT NOT NULL, channel TEXT NOT NULL, duration INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, at INTEGER NOT NULL, fetched INTEGER NOT NULL, PRIMARY KEY (user_id, video));
CREATE TABLE webplayer_terms (user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, at INTEGER NOT NULL);
`];
const sha = (s) => createHash('sha256').update(s).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const SHAPE = /^[A-Za-z0-9_-]{43}$/;

export function createAuth(db, { linkMs, sessionMs, now = Date.now }) {
  const q = {
    addLink: db.prepare('INSERT INTO webplayer_links VALUES (?,?,?,?)'),
    dropLinks: db.prepare('DELETE FROM webplayer_links WHERE user_id = ? OR expires < ?'),
    useLink: db.prepare('DELETE FROM webplayer_links WHERE hash = ? RETURNING user_id, guild_id, expires'),
    add: db.prepare('INSERT INTO webplayer_sessions VALUES (?,?,?,?)'),
    get: db.prepare('SELECT hash, user_id, guild_id FROM webplayer_sessions WHERE hash = ? AND expires > ?'),
    old: db.prepare('DELETE FROM webplayer_sessions WHERE expires < ?'),
    trim: db.prepare('DELETE FROM webplayer_sessions WHERE user_id = ? AND hash NOT IN (SELECT hash FROM webplayer_sessions WHERE user_id = ? ORDER BY expires DESC LIMIT 10)'),
    end: db.prepare('DELETE FROM webplayer_sessions WHERE hash = ?'),
    endAll: db.prepare('DELETE FROM webplayer_sessions WHERE user_id = ?'),
  };
  return {
    /** A new link makes the person's older unused links worthless. */
    link(userId, guildId) { const s = secret(); q.dropLinks.run(userId, now()); q.addLink.run(sha(s), userId, guildId, now() + linkMs); return s; },
    /** Works once. Returns the session secret for the cookie, or null. */
    login(token) {
      if (typeof token !== 'string' || !SHAPE.test(token)) return null;
      const l = q.useLink.get(sha(token));
      if (!l || l.expires < now()) return null;
      const s = secret();
      q.old.run(now());
      q.add.run(sha(s), l.user_id, l.guild_id, now() + sessionMs);
      q.trim.run(l.user_id, l.user_id);
      return { secret: s, userId: l.user_id, guildId: l.guild_id };
    },
    session(value) { return typeof value === 'string' && SHAPE.test(value) ? q.get.get(sha(value), now()) ?? null : null; },
    alive: (hash) => Boolean(q.get.get(hash, now())),
    end: (hash) => q.end.run(hash),
    endAll: (userId) => { q.endAll.run(userId); q.dropLinks.run(userId, 0); },
  };
}

/** Token bucket. take() is false when somebody is too fast. */
export function limiter({ burst, perSec, max = 5000, now = Date.now }) {
  const m = new Map();
  return (key, cost = 1) => {
    const t = now(); const b = m.get(key) ?? { n: burst, t };
    b.n = Math.min(burst, b.n + ((t - b.t) / 1000) * perSec); b.t = t;
    m.delete(key); m.set(key, b);
    if (m.size > max) m.delete(m.keys().next().value);
    if (b.n < cost) return false;
    b.n -= cost; return true;
  };
}
