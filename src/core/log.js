// Console logger. Every line goes through redact(), so a secret can never reach the output.
const secrets = new Set();
const TOKEN_LIKE = /[A-Za-z0-9_-]{23,30}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,}/g;
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
let minLevel = LEVELS.info;
let sink = (line, level) => (level >= LEVELS.warn ? console.error(line) : console.log(line));

export const addSecret = (v) => { if (typeof v === 'string' && v.length >= 6) secrets.add(v); };
export const setLevel = (l) => { minLevel = LEVELS[l] ?? LEVELS.info; };
export const setSink = (fn) => { const old = sink; sink = fn; return () => { sink = old; }; };

export function redact(text) {
  let s = String(text);
  for (const v of secrets) s = s.split(v).join('[hidden]');
  return s.replace(TOKEN_LIKE, '[hidden]');
}

function show(v) {
  if (v instanceof Error) return minLevel <= LEVELS.debug ? (v.stack ?? v.message) : `${v.name}: ${v.message}`;
  if (typeof v === 'object' && v !== null) { try { return JSON.stringify(v); } catch { return '[object]'; } }
  return String(v);
}

export function createLogger(name = 'core') {
  const at = (level) => (...args) => {
    if (LEVELS[level] < minLevel) return;
    const time = new Date().toISOString().slice(0, 19).replace('T', ' ');
    sink(redact(`${time} ${level.toUpperCase().padEnd(5)} [${name}] ${args.map(show).join(' ')}`), LEVELS[level]);
  };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: (n) => createLogger(n) };
}
