// One small client for any OpenAI-compatible provider, with failover.
export function createLlm(providers, fetchImpl = fetch) {
  const coolingUntil = new Map();

  async function complete(system, user, { timeoutMs = 4000, maxTokens = 600 } = {}) {
    for (const p of providers) {
      if ((coolingUntil.get(p.url) || 0) > Date.now()) continue;
      try {
        const res = await fetchImpl(p.url, {
          method: 'POST',
          headers: { authorization: `Bearer ${p.key}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: p.model,
            temperature: 0.4,
            max_tokens: maxTokens,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status === 429) coolingUntil.set(p.url, Date.now() + 60000);
        if (!res.ok) { console.warn(`LLM ${p.model} failed: ${res.status}`); continue; }
        const text = (await res.json()).choices?.[0]?.message?.content?.trim();
        if (text) return text;
      } catch (err) {
        console.warn(`LLM ${p.model} failed: ${err.message}`);
      }
    }
    return null; // every caller has a non-AI fallback
  }

  return { enabled: providers.length > 0, complete };
}

/** Parse the first JSON value in a model reply, or null. */
export function parseJson(text) {
  const match = text && text.match(/[[{][\s\S]*[\]}]/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}
