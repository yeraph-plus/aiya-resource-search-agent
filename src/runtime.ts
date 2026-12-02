import { readFile, mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Budget } from './budget.ts';
import { modelConfig, searchConfig } from './config.ts';
import { ModelClient, extractIntent, PROMPT_VERSION } from './model.ts';
import type { Message } from './contracts.ts';
import { SearxngClient } from './searxng.ts';
import { NeuronsAllowance, qwen27UpperBound } from './allowance.ts';
import { readLocalUsage } from './usage-ledger.ts';
import { reviewCandidates } from './review.ts';
import { validateRatings, sourceQuality, RANKING_VERSION } from './ranking.ts';
import { runAgent, validPublicLink, SourceGate } from './agent.ts';
import type { AgentRequest, EventSink, PilotSource } from './agent.ts';
import type { ModelConfig } from './config.ts';
import type { RatingBook } from './ranking.ts';
import { loadBundle } from './recipes.ts';
import type { Bundle } from './recipes.ts';
import { AppError } from './settings.ts';
import type { Access } from './settings.ts';
import type { SiteConfig } from './site.ts';
import type { SourceStore, Instance } from './source-store.ts';
import { CursorCodec } from './cursor.ts';
import { runRound } from './rounds.ts';
import type { ChargeOutcome, RoundRequest } from './rounds.ts';

export type SearchBackendConfig = { base: URL; engines: string[]; language: string; timeoutMs?: number; token?: string };
export type Snapshot = { model: ModelConfig | null; search: SearchBackendConfig | null; modelTimeoutMs: number; sitesPerRound?: number; access?: Access; site?: SiteConfig | null };
export type RuntimeOptions = { snapshot?: () => Snapshot; fetcher?: typeof fetch; sources?: SourceStore | null; cursorSecret?: Buffer | string };
export type ProbeResult = {sourceId: string; engine: string; query: string; status: 'verified' | 'failed'; reason: string | null; observedCount: number; rejected: number; engineFailures: number; results: {title: string; url: string}[]; instanceVersion: string | null};
const INSTANCE_TTL_MS = 10 * 60 * 1000;
// Metadata reports are operational logs, not an archive; the usage ledger only ever reads the current day, so anything
// older than this window is swept (startup and once per day) instead of growing without bound.
const REPORT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
// Without an explicit secret (tests, CLI) cursors are signed with a process-wide random key.
const PROCESS_SECRET = randomBytes(32);

