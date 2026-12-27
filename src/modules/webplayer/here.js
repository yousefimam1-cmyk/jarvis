// The personal list for "play here from YouTube". The server holds the list; exactly one of the person's open pages holds the player.
const MAX = 100;
const bare = ({ v, title, channel, d, kind }) => ({ v, title, channel, d, kind });

export class Here {
  constructor(send) { this.send = send; this.list = []; this.i = -1; this.s = 'idle'; this.loop = 'off'; this.vol = 100; this.seq = 0; this.fails = 0; this.pages = new Set(); this.active = null; }
  open(page) { this.pages.add(page); }
  close(page) { this.pages.delete(page); if (this.active === page) { this.active = null; if (this.s === 'playing') this.s = 'paused'; this.share(); } }
  get cur() { return this.list[this.i] ?? null; }
  view(page) { return { t: 'here', list: this.list, i: this.i, s: this.s, loop: this.loop, vol: this.vol, seq: this.seq, mine: this.active === page }; }
  share() { for (const p of this.pages) this.send(p, this.view(p)); }
  target() { if (!this.active || !this.pages.has(this.active)) this.active = [...this.pages].at(-1) ?? null; return this.active; }
  tell(c, value) { const p = this.target(); if (p) this.send(p, { t: 'do', c, value, seq: this.seq }); return Boolean(p); }
  claim(page) { if (this.active === page) return; if (this.active && this.pages.has(this.active)) this.send(this.active, { t: 'do', c: 'drop' }); this.active = page; }
  add(items, { play = false } = {}) {
    const room = MAX - this.list.length + (play ? 1 : 0);
    const add = items.slice(0, Math.max(0, room)).map(bare);
    if (!add.length) return 0;
    if (play) { this.list.splice(this.i + 1, 0, ...add); this.list.length = Math.min(this.list.length, MAX); this.go(this.i + 1); } else { this.list.push(...add); this.share(); }
    return add.length;
  }
  go(i) {
    if (!this.list[i]) { this.i = this.list.length ? Math.min(Math.max(i, 0), this.list.length - 1) : -1; this.s = 'idle'; this.seq++; this.tell('stop'); this.share(); return false; }
    this.i = i; this.s = 'playing'; this.seq++;
    this.target(); this.share();
    this.tell('load', this.list[i].v);
    return true;
  }
  next(auto = false) {
    if (auto && this.loop === 'track' && this.cur) return this.go(this.i);
    if (this.i + 1 >= this.list.length && this.loop === 'queue' && this.list.length) return this.go(0);
    return this.go(this.i + 1);
  }
  remove(i, v) {
    if (this.list[i]?.v !== v) return false;
    this.list.splice(i, 1);
    if (i === this.i) { if (this.list[i]) this.go(i); else this.go(this.list.length); } else { if (i < this.i) this.i--; this.share(); }
    return true;
  }
  shuffle() { const rest = this.list.splice(this.i + 1); for (let k = rest.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [rest[k], rest[j]] = [rest[j], rest[k]]; } this.list.push(...rest); this.share(); }
  clear() { this.list = []; this.i = -1; this.s = 'idle'; this.seq++; this.tell('stop'); this.share(); }
  /** What the player on the page reports. Old reports (another song by now) are ignored. */
  event(page, { seq, s, code }) {
    if (page !== this.active || seq !== this.seq) return null;
    if (s === 'playing' || s === 'paused') { if (s === 'playing') this.fails = 0; if (this.s !== s) { this.s = s; this.share(); } return null; }
    if (s === 'ended') { this.next(true); return null; }
    if (s === 'error') {
      const bad = this.cur; if (bad) bad.bad = [101, 150].includes(code) ? 'embed' : 'gone';
      this.fails++;
      if (this.fails < 3 && this.i + 1 < this.list.length) this.go(this.i + 1); else { this.fails = 0; this.s = 'idle'; this.tell('stop'); this.share(); }
      return bad;
    }
    return null;
  }
}
