import { randomUUID } from 'node:crypto';
import { Budget } from './budget.ts';
import { jsonRequest } from './http.ts';
import { canonicalUrl } from './core.ts';
import type { searchConfig } from './config.ts';
type Config = ReturnType<typeof searchConfig> & { timeoutMs?: number; token?: string };
export function safeQuery(query: string) {
  const q = query.normalize('NFKC').trim();
  // Conservative probe grammar: disallow engine/category/language overrides even inside quotes.
  if (!q || q.length > 500 || /[!?\r\n\x00-\x1f]/.test(q) || /(?:^|\s):/.test(q) || /%(?:21|3f|3a)/i.test(q)) throw new Error('query contains control syntax or exceeds limits');
  return q;
}
export class SearxngClient {
  config: Config; fetcher: typeof fetch; registered: Set<string> | null = null; version: string | null = null;
  constructor(config: Config, fetcher: typeof fetch = fetch) { this.config = config; this.fetcher = fetcher; }
  // Optional credential for a reverse proxy in front of SearXNG; never logged or echoed.
  auth(): Record<string, unknown> { return this.config.token ? { headers: { authorization: `Bearer ${this.config.token}` } } : {}; }
  async discover(budget: Budget) {
    const raw = await jsonRequest(new URL('config', this.config.base), this.auth(), budget, this.fetcher, 1_000_000);
    if (!Array.isArray(raw.engines) || raw.engines.some((e: any) => typeof e?.name !== 'string')) throw new Error('invalid SearXNG config shape');
    const names = new Set<string>(raw.engines.map((e: any) => e.name));
    if (this.config.engines.some(e => !names.has(e))) throw new Error('configured engine not registered (case sensitive)');
    this.registered = names;
    this.version = typeof raw.version === 'string' ? raw.version.slice(0, 120) : null;
    return { registeredCount: names.size, version: this.version };
  }
  async search(query: string, budget: Budget) {
    const q = safeQuery(query), engines = this.config.engines;
    if (!this.registered || engines.some(e => !this.registered!.has(e))) throw new Error('discover engine registry before search');
    budget.reserveSearch(engines, q);
    const url = new URL('search', this.config.base);
    url.search = new URLSearchParams({ q, engines: engines.join(','), format: 'json', language: this.config.language, safesearch: '0' }).toString();
    const raw = await jsonRequest(url, this.auth(), budget, this.fetcher, 1_000_000, this.config.timeoutMs ?? 6000);
    // Sanity guard against malformed responses: JSON APIs with no page limit (e.g. the Hugging
    // Face engine) legitimately return >500 entries, so the hard failure threshold sits above
    // that; oversized replies are cropped to the same working set the round pipeline uses.
    if (!Array.isArray(raw.results) || raw.results.length > 2000 || (raw.unresponsive_engines != null && !Array.isArray(raw.unresponsive_engines))) throw new Error('invalid search response');
    const failures = (raw.unresponsive_engines ?? []).map((e: any) => {
      if (!Array.isArray(e) || !engines.includes(e[0])) throw new Error('unexpected failure engine');
      // Do not persist upstream text, which may contain URLs or secrets.
      return { engine: e[0] as string, reason: 'unresponsive' };
    });
    const observations = (raw.results as any[]).map((r: any) => {
      const actual = r.engines ?? (typeof r.engine === 'string' ? [r.engine] : []);
      if (!Array.isArray(actual) || !actual.length || actual.some((e: unknown) => typeof e !== 'string' || !engines.includes(e))) throw new Error('search escaped planned engines or lacks provenance');
      if (typeof r.url !== 'string' || typeof r.title !== 'string') throw new Error('invalid search result');
      const url = canonicalUrl(r.url);
      return { id: randomUUID(), title: r.title.slice(0, 300), url, snippet: typeof r.content === 'string' ? r.content.slice(0, 1200) : '', engines: [...new Set<string>(actual as string[])], level: 'search_snippet', match: 'candidate' };
    });
    const merged = new Map<string, typeof observations[number]>();
    for (const o of observations) { const old = merged.get(o.url); if (old) old.engines = [...new Set([...old.engines, ...o.engines])]; else merged.set(o.url, o); }
    return { status: failures.length ? (observations.length ? 'partial' : 'unavailable') : observations.length ? 'observed' : 'empty', version: this.version, plannedEngines: engines, failures, observedCount: merged.size, results: [...merged.values()].slice(0, 8), cropped: merged.size > 8 };
  }
}
