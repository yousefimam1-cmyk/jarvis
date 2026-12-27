// Speech to text. 'midad' or 'whisper:<folder>' = local worker. 'groq' = cloud: only with GROQ_API_KEY and cloud_audio: true.
export function wav(pcm, rate = 16000) {
  const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
export function createStt({ config, env, worker, log, kv, fetchFn = fetch }) {
  const day = () => new Date().toISOString().slice(0, 10);
  let paused = 0;
  const cloud = () => (config.stt !== 'groq' && config.stt_fallback !== 'groq' ? 'not chosen' : !env.GROQ_API_KEY ? 'GROQ_API_KEY is missing' : config.cloud_audio !== true ? 'cloud_audio is off' : null);
  async function groq(pcm) {
    const u = kv.get('groq_stt'); const used = u?.day === day() ? u.n : 0;
    if (used >= config.groq_per_day || Date.now() < paused) throw new Error('the free Groq limit is used up for now');
    kv.set('groq_stt', { day: day(), n: used + 1 });
    const f = new FormData(); f.set('file', new Blob([wav(pcm)], { type: 'audio/wav' }), 'a.wav'); f.set('model', config.groq_model); f.set('language', 'ar'); f.set('temperature', '0'); f.set('response_format', 'json'); f.set('prompt', 'جارفيس، انقل ميشو room 2. شغل music. وطي الصوت.');
    const r = await fetchFn('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${env.GROQ_API_KEY}` }, body: f, signal: AbortSignal.timeout(15_000) });
    if (r.status === 429) paused = Date.now() + (Number(r.headers.get('retry-after')) || 60) * 1000;
    if (!r.ok) throw new Error(`Groq answered ${r.status}`);
    return String((await r.json()).text ?? '').trim();
  }
  return {
    cloud,
    async run(pcm) {
      const order = config.stt === 'groq' ? ['groq'] : config.stt_fallback === 'groq' ? ['local', 'groq'] : ['local'];
      let last;
      for (const o of order) {
        try { if (o === 'local') return (await worker.stt(pcm)).text; if (cloud()) throw new Error(cloud()); return await groq(pcm); } catch (e) { last = e; log.warn(`speech to text (${o}): ${e.message}`); }
      }
      throw last;
    },
  };
}
