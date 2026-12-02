import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { openStore } from '../src/storage.ts';
import { createRuntime } from '../src/runtime.ts';
import { createApp } from '../src/server.ts';
import { AppError } from '../src/settings.ts';

// Core mode end to end: real store, real runtime, real HTTP app; only HTTP upstream is faked — the model, SearXNG and
// the main site's aiya/integrations/v1 endpoints, answering with the shapes of the site's integrations controller.
const PASSWORD = 'core mode test password', KEY = 'svc-key-0123456789', TOKEN = '7.ABCDEFGHIJKLMNOP', BANNED = '7.BANNEDBANNEDBANN', OTHER = '7.OTHEROTHEROTHERS', SECRET = 'core mode test secret 0123456789';
const ENGINES = ['nyaa', 'steam', 'mwmbl', 'aiya423down', 'aiyaghxi'];
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});
const wpError = (status: number, code: string, extra: Record<string, unknown> = {}) => json({code, message: 'site says no', data: {status, ...extra}}, status);
const intent = {subject: 'Frieren', mediaTypes: ['anime'], task: 'resource', resourceKind: 'unspecified', constraints: {season: null, year: null, platform: null, language: null, siteScope: 'any', siteIds: [], excludedSiteIds: [], excludedDeliveries: []}, needsClarification: false, claims: [{field: 'mediaTypes', userTurn: 0, quote: '动漫'}]};
type Round = {status: string; reason?: string; execution?: string; charge: {status: string; price: number; balance: number | null; reason?: string} | null; attempted: {sourceId: string; status: string}[]; cursor: string | null};

const world = {searches: [] as string[], siteCalls: [] as string[], spends: [] as any[], attempts: [] as any[], tickets: 0, issued: new Set<string>(),
  site: {balance: 100, banned: false, unreachable: false, hang: false, wrongKey: false, claimed: new Set<string>()},
  reset() {this.searches = []; this.siteCalls = []; this.spends = []; this.attempts = []; this.tickets = 0; this.site.claimed.clear();}};
const fetcher = (async (input: any, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input)), auth = ((init?.headers ?? {}) as any).authorization as string | undefined, body = typeof init!.body === 'string' ? JSON.parse(init?.body as string) : null;
  if (url.hostname === 'wp.example.test') {
    const path = url.pathname.replace('/wp-json/aiya/integrations/v1', '');
    world.siteCalls.push(path);
    if (path === '/credits/spend') world.attempts.push(body);
    if (world.site.unreachable) throw new TypeError('fetch failed');
    if (world.site.hang) return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    // Three site sessions: the regular user, one whose holder is banned, and one used while the site is unreachable.
    // The identity cache is keyed by bearer and the failure cache lasts 15 s of real time, so each scenario needs its own.
    if (path === '/auth/tickets') {
      const known: Record<string, string> = {[TOKEN]: 'a'.repeat(32), [BANNED]: 'b'.repeat(32), [OTHER]: 'c'.repeat(32)};
      if (!auth || !known[auth.slice(7)]) return wpError(401, 'rest_forbidden');
      world.tickets++; world.issued.add(known[auth.slice(7)]!); return json({ticket: known[auth.slice(7)], expires_at: 1});
    }
    const serviceOk = auth === `Bearer ${KEY}` && !world.site.wrongKey;
    // Like the site: an unknown ticket is refused even with a valid service key, and a used one is refused again.
    if (path === '/auth/tickets/redeem') {
      if (!serviceOk) return wpError(401, 'aiya_service_unauthorized');
      if (!world.issued.has(body.ticket)) return wpError(401, 'aiya_ticket_invalid');
      world.issued.delete(body.ticket);
      return json({userId: 7, displayName: 'Alice', banned: body.ticket === 'b'.repeat(32)});
    }
    if (path === '/credits/balance') return serviceOk ? json({balance: world.site.balance}) : wpError(401, 'aiya_service_unauthorized');
    if (path === '/credits/spend') {
      if (!serviceOk) return wpError(401, 'aiya_service_unauthorized');
      if (world.site.claimed.has(body.dedupe)) return json({balance: world.site.balance, duplicate: true});
      world.site.claimed.add(body.dedupe);
      if (body.amount > world.site.balance) return wpError(409, 'aiya_credit_insufficient', {balance: world.site.balance});
      world.site.balance -= body.amount; world.spends.push(body);
      return json({balance: world.site.balance, duplicate: false});
    }
    return wpError(404, 'rest_no_route');
  }
  if (url.pathname.endsWith('/config')) return json({engines: ENGINES.map(name => ({name})), version: 'fixture'});
  if (url.pathname.endsWith('/search')) {
    const engine = url.searchParams.get('engines')!.split(',')[0]!;
    world.searches.push(engine);
    const results = engine === 'nyaa' ? [{url: 'https://nyaa.si/?c=1_2&q=Frieren', title: 'Frieren'}] : [];
    return json({results: results.map(r => ({url: r.url, title: r.title, content: '', engine})), unresponsive_engines: []});
  }
  assert.equal(url.href, 'https://api.groq.example/v1/chat/completions', 'only the configured endpoint is called');
  const messages = (body as {messages: {role: string; content: string}[]}).messages;
  const review = messages.some(m => m.role === 'system' && m.content.includes('资源候选检查器'));
  return json({model: 'fixture-returned', choices: [{message: {content: JSON.stringify(review ? {relevantIds: [], expansion: null} : intent)}}], usage: {prompt_tokens: 12, completion_tokens: 8, total_tokens: 20}});
}) as unknown as typeof fetch;

