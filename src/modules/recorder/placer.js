// Decides where on the timeline a packet belongs.
// Inside speech the sender's own clock (RTP timestamp) is exact, network jitter does not matter.
// After a pause the arrival time counts, because some clients stop their clock while they are silent.
import { GRID, RATE } from './ogg.js';
const isSilence = (p) => p.length === 3 && p[0] === 0xf8 && p[1] === 0xff && p[2] === 0xfe;
const PAUSE = RATE / 10;            // no packet for 100 ms
const SMALL = RATE * 0.04;
const HUGE = RATE;                  // more than 1 s away from the arrival time: the sender's clock jumped
const snap = (x) => Math.round(x / GRID) * GRID;

export class Placer {
  constructor() { this.reset(); }
  /** After a network drop or a new connection. */
  reset() { this.last = null; }
  /** arrival: samples since the start. Returns the position in samples. */
  place(packet, arrival, { timestamp, ssrc }) {
    const l = this.last;
    let pos;
    if (!l || l.ssrc !== ssrc) { pos = snap(arrival); this.drift = 0; } else {
      pos = l.pos + ((timestamp - l.timestamp) | 0);       // |0 : the 32-bit clock may wrap around
      const off = arrival - pos;
      const pause = arrival - l.arrival > PAUSE;
      if (Math.abs(off) > HUGE || (pause && l.silent && Math.abs(off) > SMALL)) { pos = snap(arrival); this.drift = 0; } else {
        // Two clocks are never equally fast: follow the average slowly, in 20 ms steps.
        this.drift += (Math.max(-RATE / 10, Math.min(RATE / 10, off)) - this.drift) / 250;
        if (Math.abs(this.drift) > SMALL) { const step = Math.trunc(this.drift / 960) * 960; pos += step; this.drift -= step; }
      }
      pos = snap(pos);
    }
    this.last = { pos, timestamp, ssrc, arrival, silent: isSilence(packet) };
    return pos;
  }
}
