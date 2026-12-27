// Browser test with screenshots and fake data: node web/test/shots.mjs <folder>. Needs playwright (set PLAYWRIGHT=/path/to/node_modules/playwright).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { demo } from './demo.mjs';

const out = process.argv[2] ?? '.', { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'playwright');
const A = 'UuADYIYRmA8', LIVE = process.env.YT === '1';                       // YT=1 also plays one real song from YouTube
const list = [['aaaaaaaaaa1', 'كليب ليالي المعادي (Official Video)', 'Cornish Band', 'PT4M10S'], [A, 'Layali El Maadi', 'Cornish Band - Topic', 'PT4M32S'], ['aaaaaaaaaa3', 'ليالي المعادي - كلمات', 'Kelmat', 'PT4M9S'], ['aaaaaaaaaa4', 'Layali El Maadi (Official Audio)', 'Cornish Band', 'PT4M8S'], ...Array.from({ length: 20 }, (_, i) => [`bbbbbbbb${100 + i}`, `Orange Sky ${i}`, i % 2 ? 'The Nile Boys - Topic' : 'The Nile Boys', 'PT3M5S'])];
const items = list.map(([id, title, channelTitle, duration]) => ({ id, snippet: { title, channelTitle, description: '' }, contentDetails: { duration }, status: { embeddable: true } }));
const fetchFn = async (u) => ({ ok: true, status: 200, json: async () => (String(u).includes('/search?') ? { items: items.map((x) => ({ id: { videoId: x.id } })) } : { items: items.filter((x) => new URL(u).searchParams.get('id').split(',').includes(x.id)) }) });
const d = await demo({ key: 'fake', fetchFn });
const b = await chromium.launch({ headless: process.env.HEADED !== '1' });
const problems = [];
for (const [name, viewport, isMobile] of [['desktop', { width: 1180, height: 760 }], ['app-window', { width: 440, height: 720 }], ['phone', { width: 390, height: 844 }, true]]) {
  const c = await b.newContext({ viewport, isMobile: Boolean(isMobile), hasTouch: Boolean(isMobile) }), p = await c.newPage();
  p.on('console', (m) => { if (m.type() === 'error' && !/i\.ytimg\.com|404/.test(m.text() + m.location().url)) problems.push(`${name}: ${m.text()} ${m.location().url}`); }); p.on('pageerror', (e) => problems.push(`${name}: ${e}`));
  const shot = (x) => p.screenshot({ path: `${out}/${name}-${x}.png` });
  await p.goto(d.link().split('#')[0]); await p.waitForSelector('#card kbd'); await shot('0-login');
  await p.goto('about:blank'); await p.goto(d.link()); await p.waitForSelector('#ol li');
  assert.equal(await p.evaluate(() => location.hash), ''); assert.ok(await p.locator('#ol li').count() < 25, 'virtual list');
  assert.ok(!(await p.evaluate(() => D.documentElement.scrollWidth > innerWidth)), `${name}: no sideways scroll`);
  await shot('1-room');
  await p.locator('#rows').evaluate((e) => { e.scrollTop = 60 * 1500; }); await p.waitForFunction(() => [...document.querySelectorAll('#ol li')].length > 3); assert.ok(await p.evaluate(() => L.pages.size <= 5));
  await p.click('#tabs button:nth-child(5)'); await p.waitForSelector('#ol li'); await shot('2-next');
  await p.click('#tabs button:nth-child(6)'); await p.waitForSelector('#ol li'); await shot('3-wishes');
  await p.click('#b-play'); await p.waitForFunction(() => call.paused); await p.click('#b-play'); await p.waitForFunction(() => !call.paused);
  await p.click('#m-here'); if (await p.locator('.empty .quiet').count()) { await shot('4-terms'); await p.click('.empty .quiet'); } await p.waitForSelector('.empty a');
  await p.fill('#q', 'layali'); await p.press('#q', 'Enter'); await p.waitForSelector('#chips button');
  assert.deepEqual(await p.locator('#ol li .k').evaluateAll((l) => [...new Set(l.map((x) => x.textContent))]), ['أغنية']); await shot('5-songs');
  await p.click('#chips button:nth-child(3)'); assert.ok(await p.locator('#ol li .m b').first().textContent()); await shot('6-all');
  await p.click('#chips button:nth-child(1)');
  if (LIVE) {
    await p.locator('#ol li', { hasText: 'Layali El Maadi' }).first().locator('.m').click(); await p.waitForFunction(() => P.ready && P.pos() > 2, null, { timeout: 40000 });
    const at = await p.evaluate(() => { const f = document.querySelector('#slot iframe').getBoundingClientRect(), pts = [[2, 2], [f.width / 2, f.height / 2], [f.width - 2, f.height - 2], [f.width - 2, 2], [2, f.height - 2]]; return { w: f.width, h: f.height, clear: pts.every(([x, y]) => document.elementFromPoint(f.left + x, f.top + y)?.tagName === 'IFRAME') }; });
    assert.ok(at.w >= 200 && at.h >= 200 && at.clear, JSON.stringify(at)); await shot('7-playing');
    await p.click('#gear'); await p.waitForSelector('#card input'); await shot('8-settings'); await p.click('#card label'); await p.click('#gear'); await p.click('#b-play'); await p.waitForFunction(() => P.on, null, { timeout: 20000 }); await p.waitForTimeout(3000); await shot('9-playing-normal');
    await p.click('#m-call'); await p.waitForFunction(() => !P.pl && !window.YT); assert.equal(await p.locator('iframe').count(), 0);
  }
  await c.close();
}
await b.close(); await d.bot.stop();
console.log(problems.length ? `PROBLEMS\n${[...new Set(problems)].join('\n')}` : 'browser test passed'); process.exit(problems.length ? 1 : 0);
