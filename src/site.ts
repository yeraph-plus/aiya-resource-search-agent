// R3-D: the main-site association, following the hah-client design. The main site's front end writes the visitor's
// session bearer into an HttpOnly cookie scoped to the registrable root (aiya_session), so the cookie reaches this
// app when it is deployed on a sibling subdomain. This adapter reads that cookie, mints a one-time ticket with the
// bearer, redeems it with the service key (the only credential this app keeps) and charges the site ledger.
// The bearer and the service key never leave the server: not in responses, not in logs, not in the browser.
// Contract verified against the main site's aiya/integrations/v1 controller (2026-12-02):
//   POST /auth/tickets          user bearer  -> {ticket, expires_at}      (60 s, one redemption, 30 per user / 10 min)
//   POST /auth/tickets/redeem   service key  -> {userId, displayName, banned}
//   GET  /credits/balance?userId service key -> {balance}
//   POST /credits/spend         service key  -> {balance, duplicate}; userId>=1, amount>=1, source ^[a-z0-9_]+$
//                                                            (<=32), ref<=64, dedupe<=80, unique per (dedupe, user)
// Refusals: 409 aiya_credit_insufficient (data.balance), 403 aiya_account_disabled, 400 invalid holder/amount,
// 401 aiya_service_unauthorized (bad key), 503 aiya_service_disabled (site key not configured), 429 rate limited.
import { createHash } from 'node:crypto';
import { AppError } from './settings.ts';

// Site bearers are `{userId}.{secret}` alphanumerics; anything else is not a session and is never forwarded.
export const SITE_TOKEN = /^[0-9]{1,10}\.[A-Za-z0-9]{16,128}$/;
export const INTEGRATIONS = '/wp-json/aiya/integrations/v1';
const IDENTITY_TTL_MS = 60 * 1000, FAILURE_TTL_MS = 15 * 1000, BALANCE_TTL_MS = 15 * 1000;
const CACHE_MAX = 512, CACHE_KEEP = 256, MAX_BODY = 65536, TIMEOUT_MS = 5000;
// Process-level backoff: cookie-shaped garbage sprayed with fresh bearers bypasses the per-bearer cache, so a run of
// consecutive network negatives (unreachable, refused, rate limited) pauses all forwarding to the site for a while.
const NEGATIVE_LIMIT = 10, PAUSE_MS = 30 * 1000;
export const SPEND_SOURCE = 'search_round';

export type SiteIdentity = {userId: number; displayName: string};
// ok: a verified, unbanned site user. none: a definitive negative (no cookie, malformed, expired, banned). fail: the
// site or the integration is unavailable; charged actions must fail closed rather than treat this as a visitor.
export type IdentityState = {state: 'ok'; identity: SiteIdentity} | {state: 'none'; reason?: 'banned'} | {state: 'fail'; code: string};
export type SiteConfig = {serviceUrl: string; serviceKey: string; pricePerRound: number; loginUrl: string};

// unreachable: the outcome is unknown (network, timeout, 5xx, malformed answer). rejected: the site answered
// definitively and nothing was booked (insufficient, banned, bad key, rate limit).
export class SiteFailure extends AppError {
  kind: 'unreachable' | 'rejected';
  constructor(kind: 'unreachable' | 'rejected', status: number, code: string, details: Record<string, unknown> = {}) {super(status, code, details);this.kind = kind;}
}

