// Measures memory of the whole browser (PSS: shared pages counted once) on Linux: node web/test/ram.mjs [runs]. Every case starts a fresh browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { demo } from './demo.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'playwright');
const RUNS = Number(process.argv[2] ?? 3), SETTLE = Number(process.env.SETTLE ?? 25000), V = 'UuADYIYRmA8';
const songs = [[V, 'Tamally Maak', 'Amr Diab - Topic'], ['2kwKP_Myg6M', 'Nour El Ein', 'Amr Diab - Topic'], ['948wqojRi4I', 'Basrah w Atooh', 'Cairokee - Topic'], ['QSXEt18tAUY', 'البخت', 'Wegz - Topic'], ['J7p4bzqLvCw', 'Blinding Lights', 'The Weeknd - Topic'], ['OsfAnsMY21M', 'Levitating', 'Dua Lipa - Topic'], ['hVzILdjR4Kk', 'Wahdon', 'Fairuz - Topic'], ['gHYhVQhYEVI', 'Konna Netlaka', 'Fairuz - Topic'], ['40rbI6HDo0I', 'Samurai', 'Cairokee - Topic'], ['TPQKd9KlxJM', 'El Hazz', 'Wegz - Topic']];
const items = songs.map(([id, title, channelTitle]) => ({ id, snippet: { title, channelTitle, description: '' }, contentDetails: { duration: 'PT4M' }, status: { embeddable: true } }));
const fetchFn = async (u) => ({ ok: true, status: 200, json: async () => (String(u).includes('/search?') ? { items: items.map((x) => ({ id: { videoId: x.id } })) } : { items: items.filter((x) => new URL(u).searchParams.get('id').split(',').includes(x.id)) }) });
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
function tree(tag) { // processes of this browser, found by its own profile folder, plus their children
  const ps = fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x)).map((pid) => { try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return { pid, ppid: s.slice(s.lastIndexOf(')') + 2).split(' ')[1], cmd: fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8') }; } catch { return null; } }).filter(Boolean);
  const set = new Set(ps.filter((p) => p.cmd.includes(tag)).map((p) => p.pid)); let n; do { n = set.size; for (const p of ps) if (set.has(p.ppid)) set.add(p.pid); } while (set.size > n);
  return ps.filter((p) => set.has(p.pid));
}
function pss(tag) {
  const out = { total: 0, renderer: 0, n: 0 };
  for (const p of tree(tag)) { let k = 0; try { k = Number(/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${p.pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0) / 1024; } catch { continue; } out.total += k; out.n++; if (p.cmd.includes('--type=renderer')) out.renderer += k; }
  return out;
}
const d = await demo({ key: 'fake', fetchFn });
const open = async (p) => { await p.goto(d.link()); await p.waitForSelector('#ol li'); };
const here = async (p, lite) => { await open(p); if (!lite) { await p.click('#gear'); await p.click('#card label'); await p.click('#gear'); } await p.click('#m-here'); await p.waitForTimeout(300); if (await p.locator('.empty .quiet').count()) await p.click('.empty .quiet'); await p.waitForSelector('.empty a'); await p.fill('#q', 'x'); await p.press('#q', 'Enter'); await p.waitForSelector('#ol li'); await p.locator('#ol li .m').first().click(); await p.waitForFunction(() => P.ready && P.pos() > 3, null, { timeout: 40000 }); };
const CASES = {
  'empty tab (browser alone)': async () => {},
  'remote, nothing playing': async (p) => { d.p.current = null; await open(p); },
  'remote, song in the room': async (p) => { d.p.current = { source: 'library', title: 'قهوة على البحر', artist: 'سلمى فؤاد', duration: 900 }; d.p.t = Date.now(); await open(p); },
  'app window (--app), remote': async (p) => { await p.waitForSelector('#ol li'); },
  'lightest mode, YouTube playing 200x200': (p) => here(p, true),
  'normal mode, YouTube playing 300x300 + covers': (p) => here(p, false),
  'after stop: player removed': async (p) => { await here(p, true); await wait(8000); await p.click('#b-stop'); await p.waitForFunction(() => !P.pl); },
  'music.youtube.com, home': async (p) => { await p.goto('https://music.youtube.com/', { waitUntil: 'domcontentloaded' }); await p.waitForSelector('ytmusic-carousel-shelf-renderer, ytmusic-two-row-item-renderer', { timeout: 40000 }); },
  'music.youtube.com, same song playing': async (p) => { await p.goto(`https://music.youtube.com/watch?v=${V}`, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('video', { state: 'attached', timeout: 40000 }); await p.waitForTimeout(4000); if (await p.evaluate(() => document.querySelector('video').paused)) await p.click('#play-pause-button'); await p.waitForFunction(() => { const v = document.querySelector('video'); return !v.paused && v.currentTime > 3; }, null, { timeout: 40000 }); },
};
const res = {};
for (let r = 0; r < RUNS; r++) for (const [name, go] of Object.entries(CASES)) {
  if (process.env.ONLY && !name.includes(process.env.ONLY) && !name.startsWith('empty')) continue;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jram-'));
  const c = await chromium.launchPersistentContext(dir, { headless: false, viewport: null, args: ['--window-size=1000,740', '--window-position=0,0', ...(name.startsWith('app window') ? [`--app=${d.link()}`] : [])] }); const p = c.pages()[0];
  try {
    await go(p); await wait(SETTLE);
    const m = pss(dir), cdp = await c.newCDPSession(p); await cdp.send('HeapProfiler.collectGarbage'); m.heap = (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576;
    m.playing = await p.evaluate(() => (typeof P === 'object' && P?.pl ? P.on : document.querySelector('video') ? !document.querySelector('video').paused : null)).catch(() => null);
    (res[name] ??= []).push(m); console.log(r + 1, name, JSON.stringify(m, (_k, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v)));
  } catch (e) { console.log(r + 1, name, `NOT MEASURED: ${e.message.split('\n')[0]}`); await p.screenshot({ path: path.join(os.tmpdir(), 'jram-fail.png') }).catch(() => {}); }
  await c.close(); fs.rmSync(dir, { recursive: true, force: true });
}
const med = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)], base = med(res['empty tab (browser alone)'].map((x) => x.total));
console.log(`\nmedian of ${RUNS}, MB`); for (const [n, l] of Object.entries(res)) { const t = med(l.map((x) => x.total)); console.log(`${n} | total ${t.toFixed(0)} | over empty ${(t - base).toFixed(0)} | page processes ${med(l.map((x) => x.renderer)).toFixed(0)} | main-page JS ${med(l.map((x) => x.heap)).toFixed(1)}`); }
await d.bot.stop(); process.exit(0);