const caps = {siteIntegration: true, sessionCookie: 'aiya_session'}, capsOff = {siteIntegration: false, sessionCookie: 'aiya_session'};
const model = {preset: 'groq' as const, model: 'fixture-model', endpoint: 'https://api.groq.example/v1/chat/completions', tokenLimitParam: 'max_tokens' as const, jsonMode: 'prompt' as const, reasoningEffort: '', timeoutMs: 3000, maxOutputTokens: 1800};
async function boot(dir: string, capabilities: {siteIntegration: boolean; sessionCookie: string}) {
  const store = await openStore({dataDir: dir, env: {ADMIN_INITIAL_PASSWORD: PASSWORD}, capabilities});
  const runtime = await createRuntime({snapshot: () => store.snapshot(), fetcher, sources: store.sources, cursorSecret: SECRET});
  const app = createApp({sources: runtime.sources, readiness: runtime.readiness, round: runtime.round, verifyCursor: runtime.verifyCursor, probe: runtime.probe, bundleVersion: runtime.bundleVersion, recipes: runtime.recipes}, {store, staticDir: null, manifestPath: null, fetcher, siteTimeoutMs: 200});
  app.listen(0, '127.0.0.1'); await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const stop = async () => {app.closeAllConnections(); await new Promise<void>(resolve => app.close(() => resolve())); store.close();};
  return {store, base, stop};
}
type Sent = {status: number; result?: Round; error?: string; text: string};
async function send(base: string, body: unknown, cookie?: string): Promise<Sent> {
  const res = await fetch(base + '/api/chat/rounds', {method: 'POST', headers: {'content-type': 'application/json', ...(cookie ? {cookie} : {})}, body: JSON.stringify(body)});
  const text = await res.text();
  if (!res.ok) return {status: res.status, error: (JSON.parse(text) as {error: string}).error, text};
  const block = text.split('\n\n').find(b => b.startsWith('event: result\n'));
  return {status: res.status, result: block ? JSON.parse(block.split('\n').find(l => l.startsWith('data: '))!.slice(6)) as Round : undefined, text};
}
const bootstrap = async (base: string, cookie?: string) => (await fetch(base + '/api/bootstrap', {headers: cookie ? {cookie} : {}})).json() as Promise<any>;
const body = (roundId: string, content: string, cursor?: string | null) => ({roundId, messages: [{role: 'user', content: content}], ...(cursor ? {cursor} : {})});
// Each round writes a metadata report into the ignored eval/runs directory; tests remove the ones they produced.
const runsDir = new URL('../eval/runs/', import.meta.url);
const reportSnapshot = async () => new Set(await readdir(runsDir));
const removeReports = async (before: Set<string>) => {for (const name of await readdir(runsDir)) if (!before.has(name)) await rm(new URL('../eval/runs/' + name, import.meta.url), {force: true});};

