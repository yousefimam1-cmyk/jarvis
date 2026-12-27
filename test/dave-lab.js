// A tiny stand-in for Discord's voice server: real DAVE/MLS groups between real davey sessions, no network.
// It signs "add this person" proposals the way the voice gateway does, so encryption and key changes are real.
import { generateKeyPairSync, sign, createCipheriv, randomBytes } from 'node:crypto';
import davey from '@snazzah/davey';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const vec = (b) => { const n = b.length; return Buffer.concat([n < 64 ? Buffer.from([n]) : n < 16384 ? u16(0x4000 | n) : u32((0x80000000 | n) >>> 0), b]); };

export class DaveLab {
  constructor(channelId = '900000000000000001') {
    this.channelId = channelId;
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.key = privateKey;
    const jwk = publicKey.export({ format: 'jwk' });
    const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
    this.external = Buffer.concat([vec(point), u16(1), vec(Buffer.from('gateway'))]);
    this.members = new Map();
    this.epoch = 0;
  }
  session(userId) { const s = new davey.DAVESession(1, userId, this.channelId); s.setExternalSender(this.external); return s; }
  /** A person who is alone in the channel (first member). */
  first(userId) { const s = this.session(userId); s.getSerializedKeyPackage(); this.members.set(userId, s); return s; }
  proposal(keyPackage) {
    const content = Buffer.concat([vec(u64(this.channelId)), u64(this.epoch), Buffer.from([2]), u32(0), vec(Buffer.alloc(0)), Buffer.from([2]), u16(1), keyPackage]);
    const head = Buffer.concat([u16(1), u16(1)]);
    const toSign = Buffer.concat([vec(Buffer.from('MLS 1.0 FramedContentTBS')), vec(Buffer.concat([head, content]))]);
    return Buffer.concat([head, content, vec(sign('sha256', toSign, this.key))]);
  }
  /** Adds somebody to the group. Existing members process the commit; returns {commit, welcome}. */
  add(userId, keyPackage) {
    const p = vec(this.proposal(keyPackage));
    const ids = [...this.members.keys(), userId];
    let out = null;
    for (const s of this.members.values()) { const r = s.processProposals(0, p, ids); out ??= r; }
    for (const s of this.members.values()) s.processCommit(out.commit);
    this.epoch++;
    return out;
  }
  join(userId) { const s = this.session(userId); const { welcome } = this.add(userId, s.getSerializedKeyPackage()); s.processWelcome(welcome); this.members.set(userId, s); return s; }
}

/** The outer (transport) layer: an RTP packet like the ones Discord sends. */
export class Rtp {
  constructor(key = randomBytes(32)) { this.key = key; this.n = 0; }
  packet({ ssrc, seq, ts, payload, ext = false, padding = 0 }) {
    const h = Buffer.alloc(ext ? 16 : 12);
    h[0] = 0x80 | (ext ? 0x10 : 0) | (padding ? 0x20 : 0); h[1] = 120; h.writeUInt16BE(seq & 0xffff, 2); h.writeUInt32BE(ts >>> 0, 4); h.writeUInt32BE(ssrc, 8);
    let body = payload;
    if (ext) { h.writeUInt16BE(0xbede, 12); h.writeUInt16BE(2, 14); body = Buffer.concat([Buffer.from([0x51, 1, 2, 3, 0x91, 4, 5, 6]), payload]); }
    if (padding) { const p = Buffer.alloc(padding); p[padding - 1] = padding; body = Buffer.concat([body, p]); }
    const nonce = Buffer.alloc(12); nonce.writeUInt32LE(++this.n, 0);
    const c = createCipheriv('aes-256-gcm', this.key, nonce); c.setAAD(h);
    return Buffer.concat([h, c.update(body), c.final(), c.getAuthTag(), nonce.subarray(0, 4)]);
  }
}
