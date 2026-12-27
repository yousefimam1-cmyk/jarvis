// Outgoing requests. Links typed by people go through openUrl(): only public addresses, checked at connect time.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns';

export const UA = 'JarvisBot/1.0 (private Discord bot)';
const bad = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) bad.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['2001:db8::', 32], ['2002::', 16], ['2001::', 32]]) bad.addSubnet(a, p, 'ipv6');
const global6 = new net.BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
export function isPublicIp(ip) {
  const v = net.isIP(ip);
  if (v === 4) return !bad.check(ip, 'ipv4');
  return v === 6 && global6.check(ip, 'ipv6') && !bad.check(ip, 'ipv6');
}
export class NetError extends Error { constructor(code, msg) { super(msg ?? code); this.code = code; } }

function guardedLookup(host, opts, cb) {
  dns.lookup(host, { ...opts, all: true }, (e, list) => {
    if (e) return cb(e);
    if (!list.length || list.some((x) => !isPublicIp(x.address))) return cb(new NetError('PRIVATE', 'address is not public'));
    return opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
}
/** GET with redirects. Returns {res, url, headers, status}; the caller reads or destroys res. */
export function openUrl(link, { headers = {}, timeoutMs = 12_000, redirects = 5, lookup = guardedLookup, signal } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(link); } catch { reject(new NetError('BAD_URL')); return; }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) { reject(new NetError('BAD_URL')); return; }
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (lookup === guardedLookup && (net.isIP(host) ? !isPublicIp(host) : /(^|\.)(localhost|local|internal|home|lan)\.?$/i.test(host))) { reject(new NetError('PRIVATE')); return; }
    const req = (u.protocol === 'https:' ? https : http).get(u, { headers: { 'user-agent': UA, accept: '*/*', ...headers }, lookup, signal }, (res) => {
      req.setTimeout(0);
      const { statusCode: status, headers: h } = res;
      if (status >= 300 && status < 400 && h.location) {
        res.destroy();
        if (!redirects) { reject(new NetError('REDIRECTS')); return; }
        let next;
        try { next = new URL(h.location, u).href; } catch { reject(new NetError('BAD_URL')); return; }
        openUrl(next, { headers, timeoutMs, redirects: redirects - 1, lookup, signal }).then(resolve, reject);
        return;
      }
      if (status >= 400) { res.destroy(); reject(new NetError('HTTP', `HTTP ${status}`)); return; }
      resolve({ res, url: u.href, headers: h, status });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new NetError('TIMEOUT')));
    req.on('error', reject);
  });
}
/** Reads a response into memory with a hard limit. */
export async function readAll(res, maxBytes, timeoutMs = 120_000) {
  const timer = setTimeout(() => res.destroy(new NetError('TIMEOUT')), timeoutMs);
  try {
    const parts = []; let n = 0;
    for await (const c of res) { n += c.length; if (n > maxBytes) { res.destroy(); throw new NetError('TOO_BIG'); } parts.push(c); }
    return Buffer.concat(parts);
  } finally { clearTimeout(timer); }
}
/** Official APIs with fixed hosts. */
export async function api(url, { fetchFn = fetch, timeoutMs = 8000, as = 'json', ...init } = {}) {
  const r = await fetchFn(url, { ...init, headers: { 'user-agent': UA, ...init.headers }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) { const e = new NetError('HTTP', `HTTP ${r.status}`); e.status = r.status; e.retryAfter = Number(r.headers?.get?.('retry-after')) || 0; throw e; }
  return as === 'json' ? r.json() : r.text();
}
