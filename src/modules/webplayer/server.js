// HTTP + one websocket, on localhost only. The page is static; everything personal goes over the websocket after login.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { WebSocketServer } from 'ws';
import { limiter } from './auth.js';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const FILES = ['index.html', 'privacy.html', 'app.js', 'app.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'yt.png'];

export function csp(wsOrigin) {
  return ["default-src 'none'", "script-src 'self' https://www.youtube.com", "style-src 'self'", "img-src 'self' https://i.ytimg.com", `connect-src 'self' ${wsOrigin}`,
    'frame-src https://www.youtube.com', "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ');
}
export function loadFiles(dir) {
  const out = new Map();
  for (const f of FILES) {
    const file = path.join(dir, f); if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file), ext = path.extname(f), text = ext !== '.png';
    const x = { raw, br: text && brotliCompressSync(raw), gz: text && gzipSync(raw), type: TYPES[ext], etag: `"${createHash('sha256').update(raw).digest('base64url').slice(0, 16)}"` };
    out.set(f === 'index.html' ? '/' : f === 'privacy.html' ? '/privacy' : `/${f}`, x);
  }
  return out;
}
const cookies = (h = '') => Object.fromEntries(h.split(';').map((c) => { const i = c.indexOf('='); return i < 0 ? ['', ''] : [c.slice(0, i).trim(), c.slice(i + 1).trim()]; }));
export const COOKIE = '__Host-jarvis';

/** origins(): the allowed page addresses right now. onPage(ws, session) wires a logged-in page. */
export function createServer({ dir, auth, origins, onPage, log, sessionMs, ipHeader = null, perUser = 5, perServer = 100 }) {
  const files = loadFiles(dir);
  const loginAll = limiter({ burst: 60, perSec: 1 }), loginIp = limiter({ burst: 8, perSec: 0.1 }), get = limiter({ burst: 120, perSec: 5 }), upgrade = limiter({ burst: 15, perSec: 0.5 });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const ip = (req) => String((ipHeader && req.headers[ipHeader]) || req.socket.remoteAddress).slice(0, 64);
  const goodOrigin = (req) => { const o = req.headers.origin; return Boolean(o) && origins().includes(o) && new URL(o).host === req.headers.host; };

  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 10_000, headersTimeout: 8000 }, (req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    const wsOrigin = (origins().find((o) => { try { return new URL(o).host === req.headers.host; } catch { return false; } }) ?? '').replace(/^http/, 'ws');
    res.setHeader('content-security-policy', csp(wsOrigin));
    res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');        // YouTube's player needs the origin (error 153 without it)
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('cross-origin-opener-policy', 'same-origin');
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    if (wsOrigin.startsWith('wss')) res.setHeader('strict-transport-security', 'max-age=15552000');
    const end = (code, body = '', h = {}) => { res.writeHead(code, { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8', ...h }); res.end(body); };
    if (!wsOrigin && url !== '/healthz') { end(421, 'unknown host'); return; }   // stops DNS rebinding
    if (!get(ip(req))) { end(429, 'slow down', { 'retry-after': '5' }); return; }

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (url === '/healthz') { end(200, 'ok'); return; }
      const f = files.get(url);
      if (!f) { end(404, 'not found'); return; }
      const h = { 'content-type': f.type, 'cache-control': 'no-cache', etag: f.etag, vary: 'accept-encoding' };
      if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, h); res.end(); return; }
      const accept = req.headers['accept-encoding'] ?? '';
      let body = f.raw;
      if (f.br && /\bbr\b/.test(accept)) { body = f.br; h['content-encoding'] = 'br'; } else if (f.gz && /\bgzip\b/.test(accept)) { body = f.gz; h['content-encoding'] = 'gzip'; }
      res.writeHead(200, { ...h, 'content-length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    if (req.method !== 'POST' || !['/login', '/logout'].includes(url)) { end(405); return; }
    if (!goodOrigin(req) || req.headers['content-type'] !== 'application/json') { end(403, 'wrong origin'); return; }
    if (url === '/login' && (!loginAll('all') || !loginIp(ip(req)))) { end(429, 'slow down', { 'retry-after': '30' }); return; }
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 512) req.destroy(); });
    req.on('end', () => {
      if (url === '/logout') {
        const s = auth.session(cookies(req.headers.cookie)[COOKIE]);
        if (s) { auth.end(s.hash); for (const ws of wss.clients) if (ws.sid === s.hash) ws.close(4401); }
        end(204, '', { 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict` });
        return;
      }
      let token; try { token = JSON.parse(body).token; } catch { /* below */ }
      const r = auth.login(token);
      if (!r) { end(401, 'bad link'); return; }
      log.info(`web login: ${r.userId}`);
      end(204, '', { 'set-cookie': `${COOKIE}=${r.secret}; Path=/; Max-Age=${Math.floor(sessionMs / 1000)}; Secure; HttpOnly; SameSite=Strict` });
    });
  });
  server.on('clientError', (_e, s) => { if (s.writable) s.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });

  server.on('upgrade', (req, socket, head) => {
    const no = (t) => { socket.end(`HTTP/1.1 ${t}\r\nConnection: close\r\n\r\n`); };
    socket.on('error', () => {});
    if (req.url !== '/ws') { no('404 Not Found'); return; }
    if (!goodOrigin(req)) { no('403 Forbidden'); return; }
    if (!upgrade(ip(req))) { no('429 Too Many Requests'); return; }
    const s = auth.session(cookies(req.headers.cookie)[COOKIE]);
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => {});
      if (!s) { ws.close(4401, 'login'); return; }                                  // the page then shows how to get a link
      const mine = [...wss.clients].filter((c) => c.uid === s.user_id);
      if (mine.length >= perUser) mine[0].close(4408, 'too many pages');
      if (wss.clients.size > perServer) { ws.close(4408, 'full'); return; }
      ws.sid = s.hash; ws.uid = s.user_id; ws.alive = true;
      ws.on('pong', () => { ws.alive = true; });
      Promise.resolve(onPage(ws, s)).catch((e) => { log.error('web page:', e); ws.close(1011); });
    });
  });
  const beat = setInterval(() => { for (const ws of wss.clients) { if (!ws.alive || (ws.uid && !auth.alive(ws.sid))) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 30_000);
  beat.unref();
  return {
    server, wss,
    listen: (port, host) => new Promise((ok, no) => { server.once('error', no); server.listen(port, host, () => { server.off('error', no); ok(server.address().port); }); }),
    kick(userId) { for (const ws of wss.clients) if (ws.uid === userId) ws.close(4401, 'login'); },
    async close() { clearInterval(beat); for (const ws of wss.clients) ws.terminate(); server.closeAllConnections(); await new Promise((r) => { server.close(r); }); },
  };
}