test('core mode: identity from the site cookie, one charge per round, no free fallback, durable idempotency across restarts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rsa-site-')), reports = await reportSnapshot();
  let {store, base, stop} = await boot(dir, caps);
  const save = (patch: any, secrets: any = {}) => {const view = store.view(); return store.save({expectedVersion: view.version, settings: {...view.settings, ...patch}, secrets});};
  try {
    // Plain mode: nothing about the site is exposed and no site request is made.
    save({access: 'public', model, search: {baseUrl: 'http://searxng.test/', language: 'auto', timeoutMs: 3000, sitesPerRound: 3}}, {modelKey: {value: 'FAKE-test-key', clear: false}});
    store.sources.recordInstance({registered: ENGINES, version: 'fixture', checkedAt: Date.now(), url: 'http://searxng.test/'});
    world.reset(); world.searches = [];
    let boot0 = await bootstrap(base, TOKEN);
    assert.equal(boot0.access, 'public'); assert.equal('site' in boot0, false, 'no site key outside core mode'); assert.equal(boot0.admin, false);
    const sent = await send(base, body('public-round-0001', '找动漫 Frieren 的资源'), `aiya_session=${TOKEN}`);
    assert.equal(sent.status, 200); assert.ok(sent.result);
    assert.equal(world.siteCalls.length, 0, 'a plain deployment never talks to the main site');

    // Switching to core needs the deployment switch and a complete configuration.
    assert.throws(() => save({access: 'core'}), (e: unknown) => e instanceof AppError && e.code === 'site_incomplete');
    save({access: 'core', site: {serviceUrl: 'https://wp.example.test', loginUrl: 'https://www.example.test/', pricePerRound: 5}}, {siteServiceKey: {value: KEY, clear: false}});

    // Identity gate, answered as JSON before any search could start.
    world.reset(); world.searches = [];
    assert.equal((await send(base, body('core-anon-00001', '找动漫 Frieren 的资源'))).error, 'site_signin_required');
    assert.equal((await send(base, body('core-anon-00002', '找动漫 Frieren 的资源'), 'aiya_session=not-a-token')).error, 'site_signin_required');
    world.site.banned = true;
    const banned = await send(base, body('core-banned-0001', '找动漫 Frieren 的资源'), `aiya_session=${BANNED}`);
    assert.deepEqual([banned.status, banned.error], [403, 'site_account_disabled'], 'a banned holder is told so, not asked to sign in');
    const bannedBoot = await bootstrap(base, `aiya_session=${BANNED}`);
    assert.deepEqual([bannedBoot.site.identity, bannedBoot.site.available, bannedBoot.site.disabled], [null, true, true]);
    world.site.unreachable = true;
    const down = await send(base, body('core-down-00001', '找动漫 Frieren 的资源'), `aiya_session=${OTHER}`);
    assert.deepEqual([down.status, down.error], [503, 'site_unavailable']);
    world.site.unreachable = false;
    assert.equal(world.searches.length, 0); assert.equal(world.spends.length, 0);
    assert.equal(store.rounds.get('site:7', 'core-down-00001'), undefined, 'a refused identity never claims a round');

    // Bootstrap shows the signed-in site user, balance and price — never the service key or the bearer.
    const boot1 = await bootstrap(base, `aiya_session=${TOKEN}`);
    assert.deepEqual([boot1.access, boot1.admin, boot1.site.configured, boot1.site.available, boot1.site.loginUrl, boot1.site.pricePerRound, boot1.site.identity, boot1.site.balance], ['core', false, true, true, 'https://www.example.test/', 5, {userId: 7, displayName: 'Alice'}, 100]);
    assert.ok(!JSON.stringify(boot1).includes(KEY) && !JSON.stringify(boot1).includes(TOKEN));

    // Insufficient credits: nothing is searched, the refusal carries the balance, nothing is booked.
    world.site.balance = 3; world.reset(); world.searches = [];
    const poor = await send(base, body('core-poor-00001', '找动漫 Frieren 的资源'), `aiya_session=${TOKEN}`);
    assert.deepEqual([poor.status, poor.result!.status, poor.result!.reason, poor.result!.charge], [200, 'unavailable', 'site_insufficient_credits', {status: 'refused', price: 5, balance: 3, reason: 'site_insufficient_credits'}]);
    assert.equal(world.searches.length, 0); assert.equal(world.spends.length, 0);
    assert.deepEqual([store.rounds.get('site:7', 'core-poor-00001')!.state, store.rounds.get('site:7', 'core-poor-00001')!.charge], ['failed', 'refused']);

    // A paid round: identity resolved through ticket and redeem, one spend before the batch, the ledger row closed.
    world.site.balance = 100; world.reset(); world.searches = [];
    const paid = await send(base, body('core-paid-00001', '找动漫 Frieren 的资源'), `aiya_session=${TOKEN}`);
    assert.deepEqual([paid.status, paid.result!.status, paid.result!.charge], [200, 'partial', {status: 'charged', price: 5, balance: 95}]);
    assert.equal(world.searches.length, paid.result!.attempted.length, 'the batch ran once');
    assert.deepEqual(world.siteCalls, ['/credits/spend'], 'the identity resolved at bootstrap is reused for 60 s: one spend, no second ticket');
    const spend = world.spends[0]!;
    assert.deepEqual([spend.userId, spend.amount, spend.source, spend.ref, spend.dedupe.length <= 80, spend.dedupe.startsWith('rsr:')], [7, 5, 'search_round', 'search:core-paid-00001', true, true]);
    const row = store.rounds.get('site:7', 'core-paid-00001')!;
    assert.deepEqual([row.state, row.charge, row.price, row.balance], ['completed', 'charged', 5, 95]);
    assert.ok(!JSON.stringify(row).includes('Frieren'), 'the ledger keeps no query text');

    // Resubmitting the same round replays the stored outcome: no second spend, no second search.
    const before = world.searches.length;
    const again = await send(base, body('core-paid-00001', '找动漫 Frieren 的资源'), `aiya_session=${TOKEN}`);
    assert.equal(again.status, 200); assert.equal(again.result!.charge?.status, 'charged');
    assert.equal(world.spends.length, 1); assert.equal(world.searches.length, before);
    assert.equal((await send(base, body('core-paid-00001', '换一个目标 Stardew Valley'), `aiya_session=${TOKEN}`)).error, 'round_id_reused');

    // An unanswered charge is unknown: nothing is searched, no new key is minted, the same key is retried on resubmission.
    world.reset(); world.searches = []; world.site.hang = true;
    const hung = await send(base, body('core-unknown-0001', '找动漫 Frieren 的资源'), `aiya_session=${TOKEN}`);
    assert.deepEqual([hung.result!.charge, world.searches.length], [{status: 'unknown', price: 5, balance: null, reason: 'site_charge_unknown'}, 0]);
    assert.equal(store.rounds.get('site:7', 'core-unknown-0001')!.charge, 'unknown');
    world.site.hang = false;
    const confirmed = await send(base, body('core-unknown-0001', '找动漫 Frieren 的资源'), `aiya_session=${TOKEN}`);
    assert.deepEqual([confirmed.result!.status, confirmed.result!.charge!.status, world.spends.length, world.searches.length], ['partial', 'charged', 1, confirmed.result!.attempted.length]);
    assert.equal(world.attempts.length, 2); assert.equal(world.attempts[0].dedupe, world.attempts[1].dedupe, 'the retry reuses the stored dedupe key');
    assert.equal(world.site.balance, 90);

    // A duplicate answer from the site (the key was already booked) lets the round run without a new deduction.
    world.reset(); world.searches = [];
    const dupId = 'core-duplicate-01';
    world.site.claimed.add('rsr:' + (await import('node:crypto')).createHash('sha256').update(`${store.instanceId}:site:7:${dupId}`).digest('hex').slice(0, 48));
    const dup = await send(base, body(dupId, '找动漫 Frieren 的资源'), `aiya_session=${TOKEN}`);
    assert.deepEqual([dup.result!.status, dup.result!.charge, world.spends.length, world.searches.length], ['partial', {status: 'duplicate', price: 5, balance: 90}, 0, dup.result!.attempted.length]);
    assert.equal(store.rounds.get('site:7', dupId)!.charge, 'duplicate');

    // Rounds that search nothing are free: the target's sources are exhausted, so "继续" charges nothing.
    world.reset(); world.searches = [];
    const done = await send(base, body('core-nosearch-001', '继续', dup.result!.cursor), `aiya_session=${TOKEN}`);
    assert.deepEqual([done.result!.status, done.result!.charge?.status ?? 'free', world.spends.length, world.searches.length], ['no_search', 'free', 0, 0]);
    assert.equal(store.rounds.get('site:7', 'core-nosearch-001')!.charge, 'free');

    // The administrator keeps the app's own session and never pays credits, even in core mode.
    const login = await fetch(base + '/api/admin/session', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({username: 'admin', password: PASSWORD})});
    assert.equal(login.status, 200);
    const adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    world.reset(); world.searches = [];
    const adminBoot = await bootstrap(base, adminCookie);
    assert.equal(adminBoot.access, 'core'); assert.equal(adminBoot.admin, true); assert.equal(adminBoot.site.identity, null);
    const free = await send(base, body('core-admin-00001', '找动漫 Frieren 的资源'), adminCookie);
    assert.deepEqual([free.status, free.result!.charge], [200, {status: 'free', price: 0, balance: null}]);
    assert.equal(world.spends.length, 0); assert.equal(world.tickets, 0); assert.equal(world.searches.length, free.result!.attempted.length);
    assert.equal(store.rounds.get('admin', 'core-admin-00001')!.charge, 'free');

    // A charge that was booked but never completed is neither charged again nor re-run.
    const claimed = store.rounds.begin('site:7', 'crash-0001', 'fp', 5, 1);
    assert.deepEqual([claimed.action, claimed.action === 'charge' ? [claimed.price, claimed.retry, claimed.dedupe.length <= 80 && claimed.dedupe.startsWith('rsr:')] : null], ['charge', [5, false, true]]);
    store.rounds.setCharge('site:7', 'crash-0001', 'charged', 90); store.rounds.interrupt('site:7', 'crash-0001');
    assert.throws(() => store.rounds.begin('site:7', 'crash-0001', 'fp', 5, 1), (e: unknown) => e instanceof AppError && e.code === 'round_interrupted');

    // Restart: the stored key and the closed charge survive; the completed paid round is never run or charged again.
    await stop();
    ({store, base, stop} = await boot(dir, caps));
    world.reset(); world.searches = [];
    const after = await send(base, body('core-paid-00001', '找动漫 Frieren 的资源'), `aiya_session=${TOKEN}`);
    assert.deepEqual([after.status, after.error, world.spends.length, world.searches.length], [409, 'round_already_completed', 0, 0]);
    assert.equal(store.rounds.get('site:7', 'core-unknown-0001')!.charge, 'charged');
  } finally {await stop(); await removeReports(reports); await rm(dir, {recursive: true, force: true});}
});

