import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlm } from './llm.js';
import { voiceOrder } from './index.js';
import { systemPrompt } from './persona.js';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
function rig(answer) {
  const kv = new Map(); const asked = [];
  const llm = createLlm({ config: { order: ['claude', 'claude_fast', 'groq'] }, env: { ANTHROPIC_API_KEY: 'a', GROQ_API_KEY: 'g' }, log: { warn() {} }, kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) }, fetchFn: async (u, o) => { const b = JSON.parse(o.body); asked.push(b); return answer(b.model); } });
  return { llm, asked, models: () => asked.map((b) => b.model) };
}
const say = (text) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }));
const order = voiceOrder({ voice_order: ['claude_fast', 'claude'], order: ['claude', 'claude_fast', 'groq'] });

test('voice asks the fast model first, chat keeps its order', async () => {
  assert.deepEqual(order, ['claude_fast', 'claude', 'groq']); assert.deepEqual(voiceOrder({ voice_order: ['claude_fast', 'claude'], order: ['groq'] }), ['groq']);
  const x = rig(() => say('ok')); assert.equal((await x.llm.chat({ messages: [] })).provider, 'claude'); assert.equal((await x.llm.chat({ messages: [], order, hedgeMs: 500 })).provider, 'claude_fast');
  assert.ok(x.asked.every((b) => !('temperature' in b))); assert.deepEqual(x.asked[1].thinking, { type: 'disabled' }); assert.equal(x.asked[0].thinking, undefined);
});
test('a slow model: the next one is asked too and the first answer wins', async () => {
  const x = rig(async (m) => { if (m.includes('haiku')) await wait(300); return say(m); });
  const t = Date.now(); const r = await x.llm.chat({ messages: [], order, hedgeMs: 40 }); assert.equal(r.provider, 'claude'); assert.ok(Date.now() - t < 250); assert.equal(x.asked.length, 2);
});
test('a failing model goes to the next at once; when all fail the error comes at once', async () => {
  const x = rig((m) => (m.includes('haiku') ? new Response('', { status: 500 }) : say('ok'))); assert.equal((await x.llm.chat({ messages: [], order, hedgeMs: 5000 })).provider, 'claude');
  const y = rig(() => new Response('', { status: 500 })); const t = Date.now(); await assert.rejects(y.llm.chat({ messages: [], order, hedgeMs: 5000 }), { code: 'LLM_FAILED' }); assert.ok(Date.now() - t < 1000); assert.equal(y.asked.length, 3);
});
test('spoken answers: short, and in Latin letters', () => {
  const p = systemPrompt({ lang: 'en', name: 'x', now: 'now', spoken: true }); assert.match(p, /at most 12 words/); assert.match(p, /Latin letters only/); assert.doesNotMatch(systemPrompt({ lang: 'en', name: 'x', now: 'now' }), /at most 12 words/);
});
test('the slower request is dropped once the other has answered, and its model is not paused for it', async () => {
  const kv = new Map(); const signals = []; const warned = []; let slow = true;
  const llm = createLlm({ config: { order: ['claude_fast', 'claude'] }, env: { ANTHROPIC_API_KEY: 'a' }, log: { warn: (x) => warned.push(x) }, kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) }, fetchFn: (_u, o) => { const m = JSON.parse(o.body).model; if (!m.includes('haiku') || !slow) return Promise.resolve(say(m)); signals.push(o.signal); return new Promise((_ok, no) => { o.signal.addEventListener('abort', () => no(o.signal.reason)); }); } });
  assert.equal((await llm.chat({ messages: [], hedgeMs: 20 })).provider, 'claude'); await wait(10); assert.equal(signals[0].aborted, true); assert.deepEqual(warned, []);
  slow = false; assert.equal((await llm.chat({ messages: [], hedgeMs: 500 })).provider, 'claude_fast');
});
