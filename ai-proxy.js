// Cloudflare Worker with two AI tiers.
//  tier "light": quick jobs (friend replies, short dialogue). Cloudflare Workers AI first, main AI as backup.
//  tier "heavy": bigger jobs (tool design, long replies). Your main AI first (if configured), Cloudflare as backup.
// Main AI is optional: set AI_URL + AI_MODEL (vars) and AI_KEY (secret) for any OpenAI-style service.
// Optional: ALLOW_ORIGIN, AI_MODELS_LIGHT, AI_MODELS_HEAVY, and a KV namespace bound as LIMITS.
const DAILY = 160;
const SYSTEM = { role: 'system', content: 'You are a JSON API. Output exactly one valid JSON object and nothing else. No markdown.' };
const LIGHT = '@cf/meta/llama-3.2-3b-instruct,@cf/meta/llama-3.2-1b-instruct,@cf/meta/llama-3.1-8b-instruct-fp8-fast';
const HEAVY = '@cf/meta/llama-3.1-8b-instruct-fp8-fast,@cf/meta/llama-3.2-3b-instruct';

async function viaCloudflare(env, prompt, models, max) {
  let last = 'no model answered';
  for (const model of models.split(',')) {
    try {
      const out = await env.AI.run(model.trim(), { max_tokens: max, temperature: 0.8, messages: [SYSTEM, { role: 'user', content: prompt }] });
      let t = out.response ?? out.choices?.[0]?.message?.content ?? '';
      if (typeof t !== 'string') t = JSON.stringify(t);
      const m = t.match(/\{[\s\S]*\}/);
      if (m) { JSON.parse(m[0]); return t; }
      last = model.trim() + ' replied without JSON';
    } catch (e) { last = model.trim() + ': ' + String(e.message || e).slice(0, 140); }
  }
  throw new Error(last);
}

async function viaMain(env, prompt, max) {
  const r = await fetch(env.AI_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.AI_KEY },
    body: JSON.stringify({ model: env.AI_MODEL, temperature: 0.9, max_tokens: max, messages: [SYSTEM, { role: 'user', content: prompt }] })
  });
  if (!r.ok) throw new Error('the main AI said ' + r.status + ': ' + (await r.text()).slice(0, 200));
  return (await r.json()).choices?.[0]?.message?.content || '';
}

export default {
  async fetch(req, env) {
    const cors = { 'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*', 'Access-Control-Allow-Headers': 'Content-Type' };
    const send = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: cors });
    const { prompt, tier } = await req.json().catch(() => ({}));
    if (typeof prompt !== 'string' || !prompt || prompt.length > 8000) return send({ detail: 'Bad prompt' }, 400);
    if (env.LIMITS) {
      const k = (req.headers.get('CF-Connecting-IP') || 'x') + ':' + new Date().toISOString().slice(0, 10);
      const n = +(await env.LIMITS.get(k)) || 0;
      if (n >= DAILY) return send({ detail: 'Daily limit reached' }, 429);
      await env.LIMITS.put(k, String(n + 1), { expirationTtl: 90000 });
    }
    const heavy = tier === 'heavy', main = env.AI_URL && env.AI_KEY && env.AI_MODEL;
    const order = (heavy ? [main && 'main', env.AI && 'cloudflare'] : [env.AI && 'cloudflare', main && 'main']).filter(Boolean);
    if (!order.length) return send({ detail: 'The Worker has no AI binding and no main AI (AI_URL, AI_MODEL, AI_KEY) configured' }, 500);
    const errs = [];
    for (const via of order) {
      try {
        const text = via === 'main' ? await viaMain(env, prompt, heavy ? 900 : 350)
          : await viaCloudflare(env, prompt, heavy ? (env.AI_MODELS_HEAVY || HEAVY) : (env.AI_MODELS_LIGHT || LIGHT), heavy ? 800 : 300);
        return send({ text, via });
      } catch (e) { errs.push(via + ': ' + e.message); }
    }
    return send({ detail: errs.join(' | ') }, 502);
  }
};
