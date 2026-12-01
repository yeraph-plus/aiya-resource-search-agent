import { Budget } from './budget.ts';
export type FailureDiagnostic = { providerCodes: (number | string)[]; category: 'quota' | 'rate_limit' | 'capacity' | 'authentication' | 'unclassified' };
const knownCodes = new Set(['rate_limit_exceeded', 'insufficient_quota', 'invalid_api_key', 'model_not_found', 'server_error']);
export class HttpFailure extends Error {
  status: number; retryAfter: string | null; diagnostic: FailureDiagnostic;
  constructor(status: number, retryAfter: string | null, diagnostic: FailureDiagnostic = {providerCodes: [], category: 'unclassified'}) {
    super(`HTTP ${status}`); this.status = status; this.diagnostic = diagnostic;
    this.retryAfter = retryAfter && (/^\d{1,6}(?:\.\d{1,3})?$/.test(retryAfter) || /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retryAfter)) ? retryAfter : null;
  }
}
function failureDiagnostic(raw: any): FailureDiagnostic {
  const errors = Array.isArray(raw?.errors) ? raw.errors.slice(0, 8) : raw?.error && typeof raw.error === 'object' ? [raw.error] : [];
  const providerCodes = [...new Set(errors.map((e: any) => e?.code).filter((code: unknown) => (typeof code === 'number' && Number.isSafeInteger(code)) || (typeof code === 'string' && knownCodes.has(code))))] as (number | string)[];
  // Classify provider text without returning any of the untrusted text itself.
  const text = errors.map((e: any) => typeof e?.message === 'string' ? e.message.slice(0, 2000) : '').join(' ').toLowerCase();
  const category = /quota|neurons|daily limit|insufficient_quota/.test(text) ? 'quota' : /capacity|overloaded|overload/.test(text) ? 'capacity' : /rate.limit|too many requests/.test(text) ? 'rate_limit' : /authenticat|api.key|unauthorized|permission/.test(text) ? 'authentication' : 'unclassified';
  return {providerCodes, category};
}
async function readJson(response: Response, signal: AbortSignal, maxBytes: number) {
  const length = Number(response.headers.get('content-length'));
  if (length > maxBytes) { await response.body?.cancel(); throw new Error('response too large'); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('response body missing');
  const chunks: Uint8Array[] = []; let size = 0;
  const onAbort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort', onAbort, {once: true});
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('response too large');
      chunks.push(value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { signal.removeEventListener('abort', onAbort); reader.releaseLock(); }
  signal.throwIfAborted();
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export async function jsonRequest(url: URL | string, init: RequestInit, budget: Budget, fetcher: typeof fetch = fetch, maxBytes = 1_000_000, timeoutMs = 6000, onResponse: (status: number) => void = () => {}): Promise<any> {
  const signal = budget.taskSignal(timeoutMs);
  const response = await fetcher(url, { ...init, signal, redirect: 'error' });
  onResponse(response.status);
  if (!response.ok) {
    let diagnostic: FailureDiagnostic = {providerCodes: [], category: 'unclassified'};
    try { diagnostic = failureDiagnostic(await readJson(response, signal, Math.min(maxBytes, 4096))); } catch { /* Keep the HTTP status even if the bounded error body is unavailable. */ }
    throw new HttpFailure(response.status, response.headers.get('retry-after'), diagnostic);
  }
  const raw = await readJson(response, signal, maxBytes);
  budget.check();
  return raw;
}
