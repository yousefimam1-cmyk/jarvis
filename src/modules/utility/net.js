// Outside services. Only fixed or owner-configured hosts are ever contacted.
import net from 'node:net';

export async function getJson(url, { fetchFn = fetch, headers, body, timeout = 8000 } = {}) {
  const res = await fetchFn(url, {
    method: body ? 'POST' : 'GET', headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

const varint = (n) => { const out = []; let v = n >>> 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); return Buffer.from(out); };
const readVarint = (buf, at) => { let n = 0; for (let i = 0; i < 5; i++) { const b = buf[at + i]; if (b === undefined) return null; n |= (b & 0x7f) << (7 * i); if (!(b & 0x80)) return [n, at + i + 1]; } return null; };
const packet = (...parts) => { const body = Buffer.concat(parts); return Buffer.concat([varint(body.length), body]); };

/** Minecraft Java "server list ping". */
export function mcPing(host, port = 25565, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    let buf = Buffer.alloc(0);
    const end = (err, v) => { sock.destroy(); err ? reject(err) : resolve(v); };
    sock.setTimeout(timeout, () => end(new Error('timeout')));
    sock.on('error', (e) => end(e));
    sock.on('close', () => reject(new Error('closed')));
    sock.on('connect', () => {
      const h = Buffer.from(host);
      const p = Buffer.alloc(2); p.writeUInt16BE(port);
      sock.write(Buffer.concat([packet(varint(0), varint(767), varint(h.length), h, p, varint(1)), packet(varint(0))]));
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length > 1 << 20) return end(new Error('too big'));
      const len = readVarint(buf, 0);
      if (!len || buf.length < len[1] + len[0]) return;
      try {
        const id = readVarint(buf, len[1]);
        const str = readVarint(buf, id[1]);
        const json = JSON.parse(buf.subarray(str[1], str[1] + str[0]).toString('utf8'));
        end(null, { online: json.players?.online ?? 0, max: json.players?.max ?? 0, version: String(json.version?.name ?? '').slice(0, 40) });
      } catch (e) { end(e); }
    });
  });
}
