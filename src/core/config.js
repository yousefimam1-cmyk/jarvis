// config.json (settings, no secrets) and .env (secrets only).
import fs from 'node:fs';
import path from 'node:path';
import { addSecret } from './log.js';

export const DEFAULTS = {
  owner_ids: [],          // extra owners; the Discord server owner always counts
  mod_role_ids: [],       // roles that count as "mod"
  guild_ids: [],          // if set, Jarvis works only in these servers
  language: 'ar',
  log_level: 'info',
  data_dir: 'data',
  modules: {},
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
export function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) {
    if (k === '__proto__' || k === 'constructor') continue;
    out[k] = isObj(v) && isObj(base?.[k]) ? merge(base[k], v) : v;
  }
  return out;
}

function readText(file) { // tolerates a BOM and UTF-16 files
  const b = fs.readFileSync(file);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  return b.toString('utf8').replace(/^\uFEFF/, '');
}

export function loadConfig(root) {
  const file = path.join(root, 'config.json');
  let user = {};
  if (fs.existsSync(file)) {
    try { user = JSON.parse(readText(file)); } catch (e) { throw new Error(`config.json is not valid JSON: ${e.message}`); }
  }
  const cfg = merge(DEFAULTS, user);
  for (const k of ['owner_ids', 'mod_role_ids', 'guild_ids']) {
    if (!Array.isArray(cfg[k]) || cfg[k].some((x) => !/^\d{15,21}$/.test(String(x)) || typeof x !== 'string')) {
      throw new Error(`config.json: ${k} must be a list of Discord IDs in quotes`);
    }
  }
  cfg.data_dir = path.resolve(root, cfg.data_dir);
  return cfg;
}

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m) continue;
    let v = m[2];
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1); else v = v.replace(/\s+#.*$/, '');
    if (v) out[m[1]] = v;
  }
  return out;
}

/** Secrets from .env; real environment variables (systemd, Docker) win. Not copied to process.env. */
export function loadEnv(root, names) {
  const file = path.join(root, '.env');
  const parsed = fs.existsSync(file) ? parseEnv(readText(file)) : {};
  const out = {};
  for (const n of names) {
    const v = process.env[n] || parsed[n];
    if (v) { out[n] = v; addSecret(v); }
  }
  return out;
}
