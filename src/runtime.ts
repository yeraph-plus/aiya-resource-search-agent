import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { Budget } from './budget.ts';
import { modelConfig, searchConfig } from './config.ts';
import { ModelClient, extractIntent, PROMPT_VERSION } from './model.ts';
import type { Message } from './contracts.ts';
import { SearxngClient } from './searxng.ts';
import { NeuronsAllowance, qwen27UpperBound } from './allowance.ts';
import { readLocalUsage } from './usage-ledger.ts';
import { reviewCandidates } from './review.ts';
import { validateRatings, sourceQuality, RANKING_VERSION } from './ranking.ts';
import { runAgent } from './agent.ts';
import type { AgentRequest, EventSink, PilotSource } from './agent.ts';
import type { ModelConfig } from './config.ts';

export type SearchBackendConfig = { base: URL; engines: string[]; language: string; timeoutMs?: number; token?: string };
export type Snapshot = { model: ModelConfig | null; search: SearchBackendConfig | null; modelTimeoutMs: number };
export type RuntimeOptions = { snapshot?: () => Snapshot; fetcher?: typeof fetch };

export async function createRuntime(options: RuntimeOptions = {}) {
  const fetcher = options.fetcher ?? fetch;
  const registry=JSON.parse(await readFile(new URL('../sources/registry.json',import.meta.url),'utf8'));
  const sources=registry.sources as PilotSource[];
  if (!Array.isArray(sources) || new Set(sources.map(s => s.id)).size!==sources.length || sources.some(s => !/^[a-z][a-z0-9-]{0,40}$/.test(s.id) || !s.name || !s.engine || !Array.isArray(s.allowedHosts))) throw new Error('invalid source registry');
  const catalog=JSON.parse(await readFile(new URL('../sources/catalog.json',import.meta.url),'utf8'));
  const ratings=validateRatings(JSON.parse(await readFile(new URL('../sources/ratings.json',import.meta.url),'utf8')),new Set<string>(catalog.entries.filter((e:any)=>e.kind==='site').map((e:any)=>e.id)));
  // Without a store (CLI probes, offline scripts) configuration still comes from this project's environment.
  const envSnapshot: Snapshot | null = options.snapshot ? null : (() => {
    const search=searchConfig();
    let model: ModelConfig | null=null;
    try {model=modelConfig();} catch { /* Keyword search does not need model credentials. */ }
    return {model,search:{base:search.base,engines:[],language:search.language,timeoutMs:6000},modelTimeoutMs:45000};
  })();
  const current = (): Snapshot => options.snapshot ? options.snapshot() : envSnapshot!;
  const dir=new URL('../eval/runs/',import.meta.url);await mkdir(dir,{recursive:true});
  let allowanceDay='', allowance: NeuronsAllowance | null=null, unbounded=0, groqCalls=0;
  async function refreshAllowance(model: ModelConfig | null) {
    const today=new Date().toISOString().slice(0,10);
    if (today!==allowanceDay) {
      allowanceDay=today;groqCalls=0;
      if (model?.provider==='cloudflare') {
        const prior=await readLocalUsage(dir,today,model.model);unbounded=prior.unboundedCalls;allowance=new NeuronsAllowance(8000,prior.used);
      }
    }
    return {allowance,unbounded,groqCalls};
  }
  let discovered: {registered: Set<string>; version: string | null; forUrl: string} | null=null;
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
    return {localOnly:true,modelConfigured:readiness().model,modelTemporarilyStopped:readiness().modelTemporarilyStopped,sources:sources.filter(s => s.enabled).map(({id,name,mediaTypes,tasks}) => ({id,name,mediaTypes,tasks,quality:sourceQuality(id,ratings)})),rankingPolicy:RANKING_VERSION,detailFetching:false};
  }
  async function run(request: AgentRequest, budget: Budget, emit: EventSink) {
    const recordedAt=new Date().toISOString(), snapshot=current();
    const client=snapshot.model?new GuardedModel(snapshot.model,fetcher,snapshot.modelTimeoutMs):null;
    const search=snapshot.search;
    const result=await runAgent(request,{
      sources,ratings,rankingDay:recordedAt.slice(0,10),
      search: search ? async (source,query,b) => {
        const backend=new SearxngClient({...search,engines:[source.engine]},fetcher);
        if (discovered && discovered.forUrl===search.base.href) {backend.registered=discovered.registered;backend.version=discovered.version;}
        else {await backend.discover(b);discovered={registered:backend.registered!,version:backend.version,forUrl:search.base.href};}
        return backend.search(query,b);
      } : async () => {throw new Error('search_not_configured');},
      ...(client?{
        extract:async (messages,b) => (await extractIntent(client,messages,b,sources.map(s => ({id:s.id,name:s.name})),true)).intent,
        review:(intent,observations,b) => reviewCandidates(client,intent,observations,b)
      }:{}),
    },budget,emit);
    await writeFile(new URL(`${recordedAt.replace(/[:.]/g,'-')}-agent-${result.traceId}.json`,dir),JSON.stringify({recordedAt,kind:'live_local_agent',intentPromptVersion:PROMPT_VERSION,provider:snapshot.model?.provider??null,model:snapshot.model?.model??null,calls:client?.calls??[],result},null,2)+'\n');
    return result;
  }
  return {sources,status,run,readiness};
}
