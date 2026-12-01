export class Budget {
  limits: { model: number; search: number; detail: number; totalMs: number };
  used = { model: 0, search: 0, detail: 0 };
  searches = new Set<string>();
  signal: AbortSignal;
  controller = new AbortController();
  started: number;
  clock: () => number;
  constructor(limits: Partial<Budget['limits']> = {}, signal?: AbortSignal, clock = Date.now) {
    this.limits = { model: 4, search: 6, detail: 3, totalMs: 30_000, ...limits };
    if (Object.values(this.limits).some(v => !Number.isSafeInteger(v) || v < 1) || this.limits.totalMs > 2_147_483_647) throw new Error('invalid budget limits');
    this.clock = clock; this.started = clock();
    this.signal = AbortSignal.any([this.controller.signal, ...(signal ? [signal] : []), AbortSignal.timeout(this.limits.totalMs)]);
  }
  check() {
    this.signal.throwIfAborted();
    if (this.clock() - this.started >= this.limits.totalMs) throw new Error('deadline exceeded');
  }
  reserve(kind: 'model' | 'search' | 'detail', count = 1) {
    this.check();
    if (!Number.isInteger(count) || count < 1 || this.used[kind] + count > this.limits[kind]) throw new Error(`${kind} budget exceeded`);
    this.used[kind] += count;
  }
  reserveSearch(engines: string[], query: string) {
    const keys = engines.map(e => JSON.stringify([e, query.normalize('NFKC').trim().replace(/\s+/g, ' ')]));
    if (new Set(keys).size !== keys.length || keys.some(k => this.searches.has(k))) throw new Error('duplicate search task');
    this.reserve('search', keys.length);
    keys.forEach(k => this.searches.add(k));
  }
  taskSignal(ms = 6000) {
    this.check();
    return AbortSignal.any([this.signal, AbortSignal.timeout(Math.max(1, Math.min(ms, this.limits.totalMs - (this.clock() - this.started))))]);
  }
  close() { this.controller.abort(); }
}
