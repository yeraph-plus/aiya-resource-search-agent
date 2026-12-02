import test from 'node:test';
import assert from 'node:assert/strict';
import { SiteClient, readSiteToken, SITE_TOKEN, SPEND_SOURCE, SiteFailure } from '../src/site.ts';

// The main site's machine endpoints, faked at the fetch boundary with the answer shapes of its integrations controller.
const KEY = 'svc-key-0123456789', TOKEN = '7.ABCDEFGHIJKLMNOP';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});
const wpError = (status: number, code: string, extra: Record<string, unknown> = {}) => json({code, message: 'x', data: {status, ...extra}}, status);
function fakeSite() {
  const state = {banned: false, unreachable: false, hang: false, wrongKey: false, rateLimited: false, balance: 100, claimed: new Set<string>(), issued: new Set<string>(), spends: [] as any[], calls: [] as {path: string; auth: string; body: any}[]};
  const fetcher = (async (input: any, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input)), auth = (init!.headers as any).authorization, body = typeof init!.body === 'string' ? JSON.parse(init!.body) : null;
    state.calls.push({path: url.pathname.replace('/wp-json/aiya/integrations/v1', ''), auth, body});
    if (state.unreachable) throw new TypeError('fetch failed');
    if (state.hang) return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    if (url.pathname.endsWith('/auth/tickets')) {
      if (state.rateLimited) return wpError(429, 'rate_limited');
      if (auth !== `Bearer ${TOKEN}`) return wpError(401, 'rest_forbidden');
      state.issued.add('a'.repeat(32)); return json({ticket: 'a'.repeat(32), expires_at: 1});
    }
    const serviceOk = auth === `Bearer ${KEY}` && !state.wrongKey;
    // Like the site: an unknown ticket is refused even with a valid service key, and a used one is refused again.
    if (url.pathname.endsWith('/auth/tickets/redeem')) {
      if (!serviceOk) return wpError(401, 'aiya_service_unauthorized');
      if (!state.issued.has(body.ticket)) return wpError(401, 'aiya_ticket_invalid');
      state.issued.delete(body.ticket);
      return json({userId: 7, displayName: 'Alice', banned: state.banned});
    }
    if (url.pathname.endsWith('/credits/balance')) return serviceOk ? json({balance: state.balance}) : wpError(401, 'aiya_service_unauthorized');
    if (url.pathname.endsWith('/credits/spend')) {
      if (!serviceOk) return wpError(401, 'aiya_service_unauthorized');
      if (body.dedupe && state.claimed.has(body.dedupe)) return json({balance: state.balance, duplicate: true});
      if (body.dedupe) state.claimed.add(body.dedupe);
      state.spends.push(body);
      if (state.banned) return wpError(403, 'aiya_account_disabled');
      if (body.amount > state.balance) return wpError(409, 'aiya_credit_insufficient', {balance: state.balance});
      state.balance -= body.amount;
      return json({balance: state.balance, duplicate: false});
    }
    return wpError(404, 'rest_no_route');
  }) as unknown as typeof fetch;
  return {state, fetcher};
}
const config = () => ({serviceUrl: 'https://wp.example.test', serviceKey: KEY, pricePerRound: 5, loginUrl: 'https://www.example.test/'});

test('the session cookie is read by name and only a bearer-shaped value is ever forwarded', () => {
  assert.equal(readSiteToken('other=1; aiya_session=7.ABCDEFGHIJKLMNOP; x=y', 'aiya_session'), TOKEN);
  assert.equal(readSiteToken('aiya_session=not-a-token', 'aiya_session'), null);
  assert.equal(readSiteToken(undefined, 'aiya_session'), null);
  assert.equal(SITE_TOKEN.test('7.ABCDEFGHIJKLMNOP'), true);
  assert.equal(SITE_TOKEN.test('abc.def'), false);
  assert.equal(SITE_TOKEN.test('12345678901.' + 'A'.repeat(200)), false);
});

test('identity: ticket with the bearer, redeem with the service key, cached per bearer for 60 s; banned and bad cookies are anonymous', async () => {
  const {state, fetcher} = fakeSite();
  let clock = 1_000_000;
  const site = new SiteClient(config, fetcher, () => clock);
  assert.deepEqual(await site.identify(null), {state: 'none'});
  assert.deepEqual(await site.identify('garbage'), {state: 'none'});
  assert.equal(state.calls.length, 0, 'no cookie, no site request');
  const first = await site.identify(TOKEN);
  assert.deepEqual(first, {state: 'ok', identity: {userId: 7, displayName: 'Alice'}});
  assert.deepEqual(state.calls.map(c => [c.path, c.auth]), [['/auth/tickets', `Bearer ${TOKEN}`], ['/auth/tickets/redeem', `Bearer ${KEY}`]]);
  assert.equal(state.calls[1]!.body.ticket, 'a'.repeat(32), 'the one-time ticket travels, the bearer does not travel further');
  assert.deepEqual(await site.identify(TOKEN), first);
  assert.equal(state.calls.length, 2, 'cached');
  clock += 61_000;
  await site.identify(TOKEN);
  assert.equal(state.calls.length, 4, 're-resolved after the identity TTL');
  state.banned = true; clock += 61_000;
  assert.deepEqual(await site.identify(TOKEN), {state: 'none', reason: 'banned'}, 'a banned holder is a definitive negative, distinguishable from an anonymous visitor');
  assert.equal(state.spends.length, 0);
});

