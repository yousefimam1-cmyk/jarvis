import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPrerendered, decodeOgg, keyOf, langOfLine, oggPackets, LINES_DIR } from './prerendered.js';

const P = createPrerendered();
const man = JSON.parse(fs.readFileSync(path.join(LINES_DIR, 'manifest.json'), 'utf8'));
test('every file in the manifest exists, is Ogg Opus, and all together stay under 15 MB', () => {
  let bytes = 0; const files = new Set(Object.values(man.lines));
  for (const f of files) { assert.match(f, /^(?:ar|en)\/[\w-]+\.ogg$/); const b = fs.readFileSync(path.join(LINES_DIR, f)); bytes += b.length; const o = oggPackets(b); assert.ok(o.packets.length > 10 && o.packets.length < 900, f); }
  for (const l of ['ar', 'en']) for (const f of fs.readdirSync(path.join(LINES_DIR, l))) assert.ok(files.has(`${l}/${f}`), `unused ${f}`);
  assert.ok(files.size > 500); assert.ok(bytes < 15e6);
});
test('the usual answers are there in both languages', () => {
  const need = ['تمام.', 'وقفتها مؤقتا.', 'كملنا.', 'Paused.', 'Resumed.', 'الصوت بقى 40%.', 'Volume is now 40%.', 'نقلت 3.', 'Moved 3.', 'Mesho اتعمله ميوت.', 'ميشو is muted.', '🔴 بدأ التسجيل. محدش بيتسجل غير اللي وافق.', '🔴 Recording started. Only people who said yes are recorded.', 'أيوه، تحت أمرك. قول عايز إيه.', 'At your service. What do you need?', 'مسمعتش كويس، قولها تاني؟', 'الأمر ده مش متاح ليك.'];
  assert.deepEqual(need.filter((t) => !P.find(t) || P.find(t).partial), []);
});
test('a sentence with a song or a name inside becomes a general one, marked partial', () => {
  for (const t of ['شغلت **عمرو دياب - نور العين** 🎶', 'Playing **Lil Uzi Vert** 🎶', '**نور العين** في القايمة، رقم 3.', 'هفكرك <t:1766700000:R> (#4).', 'فيه أكتر من واحد قريب من "حمد". تقصد مين: Ahmed، Hamed؟']) assert.equal(P.find(t)?.partial, true, t);
});
test('anything else is null, so the caller writes text', async () => {
  for (const t of ['', null, 'جملة عمرها ما اتسجلت خالص', 'constructor', '__proto__', '../../etc/passwd', 'x'.repeat(5000)]) assert.equal(await P.make(t), null);
  const none = createPrerendered({ dir: '/nonexistent' }); assert.equal(none.size, 0); assert.equal(await none.make('تمام.'), null);
});
test('make() gives 48 kHz stereo sound at a sane level', async () => {
  for (const t of ['تمام.', 'Paused.']) { const r = await P.make(t); assert.equal(r.via, 'prerendered'); assert.equal(r.pcm.length % 4, 0); const s = r.pcm.length / 192000; assert.ok(s > 0.4 && s < 4, `${t} ${s}`); let max = 0; for (let i = 0; i < r.pcm.length; i += 2) max = Math.max(max, Math.abs(r.pcm.readInt16LE(i))); assert.ok(max > 3000 && max < 32767); assert.equal((await P.make(t)).pcm, r.pcm); }
});
test('keys ignore punctuation, emoji and spelling of alef; broken files are refused', () => {
  assert.equal(keyOf('**أيوة** يا فندم؟ 🎶', 'ar'), keyOf('ايوه يا فندم', 'ar')); assert.notEqual(keyOf('نقلت 3.', 'ar'), keyOf('نقلت 4.', 'ar')); assert.equal(langOfLine('تمام يا Slade'), 'ar');
  assert.throws(() => decodeOgg(Buffer.from('OggSjunk'))); assert.throws(() => decodeOgg(Buffer.alloc(0)));
});
