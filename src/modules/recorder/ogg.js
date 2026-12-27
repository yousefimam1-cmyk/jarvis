// Writes received Opus packets into an .ogg file without re-encoding. Position 0 = start of the recording.
// Data goes to disk about once per second in complete pages, so a crash loses at most the last seconds.
import fs from 'node:fs';
import { packetSamples } from '../../core/opus.js';

const PRE_SKIP = 312;                       // encoder delay (6.5 ms): players skip it, so sound lands exactly where it was
const S20 = Buffer.from([0xf8, 0xff, 0xfe]);                                   // 20 ms of silence
const S120 = Buffer.concat([Buffer.from([0xfb, 0x06]), ...Array(6).fill(Buffer.from([0xff, 0xfe]))]);   // 120 ms
const S2_5 = Buffer.from([0xe0, 0xff, 0xfe]);                                  // 2.5 ms
export const GRID = 120;                    // samples; every position is a multiple of 2.5 ms
export const RATE = 48000;

const CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) { let r = i << 24; for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; CRC[i] = r >>> 0; }
export function crc(buf) { let c = 0; for (let i = 0; i < buf.length; i++) c = ((c << 8) ^ CRC[(c >>> 24) ^ buf[i]]) >>> 0; return c; }

export class OggTrack {
  constructor(file, { serial = (Math.random() * 2 ** 32) >>> 0, io = fs } = {}) {
    this.io = io;
    this.file = file;
    this.fd = io.openSync(file, 'wx');
    this.serial = serial;
    this.seq = 0;
    this.pos = 0;                             // samples written, silence included
    this.packets = []; this.segs = 0;         // the page that is being filled
    this.dirty = false; this.syncing = false; this.closed = false;
    const head = Buffer.alloc(19);
    head.write('OpusHead'); head[8] = 1; head[9] = 2; head.writeUInt16LE(PRE_SKIP, 10); head.writeUInt32LE(RATE, 12);
    const vendor = 'Jarvis';
    const tags = Buffer.alloc(8 + 4 + vendor.length + 4);
    tags.write('OpusTags'); tags.writeUInt32LE(vendor.length, 8); tags.write(vendor, 12);
    this.page([head], 0, 2);
    this.page([tags], 0, 0);
  }
  page(packets, granule, flags) {
    const table = [];
    for (const p of packets) { let n = p.length; while (n >= 255) { table.push(255); n -= 255; } table.push(n); }
    const h = Buffer.alloc(27 + table.length);
    h.write('OggS'); h[5] = flags; h.writeBigInt64LE(BigInt(granule), 6);
    h.writeUInt32LE(this.serial, 14); h.writeUInt32LE(this.seq++, 18); h[26] = table.length; h.set(table, 27);
    const buf = Buffer.concat([h, ...packets]);
    buf.writeUInt32LE(crc(buf), 22);
    for (let off = 0; off < buf.length;) off += this.io.writeSync(this.fd, buf, off, buf.length - off);
    this.dirty = true;
  }
  add(p, samples) {
    const need = Math.floor(p.length / 255) + 1;
    if (this.segs + need > 255) this.flush();
    this.packets.push(p); this.segs += need; this.pos += samples;
  }
  /** Silence up to this position (rounded down to 2.5 ms). */
  padTo(samples) {
    let n = Math.floor((samples - this.pos) / GRID);
    for (; n >= 48; n -= 48) this.add(S120, 5760);
    for (; n >= 8; n -= 8) this.add(S20, 960);
    for (; n > 0; n--) this.add(S2_5, GRID);
  }
  /** A packet that starts at this position. false: too late (that time is already written) or not valid. */
  write(p, at) {
    const len = packetSamples(p);
    if (!len || at < this.pos) return false;
    this.padTo(at);
    this.add(Buffer.from(p), len);            // a copy: the original may be part of a bigger network buffer
    return true;
  }
  flush(flags = 0, granule = this.pos) {
    if (!this.packets.length) return;
    const p = this.packets;
    this.packets = []; this.segs = 0;
    this.page(p, granule, flags);
  }
  /** Ask the disk to really store it (power cut). Never two at a time. */
  sync() {
    if (!this.dirty || this.syncing || this.closed) return;
    this.dirty = false; this.syncing = true;
    this.io.fsync(this.fd, () => { this.syncing = false; if (this.closed) this.reallyClose(); });
  }
  /** Ends the file at exactly this length. */
  finish(samples) {
    if (this.closed) return;
    const end = samples + PRE_SKIP;
    this.padTo(Math.max(this.pos + GRID, Math.ceil(end / GRID) * GRID));
    const inPage = this.packets.reduce((a, p) => a + packetSamples(p), 0);
    this.flush(4, Math.max(this.pos - inPage, Math.min(end, this.pos)));
    try { this.io.fsyncSync(this.fd); } catch { /* not supported on every file system */ }
    this.close();
  }
  close() { if (this.closed) return; this.closed = true; if (!this.syncing) this.reallyClose(); }
  reallyClose() { if (this.fd !== null) { const fd = this.fd; this.fd = null; this.io.closeSync(fd); } }
}

/** After a crash: cut a half-written page at the end. Returns the length in samples, or null if it is not one of our files. */
export function repair(file) {
  const fd = fs.openSync(file, 'r+');
  try {
    const size = fs.fstatSync(fd).size;
    const chunk = Buffer.alloc(65307);
    let off = 0; let good = 0; let granule = 0;
    while (off < size) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, off);
      if (n < 27 || chunk.toString('latin1', 0, 4) !== 'OggS') break;
      const segs = chunk[26];
      if (n < 27 + segs) break;
      let len = 27 + segs;
      for (let i = 0; i < segs; i++) len += chunk[27 + i];
      if (n < len) break;
      const page = Buffer.from(chunk.subarray(0, len));
      const want = page.readUInt32LE(22);
      page.writeUInt32LE(0, 22);
      if (crc(page) !== want) break;
      granule = Number(page.readBigInt64LE(6));
      off += len; good = off;
    }
    if (!good) return null;
    if (good < size) fs.ftruncateSync(fd, good);
    return Math.max(0, granule - PRE_SKIP);
  } finally { fs.closeSync(fd); }
}
