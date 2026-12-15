// Cloudflare Worker (free plan). Keeps your AI key off the phone and caps use per visitor.
// Secrets/vars: AI_KEY (secret), AI_URL (an OpenAI-style /chat/completions address), AI_MODEL.
// Optional: ALLOW_ORIGIN (your site), and a KV namespace bound as LIMITS for a daily cap per visitor.
const DAILY = 40;
export default {
  async fetch(req, env) {
    const cors = { 'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*', 'Access-Control-Allow-Headers': 'Content-Type' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: cors });
    const miss = ['AI_KEY', 'AI_URL', 'AI_MODEL'].filter(k => !env[k]);
    if (miss.length) return new Response(JSON.stringify({ detail: 'The Worker is missing: ' + miss.join(', ') }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });
    const { prompt } = await req.json().catch(() => ({}));
    if (typeof prompt !== 'string' || !prompt || prompt.length > 8000) return new Response('Bad prompt', { status: 400, headers: cors });
    if (env.LIMITS) {
      const k = (req.headers.get('CF-Connecting-IP') || 'x') + ':' + new Date().toISOString().slice(0, 10);
      const n = +(await env.LIMITS.get(k)) || 0;
      if (n >= DAILY) return new Response('Daily limit', { status: 429, headers: cors });
      await env.LIMITS.put(k, String(n + 1), { expirationTtl: 90000 });
    }
    const r = await fetch(env.AI_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.AI_KEY },
      body: JSON.stringify({ model: env.AI_MODEL, temperature: 0.9, max_tokens: 900,
        messages: [{ role: 'system', content: 'Reply with only valid JSON, no markdown.' }, { role: 'user', content: prompt }] })
    });
    if (!r.ok) {
      const d = (await r.text()).slice(0, 300);
      return new Response(JSON.stringify({ detail: 'The AI service said ' + r.status + ': ' + d }), { status: 502, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    const text = (await r.json()).choices?.[0]?.message?.content || '';
    return new Response(JSON.stringify({ text }), { headers: { ...cors, 'Content-Type': 'application/json' } });
  }
};
