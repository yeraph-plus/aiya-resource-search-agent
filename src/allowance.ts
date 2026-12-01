// Local sequential probe allowance, not a shared account quota or public API limiter.
export class NeuronsAllowance {
  limit: number; used: number; held = 0; uncertain = false;
  constructor(limit: number, used = 0) {
    if (![limit, used].every(Number.isFinite) || limit <= 0 || used < 0) throw new Error('invalid allowance');
    this.limit = limit; this.used = used;
  }
  reserve(upperBound: number) {
    if (!Number.isFinite(upperBound) || upperBound <= 0 || this.held || this.uncertain || this.used + upperBound > this.limit) throw new Error('local neuron allowance exhausted or uncertain');
    this.held = upperBound;
  }
  settle(actual: number | null) {
    if (!this.held) throw new Error('no reserved request');
    if (actual === null || !Number.isFinite(actual) || actual < 0 || actual > this.held) this.uncertain = true;
    this.used += actual !== null && Number.isFinite(actual) && actual >= 0 ? actual : this.held;
    this.held = 0;
  }
}
export function qwen27UpperBound(messages: unknown, extra: unknown = {}) {
  // UTF-8 byte count plus framing slack is a deliberately conservative input-token bound.
  // Official rates observed 2026-11-30; max_completion_tokens=1800 bounds all generated tokens.
  return Math.ceil((Buffer.byteLength(JSON.stringify({messages, extra}), 'utf8') + 4096) * 40909 / 1_000_000 + 1800 * 290909 / 1_000_000);
}