test('without the deployment switch the association stays hidden and a stored core row closes like admin', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rsa-site-')), reports = await reportSnapshot();
  let {store, base, stop} = await boot(dir, capsOff);
  try {
    const view = store.view();
    assert.deepEqual(view.capabilities, {siteIntegration: false});
    assert.equal('siteServiceKey' in view.secrets, false, 'the service key leaves the admin view while the switch is off');
    assert.throws(() => store.save({expectedVersion: view.version, settings: {...view.settings, access: 'core'}, secrets: {}}), (e: unknown) => e instanceof AppError && e.code === 'site_integration_disabled');
  } finally {await stop();}
  // A deployment that enabled core, then dropped the switch: the row stays readable, the app closes instead of serving free.
  ({store, base, stop} = await boot(dir, caps));
  try {
    store.save({expectedVersion: store.view().version, settings: {...store.view().settings, access: 'core', site: {serviceUrl: 'https://wp.example.test', loginUrl: 'https://www.example.test/', pricePerRound: 5}}, secrets: {siteServiceKey: {value: KEY, clear: false}}});
    assert.equal(store.snapshot().access, 'core');
  } finally {await stop();}
  ({store, base, stop} = await boot(dir, capsOff));
  try {
    world.reset();
    assert.equal(store.snapshot().access, 'admin'); assert.equal(store.snapshot().site, null);
    const boot1 = await bootstrap(base, `aiya_session=${TOKEN}`);
    assert.deepEqual([boot1.access, 'site' in boot1], ['admin', false]);
    assert.equal((await send(base, body('closed-round-0001', '找动漫 Frieren 的资源'), `aiya_session=${TOKEN}`)).error, 'admin_only');
    assert.equal(world.siteCalls.length, 0);
    assert.equal(store.view().settings.access, 'core', 'the stored choice is kept for when the switch returns');
    // The switch off means the whole main site disappears: the check route is gone too.
    const login = await fetch(base + '/api/admin/session', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({username: 'admin', password: PASSWORD})});
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!, csrf = (await login.json() as {csrfToken: string}).csrfToken;
    const post = (path: string) => fetch(base + path, {method: 'POST', headers: {cookie, 'x-csrf-token': csrf, 'content-type': 'application/json'}, body: '{}'});
    assert.equal((await post('/api/admin/settings/site-check')).status, 404, 'the site-check route does not exist while hidden');
  } finally {await stop(); await removeReports(reports); await rm(dir, {recursive: true, force: true});}
});