test('identity: an unreachable site or a bad service key fails closed instead of turning the visitor anonymous', async () => {
  const {state, fetcher} = fakeSite();
  let clock = 1_000_000;
  const site = new SiteClient(config, fetcher, () => clock);
  state.unreachable = true;
  assert.deepEqual(await site.identify(TOKEN), {state: 'fail', code: 'site_unavailable'});
  state.unreachable = false; clock += 16_000;
  assert.deepEqual(await site.identify(TOKEN), {state: 'ok', identity: {userId: 7, displayName: 'Alice'}}, 'retried after the short failure TTL');
  state.wrongKey = true; clock += 61_000;
  assert.deepEqual(await site.identify(TOKEN), {state: 'fail', code: 'site_not_configured'});
  assert.deepEqual(await new SiteClient(() => null, fetcher).identify(TOKEN), {state: 'fail', code: 'site_not_configured'});
});

test('spend: the ledger body shape, duplicate is a success, refusals carry the balance, unknown outcomes never look refused', async () => {
  const {state, fetcher} = fakeSite();
  let clock = 1;
  const site = new SiteClient(config, fetcher, () => clock, 200);
  assert.deepEqual(await site.spend(7, 5, 'search:round-1', 'rsr:abc'), {balance: 95, duplicate: false});
  assert.deepEqual(state.spends[0], {userId: 7, amount: 5, source: SPEND_SOURCE, ref: 'search:round-1', dedupe: 'rsr:abc'});
  assert.equal(SPEND_SOURCE.length <= 32 && /^[a-z0-9_]+$/.test(SPEND_SOURCE), true);
  assert.deepEqual(await site.spend(7, 5, 'search:round-1', 'rsr:abc'), {balance: 95, duplicate: true}, 'the same key never deducts again');
  assert.equal(await site.balance(7), 95);
  state.balance = 3;
  await assert.rejects(site.spend(7, 5, 'search:round-2', 'rsr:def'), (e: unknown) => e instanceof SiteFailure && e.kind === 'rejected' && e.code === 'site_insufficient_credits' && e.details.balance === 3);
  state.banned = true;
  await assert.rejects(site.spend(7, 1, 'search:round-3', 'rsr:ghi'), (e: unknown) => e instanceof SiteFailure && e.kind === 'rejected' && e.code === 'site_account_disabled');
  state.banned = false; state.hang = true;
  await assert.rejects(site.spend(7, 5, 'search:round-4', 'rsr:jkl'), (e: unknown) => e instanceof SiteFailure && e.kind === 'unreachable', 'a timed-out charge is unknown, not refused');
  state.hang = false; state.wrongKey = true;
  await assert.rejects(site.spend(7, 5, 'search:round-5', 'rsr:mno'), (e: unknown) => e instanceof SiteFailure && e.kind === 'rejected' && e.code === 'site_not_configured');
  state.wrongKey = false; state.unreachable = true; clock += 16_000;
  assert.equal(await site.balance(7), null, 'a failed balance read is null, not zero');
});

test('the administrator check tells an accepted service key from a wrong one without moving credits', async () => {
  const {state, fetcher} = fakeSite();
  const site = new SiteClient(config, fetcher, () => 1, 200);
  assert.deepEqual(await site.probe(), {ok: true, code: 'service_key_accepted'});
  assert.equal(state.calls[0]!.body.ticket, '0'.repeat(32));
  state.wrongKey = true;
  assert.deepEqual(await site.probe(), {ok: false, code: 'site_not_configured'});
  state.unreachable = true;
  assert.deepEqual(await site.probe(), {ok: false, code: 'site_unavailable'});
  assert.equal(state.spends.length, 0);
});

test('identity: a rate-limited site is unavailable, never an anonymous visitor', async () => {
  const {state, fetcher} = fakeSite();
  let clock = 1_000_000;
  const site = new SiteClient(config, fetcher, () => clock);
  state.rateLimited = true;
  assert.deepEqual(await site.identify(TOKEN), {state: 'fail', code: 'site_rate_limited'});
  assert.equal(state.calls.length, 1, 'the rate limit is cached briefly like any other failure');
  clock += 16_000;
  state.rateLimited = false;
  assert.deepEqual(await site.identify(TOKEN), {state: 'ok', identity: {userId: 7, displayName: 'Alice'}});
});

test('identity: a run of consecutive site failures pauses forwarding instead of hammering the site', async () => {
  const {state, fetcher} = fakeSite();
  let clock = 1_000_000;
  const site = new SiteClient(config, fetcher, () => clock);
  // Fresh invalid bearers bypass the per-bearer cache, so a spray reaches the site once each — until the backoff.
  const spray = (i: string) => `7.SPRAYBEARER${'A'.repeat(12)}${i}`;
  for (let i = 0; i < 10; i++) assert.deepEqual(await site.identify(spray(String(i))), {state: 'none'});
  const callsAfterSpray = state.calls.length;
  assert.ok(callsAfterSpray >= 10, 'each fresh bearer did reach the site');
  assert.deepEqual(await site.identify(spray('Z')), {state: 'fail', code: 'site_throttled'});
  assert.equal(state.calls.length, callsAfterSpray, 'no further traffic while paused');
  clock += 31_000;
  assert.deepEqual(await site.identify(TOKEN), {state: 'ok', identity: {userId: 7, displayName: 'Alice'}}, 'forwarding resumes after the pause');
});
