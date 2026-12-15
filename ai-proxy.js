// Cloudflare Worker. Uses Cloudflare's built-in Workers AI (no key needed) via the "AI" binding.
// If there is no AI binding, it falls back to any OpenAI-style service using AI_URL, AI_MODEL and AI_KEY.
// Optional: ALLOW_ORIGIN (your site), AI_MODELS (comma list), and a KV namespace bound as LIMITS for a daily cap per visitor.
const DAILY = 40;
const SYSTEM = { role: 'system', content: 'You are a JSON API. Output exactly one valid JSON object and nothing else. No markdown.' };
const MODELS = '@cf/meta/llama-3.1-8b-instruct-fp8-fast,@cf/meta/llama-3.2-3b-instruct,@cf/meta/llama-3.2-1b-instruct';

async function viaWorkersAI(env, prompt) {
  let last = 'no model answered';
  for (const model of (env.AI_MODELS || MODELS).split(',')) {
    try {
      const out = await env.AI.run(model.trim(), { max_tokens: 700, temperature: 0.8, messages: [SYSTEM, { role: 'user', content: prompt }] });
      let t = out.response ?? out.choices?.[0]?.message?.content ?? '';
      if (typeof t !== 'string') t = JSON.stringify(t);
      const m = t.match(/\{[\s\S]*\}/);
      if (m) { JSON.parse(m[0]); return t; }
      last = model.trim() + ' replied without JSON';
    } catch (e) { last = model.trim() + ': ' + String(e.message || e).slice(0, 160); }
  }
  throw new Error(last);
}

export default {
  async fetch(req, env) {
    const cors = { 'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*', 'Access-Control-Allow-Headers': 'Content-Type' };
    const send = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: cors });
    const { prompt } = await req.json().catch(() => ({}));
    if (typeof prompt !== 'string' || !prompt || prompt.length > 8000) return send({ detail: 'Bad prompt' }, 400);
    if (env.LIMITS) {
      const k = (req.headers.get('CF-Connecting-IP') || 'x') + ':' + new Date().toISOString().slice(0, 10);
      const n = +(await env.LIMITS.get(k)) || 0;
      if (n >= DAILY) return send({ detail: 'Daily limit reached' }, 429);
      await env.LIMITS.put(k, String(n + 1), { expirationTtl: 90000 });
    }
    if (env.AI) {
      try { return send({ text: await viaWorkersAI(env, prompt) }); }
      catch (e) { return send({ detail: 'Cloudflare AI said: ' + e.message }, 502); }
    }
    const miss = ['AI_KEY', 'AI_URL', 'AI_MODEL'].filter(k => !env[k]);
    if (miss.length) return send({ detail: 'The Worker has no AI binding and is missing: ' + miss.join(', ') }, 500);
    const r = await fetch(env.AI_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.AI_KEY },
      body: JSON.stringify({ model: env.AI_MODEL, temperature: 0.9, max_tokens: 900, messages: [SYSTEM, { role: 'user', content: prompt }] })
    });
    if (!r.ok) return send({ detail: 'The AI service said ' + r.status + ': ' + (await r.text()).slice(0, 300) }, 502);
    return send({ text: (await r.json()).choices?.[0]?.message?.content || '' });
  }
};
