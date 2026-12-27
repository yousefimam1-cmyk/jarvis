'use strict';
// No framework and no polling. One websocket, a list that only builds the visible rows, and a YouTube player that exists only while it is used.
const $ = (id) => document.getElementById(id), D = document;
const store = (() => { try { return JSON.parse(localStorage.j || '{}'); } catch { return {}; } })();
const save = () => { try { localStorage.j = JSON.stringify(store); } catch { /* private window */ } };
store.lite ??= true; store.mode ??= 'call'; store.filter ??= 'song';
const el = (tag, props = {}, ...kids) => { const e = Object.assign(D.createElement(tag), props); e.append(...kids.filter((k) => k !== null && k !== undefined)); return e; };
const NS = 'http://www.w3.org/2000/svg';
const icon = (n) => { const s = D.createElementNS(NS, 'svg'), u = D.createElementNS(NS, 'use'); u.setAttribute('href', `#i-${n}`); s.append(u); return s; };
const time = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const mus = (v) => `https://music.youtube.com/watch?v=${encodeURIComponent(v)}`;
const musFind = (q) => `https://music.youtube.com/search?q=${encodeURIComponent(q)}`;

// ---------- connection ----------
let ws, seqNo = 0, tries = 0, me = null, call = { t: 'call' }, here = { list: [], i: -1, s: 'idle', loop: 'off', vol: 100, seq: 0 }, callAt = 0, sayTimer, retry;
const waits = new Map();
function say(text, link) {
  clearTimeout(sayTimer);
  $('say').replaceChildren(text ?? '', ...(link ? [' ', el('a', { href: link, target: '_blank', rel: 'noopener', textContent: 'افتح في YouTube Music' })] : []));
  if (text) sayTimer = setTimeout(() => $('say').replaceChildren(), link ? 20000 : 5000);
}
function ask(o, args = {}) {
  return new Promise((ok) => {
    if (ws?.readyState !== 1) { say('مفيش اتصال بـ Jarvis.'); ok({ ok: false }); return; }
    const n = ++seqNo; waits.set(n, ok);
    ws.send(JSON.stringify({ ...args, o, n }));
  });
}
const act = async (o, args) => { const r = await ask(o, args); if (r.say) say(r.say); return r; };
function connect() {
  clearTimeout(retry);
  ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`);
  ws.onopen = () => { tries = 0; };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 're') { waits.get(m.n)?.(m); waits.delete(m.n); return; }
    if (m.t === 'hi') { const first = !me; me = m; if (first) start(); else if (!$('app').hidden) tabs(); return; }
    if (m.t === 'call') { const n = call.n; call = m; callAt = Date.now(); draw(); if (store.mode === 'call' && store.tab === 'next' && (n !== m.n || L.head !== m.next?.t)) fill(); return; }
    if (m.t === 'here') { here = m; draw(); if (store.mode === 'here' && store.tab === 'next') fill(); return; }
    if (m.t === 'do') { P.command(m); return; }
    if (m.t === 'say') { if (m.q && !me.key) { say(m.say, musFind(m.q)); } else say(m.say); }
  };
  ws.onclose = (e) => {
    for (const w of waits.values()) w({ ok: false }); waits.clear();
    P.drop();
    if (e.code === 4401) { me = null; login(); return; }
    if (e.code === 4408) { say('مفتوح في صفحات كتير. اقفل واحدة وحدث الصفحة.'); return; }
    say('الاتصال قطع، بحاول تاني...');
    retry = setTimeout(connect, Math.min(60000, 1000 * 2 ** tries++) + Math.random() * 1000);
  };
}
function card(...kids) { $('app').hidden = true; $('card').hidden = false; $('card').replaceChildren(...kids); }
function login(bad) {
  card(el('h2', { textContent: bad ? 'اللينك ده خلص' : 'ادخل من ديسكورد' }), el('p', { textContent: 'اكتب الأمر ده في السيرفر، وJarvis هيبعتلك لينك ليك لوحدك:' }), el('p', {}, el('kbd', { textContent: '/web' })), el('p', { textContent: 'اللينك بيشتغل مرة واحدة ولمدة دقايق. بعدها الجهاز ده بيفضل داخل.' }));
}

// ---------- YouTube's own player: always whole, visible and uncovered; paused when the page is hidden ----------
const P = {
  pl: null, v: null, seq: 0, want: null, ready: false, timer: 0, io: null, token: 0,
  load() {
    return this.api ??= new Promise((ok, no) => {
      window.onYouTubeIframeAPIReady = ok;
      D.head.append(el('script', { src: 'https://www.youtube.com/iframe_api', onerror: no }));
      setTimeout(no, 20000);
    });
  },
  async play(v, at = 0) {
    this.v = v; this.want = null; clearTimeout(this.timer);
    if (D.hidden) { this.want = { v, at }; return; }                       // it may not start before it can be seen
    if (this.pl) { if (this.ready) this.pl.loadVideoById({ videoId: v, startSeconds: at }); else this.want = { v, at }; return; }
    const token = ++this.token;
    try { await this.load(); } catch { if (token === this.token) { this.drop(); say('مشغل YouTube مش بيفتح دلوقتي.', mus(v)); } return; }
    if (token !== this.token) return;
    const box = el('div'); $('slot').replaceChildren(box); $('slot').className = '';
    this.pl = new YT.Player(box, {
      width: '100%', height: '100%', videoId: v, playerVars: { autoplay: 1, playsinline: 1, hl: 'ar', start: Math.floor(at), origin: location.origin },
      events: {
        onReady: () => { this.ready = true; this.pl.setVolume(here.vol); if (this.want) { const w = this.want; this.play(w.v, w.at); } },
        onStateChange: (e) => this.state(e.data), onError: (e) => this.error(e.data),
        onAutoplayBlocked: () => { say('دوس تشغيل على المشغل.'); this.rest(); },
      },
    });
    this.io = new IntersectionObserver(([x]) => { if (this.ready && x.intersectionRatio < 0.5 && this.on) { this.pl.pauseVideo(); this.warned = true; say('وقفت: مشغل YouTube لازم يبقى باين.'); } }, { threshold: [0.5] });
    this.io.observe($('slot'));
  },
  state(n) {
    this.on = n === 1 || n === 3;
    if (n === 1) { clearTimeout(this.timer); if (D.hidden) { this.pl.pauseVideo(); return; } this.back = false; if (this.warned) { this.warned = false; say(''); } this.tell('playing'); }
    if (n === 2) { this.rest(); if (!this.back) this.tell('paused'); }
    if (n === 0) { this.rest(); this.tell('ended'); }
    clock();
  },
  error(code) { const v = this.v; this.on = false; this.rest(); ask('here.ev', { seq: this.seq, s: 'error', code }).then((r) => { if (r.say) say(r.say, mus(v)); }); },
  tell(s) { ask('here.ev', { seq: this.seq, s }); },
  pos() { try { return this.ready ? this.pl.getCurrentTime() || 0 : this.at || 0; } catch { return 0; } },
  len() { try { return this.ready ? this.pl.getDuration() || 0 : 0; } catch { return 0; } },
  rest() { clearTimeout(this.timer); this.timer = setTimeout(() => this.drop(), 60000); },      // 60 s of silence: free all its memory
  resume() { if (this.pl && this.ready) this.pl.playVideo(); else if (this.v) this.play(this.v, this.at || 0); else if (here.i >= 0) ask('here.take'); },
  drop() {
    this.token++; clearTimeout(this.timer); this.io?.disconnect(); this.io = null;
    if (this.pl) { this.at = this.pos(); try { this.pl.destroy(); } catch { /* already gone */ } }
    this.pl = null; this.ready = false; this.on = false;
    if (this.api) {
      this.api = null;
      for (const s of D.querySelectorAll('script[src*="youtube.com"]')) s.remove();
      for (const k of Object.keys(window)) if (/^(YT|yt|onYTReady|onYouTube)/.test(k)) { try { delete window[k]; } catch { window[k] = undefined; } }
    }
    slot(); clock();
  },
  command({ c, value, seq }) {
    if (c === 'load') { this.seq = seq; this.at = 0; if (store.mode !== 'here') mode('here', true); this.play(value); return; }
    if (c === 'stop' || c === 'drop') { this.v = null; this.at = 0; this.want = null; this.back = false; this.drop(); return; }
    if (c === 'resume') { this.resume(); return; }
    if (!this.ready) return;
    if (c === 'pause') this.pl.pauseVideo();
    if (c === 'vol') this.pl.setVolume(value);
    if (c === 'seek') this.pl.seekTo(value, true);
  },
};
D.addEventListener('visibilitychange', () => {
  if (D.hidden) { if (P.on) { P.back = true; P.pl.pauseVideo(); P.rest(); } clock(); return; }
  if (dirty) draw();
  if (P.want) { const w = P.want; P.play(w.v, w.at); } else if (P.back) { P.back = false; P.resume(); say('كملت. YouTube بيقف لما الصفحة تختفي.'); }
  clock();
});

// ---------- now playing ----------
let dirty = false, tick = 0, drag = false;
function slot() {
  const s = $('slot'); if (P.pl) return;
  s.className = 'tape'; s.replaceChildren();
}
const playing = () => (store.mode === 'here' ? here.s === 'playing' : Boolean(call.cur) && !call.paused);
const at = () => (store.mode === 'here' ? P.pos() : call.pos + (playing() ? (Date.now() - callAt) / 1000 : 0));
const length = () => (store.mode === 'here' ? P.len() || here.list[here.i]?.d || 0 : call.cur?.d || 0);
function bar() {
  if (drag) return;
  const n = length(), p = n ? Math.min(at(), n) : at();
  $('pos').textContent = time(p); $('dur').textContent = n ? time(n) : ''; $('seek').max = Math.max(1, Math.floor(n)); $('seek').value = Math.floor(p);
}
function clock() {                                                 // one text update a second, only while something plays and somebody looks
  const need = !D.hidden && me && !$('app').hidden && playing();
  if (need && !tick) tick = setInterval(bar, 1000);
  if (!need && tick) { clearInterval(tick); tick = 0; }
  if (!D.hidden && me) bar();
}
function draw() {
  if (D.hidden) { dirty = true; return; }
  dirty = false;
  if (!me) return;
  const h = store.mode === 'here', c = h ? here.list[here.i] : call.cur, on = playing();
  $('title').textContent = c ? (h ? c.title : c.t) : h ? 'اختار أغنية' : call.off ? 'الموسيقى مقفولة' : 'الروم هادية';
  $('sub').replaceChildren();
  if (h) $('sub').textContent = c ? (here.mine || here.s === 'idle' ? c.channel : `${c.channel} · على جهاز تاني`) : 'من مشغل YouTube، على الجهاز ده بس';
  else if (c) {
    $('sub').append([c.now || c.a, call.room && `روم ${call.room}`, c.by && `طلبها ${c.by}`].filter(Boolean).join(' · '));
    if (c.page && c.src !== 'library') $('sub').append(' · ', el('a', { href: c.page, target: '_blank', rel: 'noopener', textContent: { audius: 'Audius', jamendo: 'Jamendo', archive: 'Internet Archive', radio: 'موقع المحطة' }[c.src] ?? 'المصدر' }));
  } else $('sub').textContent = 'اختار أغنية وJarvis يشغلها في الروم اللي إنت فيها';
  $('u-play').setAttribute('href', on ? '#i-pause' : '#i-play');
  const loop = h ? here.loop : call.loop;
  $('b-loop').setAttribute('aria-pressed', String(Boolean(loop) && loop !== 'off')); $('loop1').textContent = loop === 'track' ? '1' : '';
  $('b-play').disabled = !c; $('b-stop').disabled = !c; $('b-next').disabled = h ? !here.list[here.i + 1] && here.loop !== 'queue' : !c;
  $('time').hidden = !c || Boolean(c.live); $('seek').disabled = !length();
  $('vol').max = h ? 100 : 150; if (D.activeElement !== $('vol')) $('vol').value = h ? here.vol : call.vol ?? 60;
  $('ytm').hidden = !(h && c); if (h && c) $('ytm').href = mus(c.v);
  clock();
}
const btn = (id, a, b) => { $(id).onclick = () => (store.mode === 'here' ? b : a)(); };
btn('b-play', () => act(call.paused ? 'call.resume' : 'call.pause'), () => { if (here.s === 'playing') act('here.do', { c: 'pause' }); else if (here.s === 'idle' || !here.mine) act('here.take'); else P.resume(); });
btn('b-next', () => act('call.skip'), () => act('here.next')); btn('b-prev', () => act('call.prev'), () => act('here.prev'));
btn('b-stop', () => act('call.stop'), () => act('here.stop')); btn('b-loop', () => act('call.loop'), () => act('here.loop')); btn('b-mix', () => act('call.shuffle'), () => act('here.shuffle'));
$('seek').oninput = () => { drag = true; $('pos').textContent = time($('seek').value); };
$('seek').onchange = () => { drag = false; const n = Number($('seek').value); if (store.mode === 'here') P.command({ c: 'seek', value: n }); else act('call.seek', { x: n }); };
$('vol').onchange = () => { const n = Number($('vol').value); act(`${store.mode}.vol`, { x: n }); $('vol').blur(); };
$('ytm').onclick = () => { if (here.s === 'playing') act('here.do', { c: 'pause' }); };

// ---------- lists: only the rows that are on the screen exist ----------
const H = 60, L = { n: 0, pages: new Map(), li: new Map(), op: null, args: {}, make: null, key: 0 };
function setList(n) { L.n = n; for (const x of L.li.values()) x.remove(); L.li.clear(); $('ol').style.height = `${n * H}px`; paint(); }
const rowAt = (i) => L.pages.get(Math.floor(i / 50))?.[i % 50];
async function fetchPage(k) {
  if (!L.op || L.pages.has(k)) return;
  L.pages.set(k, null); const key = L.key;
  const r = await ask(L.op, { ...L.args, at: k * 50 });
  if (key !== L.key) return;
  if (!r.ok) { L.pages.delete(k); return; }
  L.pages.set(k, r.rows);
  if (L.pages.size > 4) for (const p of L.pages.keys()) if (Math.abs(p - k) > 1) { L.pages.delete(p); break; }
  if (r.total !== L.n) setList(r.total); else paint();
}
function paint() {
  const box = $('rows'), a = Math.max(0, Math.floor(box.scrollTop / H) - 2), z = Math.min(L.n, Math.ceil((box.scrollTop + box.clientHeight) / H) + 2);
  for (const [i, x] of L.li) if (i < a || i >= z) { x.remove(); L.li.delete(i); }
  for (let i = a; i < z; i++) {
    if (L.li.has(i)) continue;
    const r = rowAt(i); if (!r) { void fetchPage(Math.floor(i / 50)); continue; }
    const x = line(L.make(r, i)); x.style.top = `${i * H}px`;
    L.li.set(i, x); $('ol').append(x);
  }
}
function line({ b, i, k, on, bad, main, acts = [], v }) {
  const name = el('span', { textContent: i ?? '' });
  const x = el('li', { className: `${on ? 'on' : ''}${bad ? ' bad' : ''}` },
    v && !store.lite ? el('img', { src: `https://i.ytimg.com/vi/${v}/default.jpg`, width: 60, height: 45, loading: 'lazy', decoding: 'async', alt: '' }) : null,   // only a picture: YouTube's rules want 120 px for one that starts a video
    el('button', { className: 'm', onclick: main }, el('b', { textContent: b }), el('i', {}, name)),
    k ? el('span', { className: `k${k === 'فيديو' ? ' v' : ''}`, textContent: k }) : null,
    ...acts.map(([n, label, fn]) => { const q = el('button', { className: 'ic', ariaLabel: label, title: label, onclick: fn }); q.append(icon(n)); return q; }));
  return x;
}
const local = (rows, make) => { L.key++; L.op = null; L.make = make; L.pages.clear(); rows.forEach((r, i) => { const k = Math.floor(i / 50); if (!L.pages.has(k)) L.pages.set(k, []); L.pages.get(k).push(r); }); empty(); setList(rows.length); };
async function remote(op, args, make, none) { L.key++; L.op = op; L.args = args; L.make = make; L.pages.clear(); const k = L.key; empty(); L.n = -1; await fetchPage(0); if (k === L.key && L.n < 1) { setList(0); empty(none); } }
function empty(...kids) { $('rows').querySelector('.empty')?.remove(); if (kids.length && kids[0]) { setList(0); $('rows').append(el('p', { className: 'empty' }, ...kids)); } }
$('rows').addEventListener('scroll', paint, { passive: true });
new ResizeObserver(() => paint()).observe($('rows'));