export async function createRuntime(options: RuntimeOptions = {}) {
  const fetcher = options.fetcher ?? fetch, sources = options.sources ?? null;
  const cursors = new CursorCodec(options.cursorSecret ?? PROCESS_SECRET);
  const bundle: Bundle = sources?.bundle ?? await loadBundle();
  // Without a store (CLI probes, offline scripts) configuration still comes from this project's environment and seed files.
  const envSnapshot: Snapshot | null = options.snapshot ? null : (() => {
    const search=searchConfig();
    let model: ModelConfig | null=null;
    try {model=modelConfig();} catch { /* Keyword search does not need model credentials. */ }
    return {model,search:{base:search.base,engines:[],language:search.language,timeoutMs:6000},modelTimeoutMs:45000,sitesPerRound:3};
  })();
  const registry=sources?null:JSON.parse(await readFile(new URL('../sources/registry.json',import.meta.url),'utf8'));
  const seedRatings=sources?null:validateRatings(JSON.parse(await readFile(new URL('../sources/ratings.json',import.meta.url),'utf8')),new Set<string>(registry!.sources.map((s: PilotSource)=>s.id)));
  const current = (): Snapshot => options.snapshot ? options.snapshot() : envSnapshot!;
  // Metadata reports: APP_REPORTS_DIR relocates them (containers point this into the data volume;
  // a non-root process cannot write next to the source tree).
  const dir=(process.env.APP_REPORTS_DIR?pathToFileURL(resolve(process.env.APP_REPORTS_DIR)+'/'):new URL('../eval/runs/',import.meta.url)) as URL;await mkdir(dir,{recursive:true});
  // Report filenames start with the ISO recording day; sweep best-effort and never fail a request over cleanup.
  async function sweepReports() {
    let names: string[]=[];
    try {names=await readdir(dir);} catch {return;}
    const cutoff=Date.now()-REPORT_RETENTION_MS;
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const day=Date.parse(name.slice(0,10));
      if (Number.isFinite(day)&&day<cutoff) await rm(new URL(name,dir),{force:true}).catch(()=>{});
    }
  }
  await sweepReports();
  // Registration seen by this process. The store's last recorded instance is the fallback before the first discovery.
  let live: {registered: Set<string>; version: string | null; forUrl: string; at: number} | null=null;
  const instance = (): Instance | null => live ? {registered: [...live.registered], version: live.version, checkedAt: live.at, url: live.forUrl} : sources?.instance() ?? null;
  async function ensureInstance(budget: Budget) {
    const search=current().search;
    if (!search) return null;
    if (live && live.forUrl===search.base.href && Date.now()-live.at<INSTANCE_TTL_MS) return live;
    const backend=new SearxngClient({...search,engines:[]},fetcher);
    await backend.discover(budget);
    live={registered: backend.registered!,version: backend.version,forUrl: search.base.href,at: Date.now()};
    sources?.recordInstance(instance()!);
    return live;
  }
  const currentSources = (): PilotSource[] => sources ? sources.effectiveSources(instance()) : registry.sources as PilotSource[];
  const currentRatings = (): RatingBook => sources ? sources.ratingBook() : seedRatings!;

  let allowanceDay='', allowance: NeuronsAllowance | null=null, unbounded=0, groqCalls=0;
  async function refreshAllowance(model: ModelConfig | null) {
    const today=new Date().toISOString().slice(0,10);
    if (today!==allowanceDay) {
      allowanceDay=today;groqCalls=0;
      await sweepReports();
      if (model?.provider==='cloudflare') {
        const prior=await readLocalUsage(dir,today,model.model);unbounded=prior.unboundedCalls;allowance=new NeuronsAllowance(8000,prior.used);
      }
    }
    return {allowance,unbounded,groqCalls};
  }
  class GuardedModel extends ModelClient {
    async chat(messages: Message[], budget: Budget, extra: Record<string,unknown> = {}) {
      const now=current().model;
      const state=await refreshAllowance(now);
      const measured=this.config.provider==='cloudflare';
      if (measured) {
        if (this.config.model!=='@cf/qwen/qwen3.8-27b' || state.unbounded || !state.allowance) throw new Error('local model allowance unavailable');
        state.allowance.reserve(qwen27UpperBound(messages,extra));
      } else {if(state.groqCalls>=40) throw new Error('local call cap reached');state.groqCalls++;}
      const before=this.calls.length;
      try {return await super.chat(messages,budget,extra);}
      finally {if (measured) {const call=this.calls[before];state.allowance!.settle(call?call.usage?.neurons??null:0);}}
    }
  }
  function readiness() {const s=current();return {model:Boolean(s.model),search:Boolean(s.search),modelTemporarilyStopped:Boolean(unbounded||allowance?.uncertain)};}
  function status() {
    const ratings=currentRatings();
    return {localOnly:true,modelConfigured:readiness().model,modelTemporarilyStopped:readiness().modelTemporarilyStopped,sources:currentSources().filter(s=>s.enabled).map(({id,name,mediaTypes,tasks}) => ({id,name,mediaTypes,tasks,quality:sourceQuality(id,ratings)})),rankingPolicy:RANKING_VERSION,detailFetching:false};
  }
  async function searchFor(search: SearchBackendConfig | null) {
    // Every source request passes the gate again: a source closed a moment ago must not be queried, and an engine the
    // instance never registered is a configuration problem, never a normal empty result.
    return async (source: PilotSource, query: string, b: Budget) => {
      if (!search) throw new Error('search_not_configured');
      const gate=sources?sources.gate(source.id,instance()):{allowed:true,reason:null};
      if (!gate.allowed) {sources?.noteOutcome(source.id,source.engine,null,'gate_'+gate.reason);throw new SourceGate(gate.reason!);}
      const backend=new SearxngClient({...search,engines:[source.engine]},fetcher);
      const reg=await ensureInstance(b);
      if (reg) {backend.registered=reg.registered;backend.version=reg.version;}
      if (!backend.registered?.has(source.engine)) {sources?.noteOutcome(source.id,source.engine,null,'engine_missing');throw new SourceGate('engine_missing');}
      try {
        const reply=await backend.search(query,b);
        sources?.noteOutcome(source.id,source.engine,null,['observed','empty'].includes(reply.status)?reply.status:'failed');
        return reply;
      } catch (e) {if (b.signal.aborted) throw b.signal.reason;sources?.noteOutcome(source.id,source.engine,null,'failed');throw e;}
    };
  }
  async function run(request: AgentRequest, budget: Budget, emit: EventSink) {
    const recordedAt=new Date().toISOString(), snapshot=current();
    const client=snapshot.model?new GuardedModel(snapshot.model,fetcher,snapshot.modelTimeoutMs):null;
    const search=snapshot.search;
    if (sources && search) {try {await ensureInstance(budget);} catch { /* Unreachable: recorded registration is used and each request then fails explicitly. */ }}
    const sourcesNow=currentSources(), ratings=currentRatings();
    const result=await runAgent(request,{
      sources:sourcesNow,ratings,rankingDay:recordedAt.slice(0,10),search:await searchFor(search),
      ...(client?{
        extract:async (messages,b) => (await extractIntent(client,messages,b,sourcesNow.map(s => ({id:s.id,name:s.name})),true)).intent,
        review:(intent,observations,b) => reviewCandidates(client,intent,observations,b)
      }:{}),
    },budget,emit);
    await writeFile(new URL(`${recordedAt.replace(/[:.]/g,'-')}-agent-${result.traceId}.json`,dir),JSON.stringify({recordedAt,kind:'live_local_agent',intentPromptVersion:PROMPT_VERSION,provider:snapshot.model?.provider??null,model:snapshot.model?.model??null,calls:client?.calls??[],result},null,2)+'\n');
    return result;
  }
  // R3-C round path used by the chat page. The report keeps metadata only: no query text, intent or result body.
  // hooks.beforeSearch is the billing point supplied by the HTTP layer (core mode); the runtime itself never charges.
  async function round(request: RoundRequest, budget: Budget, emit: EventSink, hooks: {beforeSearch?: (plan: {traceId: string; sources: PilotSource[]}) => Promise<ChargeOutcome>} = {}) {
    const recordedAt=new Date().toISOString(), snapshot=current();
    const client=snapshot.model?new GuardedModel(snapshot.model,fetcher,snapshot.modelTimeoutMs):null;
    const search=snapshot.search;
    if (sources && search) {try {await ensureInstance(budget);} catch { /* Unreachable: recorded registration is used and each request then fails explicitly. */ }}
    const sourcesNow=currentSources(), ratings=currentRatings();
    const result=await runRound(request,{
      sources:sourcesNow,ratings,rankingDay:recordedAt.slice(0,10),sitesPerRound:snapshot.sitesPerRound,search:await searchFor(search),cursors,
      ...(hooks.beforeSearch?{billing:{beforeSearch:hooks.beforeSearch}}:{}),
      ...(client?{
        extract:async (messages,b) => (await extractIntent(client,messages,b,sourcesNow.map(s => ({id:s.id,name:s.name})),true)).intent,
        review:(intent,observations,b) => reviewCandidates(client,intent,observations,b)
      }:{}),
    },budget,emit);
    const modelCalls=client?.calls??[];
    await writeFile(new URL(`${recordedAt.replace(/[:.]/g,'-')}-round-${result.roundId}.json`,dir),JSON.stringify({recordedAt,kind:'live_local_round',privacy:'metadata_only',roundId:result.roundId,traceId:result.traceId,provider:snapshot.model?.provider??null,model:snapshot.model?.model??null,
      status:result.status,reason:result.reason??null,execution:result.execution??null,reviewStatus:result.reviewStatus,progress:{state:result.progress.state,total:result.progress.total,remaining:result.progress.remaining},
      charge:result.charge?{status:result.charge.status,price:result.charge.price}:null,
      sources:result.attempted.map(a=>({sourceId:a.sourceId,status:a.status})),progressQueried:result.progress.queried.length,failures:result.failures,tasks:result.tasks.map(t=>({sourceId:t.sourceId,status:t.status})),displayed:result.results.length,candidateCounts:result.candidateCounts,
      modelCalls:modelCalls.map(c=>({elapsedMs:c.elapsedMs,transportOk:c.transportOk,httpStatus:c.httpStatus,usage:c.usage})),used:result.used,elapsedMs:result.elapsedMs,sitesPerRound:result.sitesPerRound},null,2)+'\n');
    return result;
  }
  const verifyCursor=(token: string) => {const d=cursors.decode(token);return d.ok||d.reason!=='bad_signature';};
  // Bounded single-source test for administrators: one real request, no model call, no inference about download validity.
  async function probe(sourceId: string, rawQuery: unknown): Promise<ProbeResult> {
    const search=current().search;
    if (!search) throw new AppError(503,'search_not_configured');
    const query=typeof rawQuery==='string'?rawQuery.trim():'';
    if (!query||query.length>120||/[\r\n]/.test(query)) throw new AppError(400,'invalid_probe_query');
    const view=sources?.get(sourceId,instance()), engine=view?.engine??null, recipe=engine?bundle.byName.get(engine):null;
    if (!view||!engine||!recipe) throw new AppError(400,'recipe_not_in_pack');
    const out: ProbeResult={sourceId,engine,query,status:'failed',reason:null,observedCount:0,rejected:0,engineFailures:0,results:[],instanceVersion:null};
    const budget=new Budget({totalMs:20000,search:2});
    try {
      const backend=new SearxngClient({...search,engines:[engine]},fetcher);
      let reg: {registered: Set<string>; version: string | null} | null=null;
      try {reg=await ensureInstance(budget);} catch {out.reason='instance_unreachable';sources?.noteOutcome(sourceId,engine,null,'failed');return out;}
      if (reg) {backend.registered=reg.registered;backend.version=reg.version;}
      out.instanceVersion=backend.version;
      if (!backend.registered?.has(engine)) {out.reason='engine_missing';sources?.noteOutcome(sourceId,engine,null,'engine_missing');return out;}
      let reply: Awaited<ReturnType<SearxngClient['search']>>;
      try {reply=await backend.search(query,budget);} catch {if (budget.signal.aborted) throw budget.signal.reason;out.reason='request_failed';sources?.noteOutcome(sourceId,engine,null,'failed');return out;}
      for (const o of reply.results) {
        // The same provenance and host rules as live search: the engine must answer for itself and stay inside the verified hosts.
        if (!o.engines.includes(engine)||o.engines.some(e=>e!==engine)||!validPublicLink(o.url,view.allowedHosts)) {out.rejected++;continue;}
        out.results.push({title:o.title,url:o.url});
      }
      out.observedCount=reply.observedCount;out.engineFailures=reply.failures.length;
      // A normal empty reply proves the link completed but cannot prove result extraction, so it never verifies a recipe.
      if (reply.failures.length) out.reason='engine_reported_failure';
      else if (out.rejected) out.reason='result_scope_rejected';
      else if (reply.status!=='observed') out.reason='empty_or_partial';
      else {out.status='verified';out.reason=null;}
      sources?.noteOutcome(sourceId,engine,null,['observed','empty'].includes(reply.status)?reply.status:'failed');
    } finally {budget.close();}
    return out;
  }
  return {sources:currentSources,status,run,round,verifyCursor,readiness,probe,refreshInstance:async()=>{const budget=new Budget({totalMs:15000});try {await ensureInstance(budget);return instance();}finally {budget.close();}},bundleVersion:bundle.version,recipes:bundle.recipes};
}
