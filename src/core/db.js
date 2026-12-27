// One SQLite file for the whole bot. ctx.db is a plain better-sqlite3 Database plus two helpers:
//   db.migrate('rooms', ['CREATE TABLE rooms_x (...)', 'ALTER TABLE ...'])  runs each step once, in order
//   db.kv('rooms').get(key, fallback) / .set(key, value) / .delete(key) / .keys()  small JSON settings
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 3000');
  db.exec(`CREATE TABLE IF NOT EXISTS core_migrations (module TEXT PRIMARY KEY, step INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS core_kv (module TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (module, key));`);
  const q = {
    step: db.prepare('SELECT step FROM core_migrations WHERE module = ?'),
    setStep: db.prepare('INSERT INTO core_migrations VALUES (?, ?) ON CONFLICT(module) DO UPDATE SET step = excluded.step'),
    get: db.prepare('SELECT value FROM core_kv WHERE module = ? AND key = ?'),
    set: db.prepare('INSERT INTO core_kv VALUES (?, ?, ?) ON CONFLICT(module, key) DO UPDATE SET value = excluded.value'),
    del: db.prepare('DELETE FROM core_kv WHERE module = ? AND key = ?'),
    keys: db.prepare('SELECT key FROM core_kv WHERE module = ? ORDER BY key'),
  };
  db.migrate = (module, steps) => db.transaction(() => {
    const done = q.step.get(module)?.step ?? 0;
    for (let i = done; i < steps.length; i++) { typeof steps[i] === 'function' ? steps[i](db) : db.exec(steps[i]); }
    if (steps.length > done) q.setStep.run(module, steps.length);
  })();
  db.kv = (module) => ({
    get: (key, fallback = null) => { const r = q.get.get(module, key); return r ? JSON.parse(r.value) : fallback; },
    set: (key, value) => { q.set.run(module, key, JSON.stringify(value)); },
    delete: (key) => q.del.run(module, key).changes > 0,
    keys: () => q.keys.all(module).map((r) => r.key),
  });
  return db;
}