const songLine = (r) => [r.a, r.d && time(r.d), r.live && 'على الهوا'].filter(Boolean).join(' · ');
const callRow = (r) => ({ b: r.t, i: songLine(r), k: { audius: 'Audius', jamendo: 'Jamendo', archive: 'Archive' }[r.src], main: () => act('call.play', { q: r.q }), acts: r.live ? [] : [['up', 'شغلها بعد دي', () => act('call.play', { q: r.q, next: true })]] });
const KIND = { song: 'أغنية', lyrics: 'أغنية', video: 'فيديو' };
const hereRow = (more, add = true) => (r, i) => ({ b: r.title, i: [r.channel, r.d && time(r.d)].filter(Boolean).join(' · '), k: KIND[r.kind], v: r.v, bad: r.bad, main: () => act('here.play', { v: r.v }), acts: [...(add ? [['add', 'ضيفها للي جاي', () => act('here.add', { v: r.v })]] : []), ...more(r, i)] });
const openYtm = (r) => ['out', 'افتح في YouTube Music', () => { if (here.s === 'playing') act('here.do', { c: 'pause' }); window.open(mus(r.v), '_blank', 'noopener'); }];

let results = [], lastQ = '';
const TABS = {
  call: { find: 'بحث', lib: 'المكتبة', radio: 'راديو', lists: 'قوايم', next: 'اللي جاي', wish: 'طلبات' },
  here: { find: 'بحث', next: 'اللي جاي', saved: 'المحفوظات' },
};
const HINT = { 'call.find': 'اسم الأغنية أو المغني', 'call.lib': 'فلتر المكتبة', 'call.lists': 'اسم قايمة جديدة للي شغال', 'call.wish': 'أغنية ناقصة من المكتبة', 'here.find': 'اسم الأغنية أو لينك YouTube' };
const chip = (label, on, fn) => el('button', { type: 'button', textContent: label, ariaPressed: String(on), onclick: fn });
function tabs() {
  const set = TABS[store.mode]; if (!set[store.tab]) store.tab = 'find';
  $('tabs').replaceChildren(...Object.entries(set).map(([k, t]) => chip(t, k === store.tab, () => { store.tab = k; save(); $('q').value = ''; tabs(); })));
  const id = `${store.mode}.${store.tab}`;
  $('find').hidden = !HINT[id]; $('q').placeholder = HINT[id] ?? ''; $('q').ariaLabel = HINT[id] ?? '';
  $('find').lastElementChild.textContent = { 'call.lists': 'احفظ', 'call.wish': 'اطلب' }[id] ?? 'ابحث';
  $('src').hidden = store.mode !== 'here';
  $('rows').scrollTop = 0;
  fill();
}
function fill() {
  const id = `${store.mode}.${store.tab}`, q = $('q').value.trim();
  $('chips').replaceChildren();
  if (store.mode === 'here' && !me.terms) { terms(); return; }
  if (store.mode === 'call' && call.off) { empty('قسم الموسيقى مقفول دلوقتي.'); return; }
  if (id === 'call.find' || id === 'call.lib') void remote('call.library', q ? { q } : {}, callRow, q ? 'مش في المكتبة. دوس ابحث وأنا أدور برا.' : 'المكتبة فاضية. ارفع أغاني بـ /library upload في ديسكورد.');
  if (id === 'call.radio') void ask('call.stations').then((r) => { if (store.tab === 'radio') local(r.rows ?? [], callRow); });
  if (id === 'call.next') { L.head = call.next?.t; if (call.n) $('chips').append(`${call.n} في الدور`, ...(me.level === 'everyone' ? [] : [chip('فضي الكل', false, () => act('call.clear'))])); void remote('call.queue', {}, (r, i) => ({ b: r.t, i: [songLine(r), r.by].filter(Boolean).join(' · '), main: () => act('call.up', { i, title: r.t }), acts: [['up', 'خليها اللي جاية', () => act('call.up', { i, title: r.t })], ['x', 'شيلها', () => act('call.remove', { i, title: r.t })]] }), 'مفيش حاجة جاية.'); }
  if (id === 'call.lists') void ask('call.lists').then((r) => { if (store.tab !== 'lists') return; local(r.rows ?? [], (p) => ({ b: p.t, i: p.a, k: p.shared ? 'للسيرفر' : '', main: () => act('call.list_play', { name: p.t }), acts: [['mix', 'شغلها ملخبطة', () => act('call.list_play', { name: p.t, shuffle: true })], ...(p.shared && me.level === 'everyone' ? [] : [['x', 'امسحها', (e) => sure(e, async () => { await act('call.list_del', { name: p.t, shared: p.shared }); fill(); })]])] })); if (!r.rows?.length) empty('مفيش قوايم. شغل أغاني، واكتب اسم فوق، واحفظ.'); });
  if (id === 'call.wish') void ask('call.wishes').then((r) => { if (store.tab !== 'wish') return; local(r.rows ?? [], (w) => ({ b: w.t, i: `${w.votes} صوت`, main: async () => { await act('call.vote', { id: w.id }); fill(); }, acts: [['up', 'صوت', async () => { await act('call.vote', { id: w.id }); fill(); }], ...(me.level === 'everyone' ? [] : [['x', 'خلصت', async () => { await act('call.wish_done', { id: w.id }); fill(); }]])] })); if (!r.rows?.length) empty('مفيش طلبات.'); });
  if (id === 'here.find') showResults();
  if (id === 'here.next') { if (here.list.length) $('chips').append(`${here.list.length} أغنية`, chip('فضي الكل', false, () => act('here.clear'))); local(here.list, (r, i) => ({ ...hereRow(() => [openYtm(r), ['x', 'شيلها', () => act('here.remove', { i, v: r.v })]], false)(r, i), on: i === here.i, main: () => act('here.jump', { i }) })); if (!here.list.length) empty('مفيش حاجة جاية.'); }
  if (id === 'here.saved') void ask('here.saved').then((r) => { if (store.tab !== 'saved') return; local(r.rows ?? [], hereRow((x) => [openYtm(x), ['x', 'شيلها من المحفوظات', async () => { await act('here.unsave', { v: x.v }); fill(); }]])); if (!r.rows?.length) empty('مفيش محفوظات لسه.'); });
}
function sure(e, fn) { const b = e.currentTarget; if (b.dataset.y) { fn(); return; } b.dataset.y = 1; b.classList.add('big'); say('دوس تاني عشان تأكد.'); setTimeout(() => { delete b.dataset.y; b.classList.remove('big'); }, 4000); }
function showResults(left) {
  const f = store.filter, songs = results.filter((r) => r.kind !== 'video'), list = f === 'song' ? songs : f === 'video' ? results.filter((r) => r.kind === 'video') : results;
  if (results.length) $('chips').replaceChildren(...[['song', 'أغاني'], ['video', 'فيديو'], ['all', 'الكل']].map(([k, t]) => chip(t, f === k, () => { store.filter = k; save(); showResults(); })), ...(left < 20 ? [`باقي ${left} بحث النهارده`] : []));
  local(list, hereRow((r) => [['save', 'احفظها', () => act('here.save', { v: r.v })], openYtm(r)]));
  if (list.length) return;
  const link = el('a', { href: musFind(lastQ), target: '_blank', rel: 'noopener', textContent: lastQ ? 'دور في YouTube Music' : 'افتح YouTube Music' });
  if (results.length) empty(f === 'song' ? 'مفيش نسخة صوت، بس فيه فيديوهات. ' : 'مفيش فيديوهات. ', link);
  else if (!me.key) empty('الزق لينك أغنية من YouTube أو YouTube Music فوق. البحث بالاسم بيشتغل لما الأدمن يحط مفتاح YouTube. ', link);
  else empty(lastQ ? 'مالقتش حاجة. ' : 'اكتب اسم الأغنية بالعربي أو الإنجليزي أو الفرانكو. ', link);
}
let deb;
$('q').oninput = () => { if (store.mode === 'call' && (store.tab === 'find' || store.tab === 'lib')) { clearTimeout(deb); deb = setTimeout(fill, 250); } };
$('find').onsubmit = async (e) => {
  e.preventDefault(); clearTimeout(deb);
  const id = `${store.mode}.${store.tab}`, q = $('q').value.trim(); if (!q) return;
  if (id === 'call.lib') { fill(); return; }
  if (id === 'call.lists') { await act('call.list_save', { name: q }); $('q').value = ''; fill(); return; }
  if (id === 'call.wish') { await act('call.wish', { q }); $('q').value = ''; fill(); return; }
  if (id === 'call.find') { if (/^https?:/.test(q)) { act('call.play', { q }); return; } say('بدور...'); const r = await ask('call.find', { q }); say(r.say); if (store.mode !== 'call' || store.tab !== 'find') return; local(r.rows ?? [], callRow); if (!r.rows?.length) empty('مالقتهاش في مصادر الروم. ', el('button', { textContent: 'دور عليها في YouTube', onclick: () => { mode('here'); $('q').value = q; $('find').requestSubmit(); } })); return; }
  if (id === 'here.find' && me.terms) { say('بدور...'); lastQ = /^https?:/.test(q) ? '' : q; const r = await ask('here.find', { q }); say(r.say, r.ok || !lastQ ? null : musFind(lastQ)); results = r.rows ?? []; if (r.ok && !lastQ && results[0]?.kind === 'video') store.filter = 'all'; if (store.mode === 'here' && store.tab === 'find') showResults(r.left); }
};
function terms() {
  L.key++; L.pages.clear(); setList(0);
  empty('هنا بتسمع من مشغل YouTube الرسمي على جهازك. لما تكمل، بتوافق على ', el('a', { href: 'https://www.youtube.com/t/terms', target: '_blank', rel: 'noopener', textContent: 'شروط YouTube' }), ' و', el('a', { href: '/privacy', target: '_blank', rel: 'noopener', textContent: 'سياسة الخصوصية' }), '، وفيها ', el('a', { href: 'http://www.google.com/policies/privacy', target: '_blank', rel: 'noopener', textContent: 'خصوصية Google' }), '.', el('br'), el('br'), el('button', { className: 'quiet', textContent: 'موافق', onclick: () => ask('terms') }));
}

