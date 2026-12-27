// LLM adapters. All speak the OpenAI chat format. A provider without its key (or Ollama without a model name) does not exist for Jarvis.
// Providers whose free tier may learn from what is sent are used only if the owner sets allow_training_providers: true.
export const PROVIDERS = {
  claude: { url: 'https://api.anthropic.com/v1/chat/completions', key: 'ANTHROPIC_API_KEY', model: 'claude-sonnet-5-6', perDay: 200, perMinute: 20, temperature: null, maxTokens: 2048 },
  claude_fast: { url: 'https://api.anthropic.com/v1/chat/completions', key: 'ANTHROPIC_API_KEY', model: 'claude-haiku-5-5', perDay: 500, perMinute: 20, temperature: null, maxTokens: 2048, extra: { thinking: { type: 'disabled' } } },
  groq: { url: 'https://api.groq.com/openai/v1/chat/completions', key: 'GROQ_API_KEY', model: 'openai/gpt-oss-120b', perDay: 100, perMinute: 10, trains: false },
  openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', key: 'OPENROUTER_API_KEY', model: 'google/gemma-4-31b-it:free', perDay: 50, perMinute: 20, trains: false, extra: { provider: { data_collection: 'deny' } } },
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', key: 'GEMINI_API_KEY', model: 'gemini-3.5-flash-lite', perDay: 200, perMinute: 10, trains: true },
  ollama: { url: 'http://127.0.0.1:11434/v1/chat/completions', key: null, model: null, perDay: Infinity, perMinute: Infinity, trains: false, timeoutMs: 60_000 },
};

export function createLlm({ config, env, log, kv, fetchFn = fetch, now = () => Date.now() }) {
  const pausedUntil = new Map(); const minute = new Map();
  const conf = (n) => ({ ...PROVIDERS[n], ...(config.providers?.[n] ?? {}) });
  const why = (n) => {
    const p = PROVIDERS[n] && conf(n);
    if (!p) return 'unknown provider';
    if (p.key && !env[p.key]) return `${p.key} is missing`;
    if (!p.model) return 'no model set';
    if (PROVIDERS[n].trains && config.allow_training_providers !== true) return 'its free tier may train on messages (allow_training_providers is off)';
    return null;
  };
  const ready = (order = config.order) => (order ?? []).filter((n) => !why(n));
  const day = () => new Date(now()).toISOString().slice(0, 10);
  function budget(n, p, spare) {                                       // spare: said without his name. It leaves a part of every limit to requests with it.
    const part = spare ? 0.7 : 1;
    if ((pausedUntil.get(n) ?? 0) > now()) return false;
    const used = kv.get(`calls:${n}`); if (used?.day === day() && used.n >= p.perDay * part) return false;
    const m = (minute.get(n) ?? []).filter((t) => now() - t < 60_000); minute.set(n, m);
    return m.length < p.perMinute * part;
  }
  function count(n) { minute.get(n).push(now()); const u = kv.get(`calls:${n}`); kv.set(`calls:${n}`, { day: day(), n: (u?.day === day() ? u.n : 0) + 1 }); }

  /** -> {text, calls:[{name, args}], provider} ; throws code NO_LLM or LLM_FAILED. */
  async function chat({ messages, tools, order, hedgeMs, spare = false }) {
    const list = ready(order);
    if (!list.length) throw Object.assign(new Error('no LLM is set up'), { code: 'NO_LLM' });
    let last = 'all free limits are used up for now';
    const stop = new AbortController();                                  // the slower of two requests is dropped when the other has answered
    const next = async () => { for (let n; !stop.signal.aborted && (n = list.shift());) {
      const p = conf(n);
      if (!budget(n, p, spare)) continue;
      count(n);
      try {
        const res = await fetchFn(p.url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(p.timeoutMs ?? 15_000), stop.signal]),
          headers: { 'content-type': 'application/json', ...(p.key ? { authorization: `Bearer ${env[p.key]}` } : {}) },
          body: JSON.stringify({ model: p.model, messages, ...(p.temperature === null ? {} : { temperature: 0.4 }), max_tokens: p.maxTokens ?? 700, ...(tools?.length ? { tools, tool_choice: 'auto' } : {}), ...p.extra }),
        });
        if (!res.ok) {
          if (res.status === 429 || res.status >= 500) pausedUntil.set(n, now() + Math.min(3_600_000, (Number(res.headers.get('retry-after')) || 60) * 1000));
          if (res.status === 401 || res.status === 403) pausedUntil.set(n, now() + 3_600_000);
          last = `${n} answered ${res.status}`; log.warn(last); continue;                    // the body is not logged: it can repeat the message
        }
        const msg = (await res.json())?.choices?.[0]?.message;
        if (!msg) { last = `${n}: empty answer`; continue; }
        const calls = [];
        for (const c of (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).slice(0, 3)) {
          try { const a = JSON.parse(c.function?.arguments || '{}'); calls.push({ name: String(c.function?.name ?? ''), args: a && typeof a === 'object' && !Array.isArray(a) ? a : {} }); } catch { log.warn(`${n}: unreadable tool arguments`); }
        }
        const text = String(msg.content ?? '').replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').trim();
        if (!text && !calls.length) { last = `${n}: empty answer`; continue; }
        return { text, calls, provider: n };
      } catch (e) { if (stop.signal.aborted) return null; last = `${n}: ${e.name === 'TimeoutError' ? 'too slow' : e.message}`; log.warn(last); pausedUntil.set(n, now() + 20_000); }
    }
    return null; };
    // hedgeMs: no answer after that long -> the next one is asked as well, and the first answer wins
    const r = !hedgeMs ? await next() : await new Promise((ok) => {
      let open = 1; let timer;
      const done = (x) => { if (x || !--open) { clearTimeout(timer); ok(x); } };
      timer = setTimeout(() => { open++; next().then(done); }, hedgeMs); next().then(done);
    });
    stop.abort();
    if (r) return r;
    throw Object.assign(new Error(last), { code: 'LLM_FAILED' });
  }
  return { chat, ready, why };
}
