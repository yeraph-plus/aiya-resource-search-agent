export type ModelConfig = { preset: string; endpoint: string; key: string; model: string; tokenLimitParam: 'max_tokens' | 'max_completion_tokens'; account?: string; reasoningEffort?: string; jsonMode: 'prompt' | 'json_object'; maxOutputTokens?: number };
export function modelConfig(env: Record<string, string | undefined> = process.env): ModelConfig {
  // CLI path only; the server reads its model configuration from the settings store.
  const names = ['MODEL_ENDPOINT', 'MODEL_API_KEY', 'MODEL_NAME'];
  const missing = names.filter(k => !env[k]?.trim());
  if (missing.length) throw new Error(`missing configuration: ${missing.join(', ')}`);
  const preset = env.MODEL_PRESET?.trim() || 'custom';
  const tokenLimitParam = env.MODEL_TOKEN_LIMIT_PARAM?.trim() === 'max_completion_tokens' ? 'max_completion_tokens' : 'max_tokens';
  const jsonMode = env.MODEL_JSON_MODE?.trim() || 'prompt';
  if (!['prompt', 'json_object'].includes(jsonMode)) throw new Error('invalid MODEL_JSON_MODE');
  const reasoningEffort = env.MODEL_REASONING_EFFORT?.trim() || undefined;
  if (reasoningEffort && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(reasoningEffort)) throw new Error('invalid MODEL_REASONING_EFFORT');
  const account = env.MODEL_ACCOUNT_ID?.trim();
  if (preset === 'cloudflare' && (!account || !/^[a-fA-F0-9]{32}$/.test(account))) throw new Error('invalid MODEL_ACCOUNT_ID for the cloudflare preset');
  return { preset, endpoint: env.MODEL_ENDPOINT!.trim(), key: env.MODEL_API_KEY!.trim(), model: env.MODEL_NAME!.trim(), tokenLimitParam, ...(account ? { account } : {}), reasoningEffort, jsonMode: jsonMode as ModelConfig['jsonMode'] };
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
  const keys = ['MODEL_PRESET', 'MODEL_ENDPOINT', 'MODEL_API_KEY', 'MODEL_NAME', 'MODEL_ACCOUNT_ID', 'SEARXNG_BASE_URL', 'SEARXNG_ENGINES'];
  // Presence only: even a malformed URL/token is never echoed.
  return { model: inspect(() => modelConfig(env)), search: inspect(() => searchConfig(env)), configured: Object.fromEntries(keys.map(k => [k, Boolean(env[k]?.trim())])) };
}