test('the ledger keeps a booked round closed when the price later drops to zero, and boot sweeps old reports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rsa-ledger-')), reports = await reportSnapshot();
  // A report dated beyond the retention window exists before boot; createRuntime sweeps it best-effort.
  await writeFile(new URL('2020-01-01T00-00-00-000Z-round-old.json', runsDir), '{}\n');
  const {store, stop} = await boot(dir, capsOff);
  try {
    const ledger = store.rounds, fingerprint = 'fp-1';
    const booked = '22222222-2222-4222-8222-222222222222';
    assert.equal(ledger.begin('site:7', booked, fingerprint, 3, 1).action, 'charge');
    ledger.setCharge('site:7', booked, 'charged', 97);
    ledger.finish('site:7', booked, 'completed', {traceId: null, sources: [], used: {}});
    assert.throws(() => ledger.begin('site:7', booked, fingerprint, 0, 2), (e: unknown) => e instanceof AppError && e.code === 'round_already_completed', 'price 0 does not reopen a round that already booked');
    const refused = '33333333-3333-4333-8333-333333333333';
    ledger.begin('site:7', refused, fingerprint, 3, 1);
    ledger.setCharge('site:7', refused, 'refused');
    ledger.interrupt('site:7', refused);
    assert.deepEqual(ledger.begin('site:7', refused, fingerprint, 0, 2), {action: 'free'}, 'a refused round may rerun free after the price drops');
  } finally {await stop(); await rm(new URL('2020-01-01T00-00-00-000Z-round-old.json', runsDir), {force: true}).catch(() => {}); await removeReports(reports); await rm(dir, {recursive: true, force: true});}
  assert.equal((await readdir(runsDir)).includes('2020-01-01T00-00-00-000Z-round-old.json'), false, 'the out-of-window report was swept at boot');
});