export function readSiteToken(cookieHeader: string | undefined, name: string): string | null {
  for (const part of (cookieHeader ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {const value = part.slice(i + 1).trim();return SITE_TOKEN.test(value) ? value : null;}
  }
  return null;
}
const cacheKey = (bearer: string) => createHash('sha256').update(bearer).digest('hex').slice(0, 24);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && Number.isFinite(v);

export class SiteClient {
  private config: () => SiteConfig | null;
  private fetcher: typeof fetch;
  private now: () => number;
  private timeoutMs: number;
  private identities = new Map<string, {state: IdentityState; expires: number}>();
  private balances = new Map<number, {value: number; expires: number}>();
  private negatives = 0;
  private pausedUntil = 0;
  constructor(config: () => SiteConfig | null, fetcher: typeof fetch = fetch, now: () => number = Date.now, timeoutMs = TIMEOUT_MS) {this.config = config;this.fetcher = fetcher;this.now = now;this.timeoutMs = timeoutMs;}
  get configured(): boolean {const c = this.config();return Boolean(c && c.serviceUrl && c.serviceKey);}

  async identify(token: string | null): Promise<IdentityState> {
    const c = this.config();
    if (!c || !c.serviceUrl || !c.serviceKey) return {state: 'fail', code: 'site_not_configured'};
    if (!token || !SITE_TOKEN.test(token)) return {state: 'none'};
    const key = cacheKey(token), hit = this.identities.get(key);
    if (hit && hit.expires > this.now()) return hit.state;
    if (this.pausedUntil > this.now()) return {state: 'fail', code: 'site_throttled'};
    const remember = (state: IdentityState, ttl: number) => {this.identities.set(key, {state, expires: this.now() + ttl});this.sweep();return state;};
    let identity: SiteIdentity;
    try {
      const issued = await this.call(`${INTEGRATIONS}/auth/tickets`, {method: 'POST', auth: `Bearer ${token}`});
      if (typeof issued.ticket !== 'string' || !issued.ticket) throw new SiteFailure('unreachable', 502, 'site_unavailable');
      const data = await this.call(`${INTEGRATIONS}/auth/tickets/redeem`, {method: 'POST', auth: `Bearer ${c.serviceKey}`, body: {ticket: issued.ticket}});
      const userId = Number(data.userId);
      if (!isInt(userId) || userId <= 0) throw new SiteFailure('unreachable', 502, 'site_unavailable');
      identity = {userId, displayName: typeof data.displayName === 'string' ? data.displayName.slice(0, 80) : ''};
      if (data.banned === true) return remember({state: 'none', reason: 'banned'}, IDENTITY_TTL_MS);
    } catch (e) {
      const failure = e instanceof SiteFailure ? e : new SiteFailure('unreachable', 503, 'site_unavailable');
      // Unreachable and rate limited are retried sooner; a bad service key is a configuration fault; any other refusal
      // means the cookie is no good. A rate limit says nothing about the cookie, so it must not read as "not signed in".
      const transient = failure.kind === 'unreachable' || failure.code === 'site_rate_limited';
      this.noteNegative();
      if (transient || failure.code === 'site_not_configured') return remember({state: 'fail', code: failure.code}, transient ? FAILURE_TTL_MS : IDENTITY_TTL_MS);
      return remember({state: 'none'}, IDENTITY_TTL_MS);
    }
    this.negatives = 0;
    return remember({state: 'ok', identity}, IDENTITY_TTL_MS);
  }
  private noteNegative() {
    this.negatives++;
    if (this.negatives < NEGATIVE_LIMIT) return;
    this.pausedUntil = this.now() + PAUSE_MS;
    this.negatives = 0;
  }

  // Read-only balance for a verified identity; failures surface as null rather than blocking the page.
  async balance(userId: number): Promise<number | null> {
    const hit = this.balances.get(userId);
    if (hit && hit.expires > this.now()) return hit.value;
    try {
      const data = await this.call(`${INTEGRATIONS}/credits/balance`, {method: 'GET', auth: `Bearer ${this.config()!.serviceKey}`, query: {userId: String(userId)}});
      if (!isInt(data.balance)) throw new SiteFailure('unreachable', 502, 'site_unavailable');
      this.noteBalance(userId, data.balance);
      return data.balance;
    } catch {return null;}
  }
  noteBalance(userId: number, value: number) {this.balances.set(userId, {value, expires: this.now() + BALANCE_TTL_MS});}

  async spend(userId: number, amount: number, ref: string, dedupe: string): Promise<{balance: number; duplicate: boolean}> {
    const data = await this.call(`${INTEGRATIONS}/credits/spend`, {method: 'POST', auth: `Bearer ${this.config()!.serviceKey}`, body: {userId, amount, source: SPEND_SOURCE, ref, dedupe}});
    if (!isInt(data.balance) || data.balance < 0) throw new SiteFailure('unreachable', 502, 'site_unavailable');
    this.noteBalance(userId, data.balance);
    return {balance: data.balance, duplicate: data.duplicate === true};
  }

  // Administrator check: a syntactically valid but unknown ticket answers 401 aiya_ticket_invalid when the service key
  // is accepted, 401 aiya_service_unauthorized when it is wrong. No credits move.
  async probe(): Promise<{ok: boolean; code: string}> {
    const c = this.config();
    if (!c || !c.serviceUrl || !c.serviceKey) return {ok: false, code: 'site_not_configured'};
    try {await this.call(`${INTEGRATIONS}/auth/tickets/redeem`, {method: 'POST', auth: `Bearer ${c.serviceKey}`, body: {ticket: '0'.repeat(32)}});}
    catch (e) {
      if (e instanceof SiteFailure && e.kind === 'rejected' && e.code === 'site_signin_required') return {ok: true, code: 'service_key_accepted'};
      return {ok: false, code: e instanceof SiteFailure ? e.code : 'site_unavailable'};
    }
    return {ok: false, code: 'unexpected_answer'};
  }

  private async call(path: string, init: {method: 'GET' | 'POST'; auth: string; body?: unknown; query?: Record<string, string>}): Promise<any> {
    const c = this.config();
    if (!c || !c.serviceUrl) throw new SiteFailure('unreachable', 503, 'site_not_configured');
    const url = new URL(c.serviceUrl + path);
    for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
    let response: Response;
    try {
      response = await this.fetcher(url, {method: init.method, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
        headers: {authorization: init.auth, ...(init.body ? {'content-type': 'application/json'} : {})}, body: init.body ? JSON.stringify(init.body) : undefined});
    } catch {throw new SiteFailure('unreachable', 503, 'site_unavailable');}
    const text = await response.text().catch(() => '');
    if (response.status >= 500 || text.length > MAX_BODY) throw new SiteFailure('unreachable', 503, 'site_unavailable');
    let data: any = null;
    try {data = text ? JSON.parse(text) : null;} catch { /* a non-JSON answer is rejected below */ }
    if (response.ok) {
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SiteFailure('unreachable', 502, 'site_unavailable');
      return data;
    }
    if (response.status < 400 || response.status >= 500 || !data || typeof data !== 'object') throw new SiteFailure('unreachable', 502, 'site_unavailable');
    throw this.reject(response.status, data);
  }
  private reject(status: number, data: {code?: unknown; data?: {balance?: unknown}}): SiteFailure {
    const code = typeof data.code === 'string' ? data.code : '', balance = data.data?.balance;
    if (code === 'aiya_service_unauthorized' || code === 'aiya_service_disabled') return new SiteFailure('rejected', 503, 'site_not_configured');
    if (status === 409) return new SiteFailure('rejected', 409, 'site_insufficient_credits', isInt(balance) ? {balance} : {});
    if (status === 403) return new SiteFailure('rejected', 403, 'site_account_disabled');
    if (status === 401) return new SiteFailure('rejected', 401, 'site_signin_required');
    if (status === 429) return new SiteFailure('rejected', 429, 'site_rate_limited');
    return new SiteFailure('rejected', 503, 'site_unavailable');
  }
  // Bounds the identity cache: cookie-shaped garbage sprayed at public endpoints must not grow it without limit.
  private sweep() {
    if (this.identities.size <= CACHE_MAX) return;
    const now = this.now();
    const live = [...this.identities].filter(([, v]) => v.expires > now);
    this.identities = new Map(live.length > CACHE_KEEP ? live.slice(-CACHE_KEEP) : live);
  }
}
