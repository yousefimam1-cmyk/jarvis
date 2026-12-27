// Speech to text. 'midad' or 'whisper:<folder>' = local worker. 'groq' = cloud: only with GROQ_API_KEY and cloud_audio: true.
export function wav(pcm, rate = 16000) {
  const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
/** The text of a verbose answer, '' when all of it is noise: Whisper then invents "thank you" or repeats its hint words, and his name is one of them. */
export function speechIn(j) {
  const seg = j?.segments ?? [];
  return seg.length && seg.every((s) => s.no_speech_prob > 0.6 || s.avg_logprob < -1.2) ? '' : String(j?.text ?? '').trim();
}
/** The hint for the name check. With the full hint words Whisper turned noise into "Jarvis, play, skip, volume". */
export const NAME_ONLY = 'Jarvis.';
export function createStt({ config, env, worker, log, kv, fetchFn = fetch }) {
  const day = () => new Date().toISOString().slice(0, 10);
  const paused = new Map();                                            // model -> until when; each model has its own limit at Groq
  const cloud = () => (config.stt !== 'groq' && config.stt_fallback !== 'groq' ? 'not chosen' : !env.GROQ_API_KEY ? 'GROQ_API_KEY is missing' : config.cloud_audio !== true ? 'cloud_audio is off' : null);
  function send(pcm, model, ms, more = {}) {
    const f = new FormData(); f.set('file', new Blob([wav(pcm)], { type: 'audio/wav' }), 'a.wav');
    for (const [k, v] of Object.entries({ model, temperature: '0', response_format: 'verbose_json', ...more })) f.set(k, v);
    return fetchFn('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${env.GROQ_API_KEY}` }, body: f, signal: AbortSignal.timeout(ms) });
  }
  /** The usual model, then once the other one: for a limit (429), a server error or no answer. */
  async function groq(pcm, spare) {
    const free = [...new Set([config.groq_model, ...(spare ? [] : [config.groq_backup_model ?? 'whisper-large-v3'])])].filter((m) => Date.now() >= (paused.get(m) ?? 0));
    let last = new Error('the free Groq limit is used up for now');
    for (const m of free) {
      try { return await ask(pcm, m, spare); } catch (e) { last = e; if (e.final) break; if (m !== free.at(-1)) log.warn(`speech to text: ${e.message}, trying the other model`); }
    }
    throw last;
  }
  async function ask(pcm, model, spare) {
    const u = kv.get('groq_stt'); const used = u?.day === day() ? u.n : 0;
    if (used >= config.groq_per_day * (spare ? 0.75 : 1)) throw Object.assign(new Error('the free Groq limit is used up for now'), { final: true });
    kv.set('groq_stt', { day: day(), n: used + 1 });
    const r = await send(pcm, model, 8000, { language: 'ar', prompt: 'جارفيس، انقل ميشو room 2. شغل music. وطي الصوت.' });
    if (r.status === 429) paused.set(model, Date.now() + (Number(r.headers.get('retry-after')) || 60) * 1000);
    if (!r.ok) throw Object.assign(new Error(`Groq answered ${r.status}`), { final: r.status < 500 && r.status !== 429 });
    return speechIn(await r.json());
  }
  // "Always": a sentence without a heard name is read as text to look for the name. It has its own small limits, so real commands always have room at Groq.
  let recent = [], rest = 0;
  async function check(pcm) {
    const n = Date.now(); recent = recent.filter((x) => n - x < 60_000); const u = kv.get('groq_check'); const used = u?.day === day() ? u.n : 0;
    if (cloud() || n < rest || n < (paused.get(config.groq_model) ?? 0) || recent.length >= (config.always_per_minute ?? 12) || used >= (config.always_per_day ?? 1200)) return null;
    recent.push(n); kv.set('groq_check', { day: day(), n: used + 1 });
    try {
      const r = await send(pcm, config.groq_model, 6000, { prompt: NAME_ONLY });
      if (r.status === 429) rest = Date.now() + (Number(r.headers.get('retry-after')) || 60) * 1000;
      if (!r.ok) throw new Error(`Groq answered ${r.status}`);
      return speechIn(await r.json()) || null;
    } catch (e) { log.warn(`always listen: ${e.message}`); return null; }
  }
  return {
    cloud, check,
    /** spare: said without the name. It leaves the other model and a quarter of the day to sentences with the name. */
    async run(pcm, { spare = false } = {}) {
      const order = config.stt === 'groq' ? ['groq'] : config.stt_fallback === 'groq' ? ['local', 'groq'] : ['local'];
      let last;
      for (const o of order) {
        try { if (o === 'local') return (await worker.stt(pcm)).text; if (cloud()) throw new Error(cloud()); return await groq(pcm, spare); } catch (e) { last = e; log.warn(`speech to text (${o}): ${e.message}`); }
      }
      throw last;
    },
  };
}
