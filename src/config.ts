export type ModelConfig = { provider: 'groq' | 'cloudflare'; key: string; model: string; account?: string; reasoningEffort?: string; jsonMode: 'prompt' | 'json_object'; maxOutputTokens?: number };
export function modelConfig(env: Record<string, string | undefined> = process.env): ModelConfig {
  const provider = env.MODEL_PROVIDER?.trim();
  if (!['groq', 'cloudflare'].includes(provider ?? '')) throw new Error('configure MODEL_PROVIDER=groq or cloudflare');
  const names = provider === 'groq' ? ['GROQ_API_KEY', 'GROQ_MODEL'] : ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_MODEL'];
  const missing = names.filter(k => !env[k]?.trim());
  if (missing.length) throw new Error(`missing configuration: ${missing.join(', ')}`);
  if (provider === 'cloudflare' && !/^[a-fA-F0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID!.trim())) throw new Error('invalid CLOUDFLARE_ACCOUNT_ID');
  const jsonMode = env.MODEL_JSON_MODE?.trim() || 'prompt';
  if (!['prompt', 'json_object'].includes(jsonMode)) throw new Error('invalid MODEL_JSON_MODE');
  const reasoningEffort = env.MODEL_REASONING_EFFORT?.trim() || undefined;
  if (reasoningEffort && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(reasoningEffort)) throw new Error('invalid MODEL_REASONING_EFFORT');
  return { provider: provider as ModelConfig['provider'], key: env[names[0]]!.trim(), model: env[provider === 'groq' ? 'GROQ_MODEL' : 'CLOUDFLARE_MODEL']!.trim(), ...(provider === 'cloudflare' ? { account: env.CLOUDFLARE_ACCOUNT_ID!.trim() } : {}), reasoningEffort, jsonMode: jsonMode as ModelConfig['jsonMode'] };
}
export function searchConfig(env: Record<string, string | undefined> = process.env) {
  if (!env.SEARXNG_BASE_URL?.trim() || !env.SEARXNG_ENGINES?.trim()) throw new Error('missing configuration: SEARXNG_BASE_URL and SEARXNG_ENGINES required');
  const base = new URL(env.SEARXNG_BASE_URL.trim());
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error('invalid SEARXNG_BASE_URL');
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  const engines = env.SEARXNG_ENGINES.split(',').map(s => s.trim());
  if (!engines.length || engines.length > 3 || new Set(engines).size !== engines.length || engines.some(e => !e || e.length > 80 || /[!?\r\n]/.test(e))) throw new Error('configure one to three distinct SEARXNG_ENGINES');
  const language = env.SEARXNG_LANGUAGE?.trim() || 'auto';
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/.test(language)) throw new Error('invalid SEARXNG_LANGUAGE');
  return { base, engines, language };
}
export function doctor(env: Record<string, string | undefined> = process.env) {
  const inspect = (fn: () => unknown) => { try { fn(); return { ready: true, error: null }; } catch (e) { return { ready: false, error: (e as Error).message }; } };
  const keys = ['MODEL_PROVIDER', 'GROQ_API_KEY', 'GROQ_MODEL', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_MODEL', 'SEARXNG_BASE_URL', 'SEARXNG_ENGINES'];
  // Presence only: even a malformed URL/token is never echoed.
  return { model: inspect(() => modelConfig(env)), search: inspect(() => searchConfig(env)), configured: Object.fromEntries(keys.map(k => [k, Boolean(env[k]?.trim())])) };
}