// ---------- modes and settings ----------
function mode(m, fromJarvis) {
  if (store.mode === 'here' && m === 'call' && (P.pl || here.s !== 'idle')) { if (here.mine) act('here.stop'); P.v = null; P.drop(); }
  store.mode = m; if (fromJarvis) store.tab = 'next'; save(); $('q').value = '';
  look(); tabs(); draw();
}
function look() {
  D.body.className = `${store.mode}${store.lite ? '' : ' normal'}`;
  $('m-call').setAttribute('aria-pressed', String(store.mode === 'call')); $('m-here').setAttribute('aria-pressed', String(store.mode === 'here'));
}
$('m-call').onclick = () => { back(); mode('call'); }; $('m-here').onclick = () => { back(); mode('here'); };
function back() { if (!$('card').hidden && me) { $('card').hidden = true; $('card').replaceChildren(); $('app').hidden = false; $('gear').setAttribute('aria-pressed', 'false'); } }
$('gear').onclick = () => {
  if (!me) return;
  if (!$('card').hidden) { back(); draw(); paint(); return; }
  if (P.on) P.pl.pauseVideo();                                      // the player goes out of sight here, so it may not play
  $('gear').setAttribute('aria-pressed', 'true');
  const heap = performance.memory ? `${(performance.memory.usedJSHeapSize / 1048576).toFixed(1)} ميجا` : 'المتصفح ده مش بيقوله';
  card(el('h2', { textContent: 'الإعدادات' }),
    el('label', {}, el('input', { type: 'checkbox', checked: store.lite, onchange: (e) => { store.lite = e.target.checked; save(); look(); L.pages.clear(); fill(); } }), 'أخف وضع: من غير صور، ومشغل بأصغر مقاس مسموح'),
    el('h2', { textContent: 'الرام' }), el('p', { textContent: `كود الصفحة دي بس: ${heap}.` }),
    el('p', {}, 'الرقم الكامل على Chrome أو Edge: دوس ', el('kbd', { textContent: 'Shift + Esc' }), ' وبص على Jarvis وجنبه youtube.com لو شغال. ده الرقم الحقيقي.'),
    el('p', {}, el('button', { className: 'go', textContent: 'رجوع', onclick: () => $('gear').click() }), el('button', { className: 'quiet', textContent: 'خروج من الجهاز ده', onclick: () => fetch('/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }) })),
    el('p', {}, el('a', { href: '/privacy', textContent: 'الخصوصية والشروط' })));
};
function start() { $('card').hidden = true; $('card').replaceChildren(); $('app').hidden = false; look(); slot(); tabs(); draw(); }

(async () => {
  const k = /^#k=([\w-]{43})$/.exec(location.hash)?.[1];
  if (location.hash) history.replaceState(null, '', '/');
  if (k) { const r = await fetch('/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: k }) }).catch(() => null); if (!r?.ok) { login(true); return; } }
  connect();
})();
