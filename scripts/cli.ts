import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { doctor, modelConfig, searchConfig } from '../src/config.ts';
import { Budget } from '../src/budget.ts';
import { ModelClient, extractIntent, probeTools, IntentFailure, PROMPT_VERSION } from '../src/model.ts';
import { SearxngClient } from '../src/searxng.ts';
import { HttpFailure } from '../src/http.ts';
import { readData, semanticDifferences, OFFLINE_COVERAGE, DEFERRED } from '../src/evaluation.ts';
const root = fileURLToPath(new URL('../', import.meta.url));
const cancel = new AbortController();
process.once('SIGINT', () => cancel.abort());
function safeFailure(e: unknown) {
  if (e instanceof HttpFailure) return { kind: 'http', status: e.status, diagnostic: e.diagnostic, retryAfter: e.retryAfter }; // only bounded allow-listed diagnostics
  if (e instanceof IntentFailure) return { kind: 'intent_rejected', transportOk: e.transportOk };
  if (cancel.signal.aborted) return {kind: 'cancelled'};
  if (e instanceof Error && ['TimeoutError', 'AbortError'].includes(e.name)) return {kind: 'timeout_or_abort'};
  return {kind: 'request_or_validation_failed'};
}
async function save(kind: string, report: Record<string, unknown>) {
  const dir = new URL('../eval/runs/', import.meta.url);
  await mkdir(dir, { recursive: true });
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}-${randomUUID()}.json`;
  await writeFile(new URL(name, dir), JSON.stringify({ recordedAt: new Date().toISOString(), ...report }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ report: `eval/runs/${name}`, ...report }, null, 2));
}
function suite() {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'tests/*.test.ts'], {cwd: root, encoding: 'utf8'});
  if (r.error || r.status !== 0) { process.stdout.write(r.stdout ?? ''); process.stderr.write(r.stderr ?? ''); throw new Error('offline boundary tests failed'); }
  const metric = (name: string) => Number(r.stdout.match(new RegExp(`^# ${name} (\\d+)$`, 'm'))?.[1] ?? 0);
  const counts = { tests: metric('tests'), pass: metric('pass'), fail: metric('fail'), skipped: metric('skipped'), cancelled: metric('cancelled') };
  if (!counts.tests || counts.pass !== counts.tests || counts.fail || counts.cancelled) throw new Error('incomplete test report');
  return counts;
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'doctor') {
    const report = doctor(); console.log(JSON.stringify(report, null, 2));
    if (!report.model.ready || !report.search.ready) process.exitCode = 2;
    return;
  }
  if (command === 'offline') {
    if (args.length) throw new Error('offline accepts no arguments');
    await save('offline', { kind: 'offline_boundary', ...suite(), coverage: OFFLINE_COVERAGE, deferred: DEFERRED, acceptance: '28 descriptive scenarios remain not_run; component checks do not equal end-to-end acceptance', liveCalls: 0, compilerTypecheck: 'see_npm_run_check' });
    return;
  }
  if (['model', 'tools', 'evaluate-model'].includes(command)) {
    let config;
    try { config = modelConfig(); } catch (e) { console.error((e as Error).message); process.exitCode = 2; return; }
    if (command === 'tools') {
      if (args.length) throw new Error('tools accepts no arguments');
      const client = new ModelClient(config), budget = new Budget({model: 2}, cancel.signal);
      let result: Record<string, unknown> = {functionCallOk: null, roundtripOk: null}, failure: unknown = null;
      try { result = await probeTools(client, budget); }
      catch (e) { failure = safeFailure(e); }
      finally { budget.close(); }
      await save('tools', {kind: 'live_tool_roundtrip', provider: config.provider, model: config.model, reasoningEffort: config.reasoningEffort ?? 'provider_default', ...result, failure, calls: client.calls, used: budget.used});
      if (!result.functionCallOk || !result.roundtripOk || failure) process.exitCode = 1;
      return;
    }
    const data = await readData('eval/model-cases.json');
    const sources = await readData('eval/fixtures/sources.json');
    const siteIds = sources.map((s: any) => s.id);
    if (command === 'model') {
      if (args.length) throw new Error('model accepts no arguments');
      const client = new ModelClient(config), budget = new Budget({}, cancel.signal);
      let transportOk = false, structureOk = false, semanticOk = false, toolCallOk: boolean | null = null, toolRoundtripOk: boolean | null = null, failure: unknown = null;
      try {
        const result = await extractIntent(client, data.cases[0].messages, budget, siteIds);
        transportOk = true; structureOk = true;
        semanticOk = semanticDifferences(result.intent, data.cases[0].expected).length === 0;
        const tools = await probeTools(client, budget); toolCallOk = tools.functionCallOk; toolRoundtripOk = tools.roundtripOk;
      } catch (e) { transportOk ||= client.calls.some(c => c.transportOk) || (e instanceof IntentFailure && e.transportOk); failure = safeFailure(e); }
      finally { budget.close(); }
      await save('model', { kind: 'live_model_capability', datasetVersion: data.version, provider: config.provider, model: config.model, jsonMode: config.jsonMode, reasoningEffort: config.reasoningEffort ?? 'provider_default', promptVersion: PROMPT_VERSION, transportOk, structureOk, semanticOk, toolCallOk, toolRoundtripOk, failure, calls: client.calls, used: budget.used });
      if (!(structureOk && semanticOk && toolCallOk && toolRoundtripOk)) process.exitCode = 1;
      return;
    }
    // Deliberately one case by default: running the full set consumes real free quota.
    if (args.length > 1) throw new Error('evaluate-model accepts one case ID or --all');
    const selected = !args.length ? data.cases.slice(0, 1) : args[0] === '--all' ? data.cases : data.cases.filter((c: any) => c.id === args[0]);
    if (!selected.length) throw new Error('unknown model case ID');
    type Row = {id: string; transportOk: boolean; structureOk: boolean; semanticOk: boolean; differences?: string[]; repaired?: unknown; intent?: unknown; failure?: unknown};
    const results: (Row & {calls: ModelClient['calls']; used: Budget['used']})[] = [];
    for (const c of selected) {
      if (cancel.signal.aborted) break;
      const client = new ModelClient(config), budget = new Budget({model: 2}, cancel.signal);
      let row: Row = {id: c.id, transportOk: false, structureOk: false, semanticOk: false};
      try {
        const output = await extractIntent(client, c.messages, budget, siteIds, true);
        const differences = semanticDifferences(output.intent, c.expected);
        row = {...row, transportOk: true, structureOk: true, semanticOk: !differences.length, differences, repaired: output.repaired, intent: output.intent};
      } catch (e) { row = {...row, transportOk: client.calls.some(c => c.transportOk) || (e instanceof IntentFailure && e.transportOk), failure: safeFailure(e)}; }
      finally { budget.close(); }
      results.push({...row, calls: client.calls, used: budget.used});
      console.log(`${c.id}: structure=${row.structureOk}, semantic=${row.semanticOk}`);
      // Stop after transport failure (including throttling). No channel or paid fallback.
      if (!row.transportOk || client.calls.some(call => call.httpStatus !== null && call.httpStatus >= 400)) break;
    }
    await save('model-eval', { kind: 'live_model_gold', datasetVersion: data.version, provider: config.provider, model: config.model, promptVersion: PROMPT_VERSION, jsonMode: config.jsonMode, reasoningEffort: config.reasoningEffort ?? 'provider_default', requested: selected.length, completed: results.length, semanticPass: results.filter(r => r.semanticOk).length, totalGoldCases: data.cases.length, results });
    if (results.length !== selected.length || results.some(r => !r.semanticOk)) process.exitCode = 1;
    return;
  }
  if (command === 'search') {
    if (args.length !== 1) throw new Error('usage: npm run probe:search -- "search phrase"');
    let config;
    try { config = searchConfig(); } catch (e) { console.error((e as Error).message); process.exitCode = 2; return; }
    const budget = new Budget({}, cancel.signal), client = new SearxngClient(config);
    try { await client.discover(budget); const result = await client.search(args[0], budget); await save('search', { kind: 'live_search_observation', query: args[0], ...result, used: budget.used, verifiedIdentity: false, commentsRead: false }); if (result.status === 'unavailable' || result.status === 'partial') process.exitCode = 1; }
    catch (e) { await save('search', { kind: 'live_search_observation', failure: safeFailure(e), used: budget.used }); process.exitCode = 1; }
    finally { budget.close(); }
    return;
  }
  console.log('Commands: doctor | offline | model | tools | evaluate-model [M01|--all] | search "query"');
  if (command) process.exitCode = 2;
}
await main().catch(e => { console.error(JSON.stringify(safeFailure(e))); process.exitCode = 1; });