test('R3-G: model check answers per configuration, and the app writes and owns the searxng settings.yml', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rsa-g-')), reports = await reportSnapshot();
  const yml = join(dir, 'searxng', 'settings.yml');
  process.env.SEARXNG_CONFIG_FILE = yml;
  const {store, base, stop} = await boot(dir, caps);
  try {
    const login = await fetch(base + '/api/admin/session', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({username: 'admin', password: PASSWORD})});
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!, csrf = (await login.json() as {csrfToken: string}).csrfToken;
    const post = async (path: string) => (await fetch(base + path, {method: 'POST', headers: {cookie, 'x-csrf-token': csrf, 'content-type': 'application/json'}, body: '{}'})).json() as Promise<any>;
    const get = async (path: string) => (await fetch(base + path, {headers: {cookie}})).json() as Promise<any>;
    const put = async (path: string, value: unknown) => (await fetch(base + path, {method: 'PUT', headers: {cookie, 'x-csrf-token': csrf, 'content-type': 'application/json'}, body: JSON.stringify(value)})).json() as Promise<any>;
    // Without a model configuration the check reports exactly that.
    assert.deepEqual(await post('/api/admin/settings/model-check'), {ok: false, code: 'model_not_configured'});
    const view = await get('/api/admin/settings');
    await put('/api/admin/settings', {expectedVersion: view.version, settings: {...view.settings, model}, secrets: {modelKey: {value: 'FAKE-test-key', clear: false}}});
    const check = await post('/api/admin/settings/model-check');
    assert.equal(check.ok, true, 'the minimal chat call succeeds against the configured endpoint');
    assert.equal(check.model, 'fixture-returned');
    // The app owns settings.yml: status reports drift, write produces a deployable file, second write keeps the secret.
    const recipeVersion = store.sources.bundle.version;
    assert.deepEqual(await get('/api/admin/searxng-config'), {available: true, fileExists: false, matches: false, recipeVersion});
    const written = await post('/api/admin/searxng-config');
    assert.deepEqual(written, {available: true, fileExists: true, matches: true, recipeVersion});
    const first = await readFile(yml, 'utf8');
    assert.ok(first.includes('# BEGIN RESOURCE-SEARCH-AGENT ENGINES') && !first.includes('REPLACE_WITH_RANDOM_SECRET') && first.includes('secret_key'), 'a full deployable file with a real secret');
    const second = await post('/api/admin/searxng-config');
    assert.deepEqual(second, {available: true, fileExists: true, matches: true, recipeVersion});
    assert.equal(await readFile(yml, 'utf8'), first, 'an unchanged bundle rewrites byte-identically (secret preserved)');
  } finally {delete process.env.SEARXNG_CONFIG_FILE; await stop(); await removeReports(reports); await rm(dir, {recursive: true, force: true});}
});
