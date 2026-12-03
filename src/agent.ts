import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import { Budget } from './budget.ts';
import { assessHit, canonicalUrl, conclude, deduplicate, selectSources } from './core.ts';
import { FORMS, MEDIA, validateIntent } from './contracts.ts';
import type { Intent, Message, Source } from './contracts.ts';
import { safeQuery } from './searxng.ts';
import { rankCandidates, sourceQuality, RANKING_VERSION } from './ranking.ts';
import type { RatingBook } from './ranking.ts';
export type PilotSource = Source & {name: string; engine: string; allowedHosts: string[]; note?: string};
export type AgentRequest = {mode: 'model' | 'keyword'; messages: Message[]; mediaTypes?: string[]; forms?: string[]; sourceId?: string};
export type Observation = {id: string; title: string; url: string; snippet: string; engines: string[]; level: string; match: string; taskIndex?: number; sourcePosition?: number};
export type SearchReply = {status: string; results: Observation[]; failures: {engine: string; reason: string}[]; observedCount: number; cropped: boolean};
export type Review = {relevantIds: string[]; expansion: {query: string; observationId: string; quote: string} | null};
export type Dependencies = {sources: PilotSource[]; ratings?: RatingBook; rankingDay?: string; search: (source: PilotSource, query: string, budget: Budget) => Promise<SearchReply>; extract?: (messages: Message[], budget: Budget) => Promise<Intent>; review?: (intent: Intent, observations: Observation[], budget: Budget) => Promise<Review>};
export type EventSink = (event: {stage: string; message: string; sourceId?: string}) => void;
// Thrown when a source must not be queried at scheduling time (closed, cooling, engine missing). It is a failure kind, never an empty result.
export class SourceGate extends Error {kind: string; constructor(kind: string) {super(kind);this.kind=kind;}}
export function validateRequest(raw: any, sources: PilotSource[]): AgentRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !['mode','messages','mediaTypes','forms','sourceId'].includes(k))) throw new Error('invalid request');
  if (!['model','keyword'].includes(raw.mode) || !Array.isArray(raw.messages) || !raw.messages.length || raw.messages.length > 20 || raw.messages.at(-1)?.role !== 'user') throw new Error('invalid conversation');
  if (raw.messages.some((m: any) => !m || Object.keys(m).some(k => !['role','content'].includes(k)) || !['user','assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim()) || raw.messages.reduce((n: number,m: Message) => n+m.content.length,0)>12000) throw new Error('invalid conversation');
  if (raw.mediaTypes !== undefined && (!Array.isArray(raw.mediaTypes) || raw.mediaTypes.length > MEDIA.length || new Set(raw.mediaTypes).size !== raw.mediaTypes.length || raw.mediaTypes.some((t: unknown) => typeof t !== 'string' || !MEDIA.includes(t)))) throw new Error('invalid media types');
  if (raw.forms !== undefined && (!Array.isArray(raw.forms) || raw.forms.length > 4 || new Set(raw.forms).size !== raw.forms.length || raw.forms.some((f: unknown) => typeof f !== 'string' || !FORMS.includes(f)))) throw new Error('invalid forms');
  if (raw.sourceId !== undefined && raw.sourceId !== '' && !sources.some(s => s.enabled && s.id===raw.sourceId)) throw new Error('unknown source');
  if (raw.mode==='keyword') safeQuery(raw.messages.at(-1).content);
  return raw;
}
export function validPublicLink(raw: string, allowedHosts: string[] = []) {
  const u=new URL(canonicalUrl(raw)), h=u.hostname.toLowerCase();
  // Links only: no DNS resolution or detail fetch takes place in this prototype.
  if (!h.includes('.') || isIP(h.replace(/^\[|\]$/g,'')) || ['localhost','localhost.localdomain'].includes(h) || /\.(local|localhost|internal|test|invalid)$/.test(h) || (u.port && u.port!==(u.protocol==='https:'?'443':'80'))) return false;
  return !allowedHosts.length || allowedHosts.includes(h);
}
const norm=(s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function validateReview(raw: any, observations: Observation[]): Review {
  if (!raw || typeof raw!=='object' || Array.isArray(raw) || Object.keys(raw).length!==2 || !Object.hasOwn(raw,'relevantIds') || !Object.hasOwn(raw,'expansion') || !Array.isArray(raw.relevantIds) || raw.relevantIds.length>8 || raw.relevantIds.some((id: unknown) => typeof id!=='string') || new Set(raw.relevantIds).size!==raw.relevantIds.length) throw new Error('invalid review');
  const ids=new Set(observations.map(o => o.id));
  if (raw.relevantIds.some((id: string) => !ids.has(id))) throw new Error('unknown citation');
  if (raw.expansion!==null) {
    const e=raw.expansion;
    if (!e || typeof e!=='object' || Object.keys(e).sort().join(',')!=='observationId,query,quote' || typeof e.query!=='string' || typeof e.quote!=='string' || !e.quote || e.quote.length>300) throw new Error('invalid expansion');
    safeQuery(e.query);
    const o=observations.find(o => o.id===e.observationId);
    if (!o || ![o.title,o.snippet].some(text => text.includes(e.quote)) || !e.quote.includes(e.query)) throw new Error('expansion lacks literal source evidence');
  }
  return raw;
}
function keywordIntent(request: AgentRequest): Intent {
  return validateIntent({subject:request.messages.at(-1)!.content.trim(),mediaTypes:request.mediaTypes??[],forms:request.forms??[],constraints:{season:null,year:null,platform:null,language:null,siteScope:request.sourceId?'only':'any',siteIds:request.sourceId?[request.sourceId]:[],excludedSiteIds:[]},needsClarification:false,claims:[]});
}
export async function runAgent(raw: unknown, deps: Dependencies, budget: Budget, emit: EventSink = () => {}) {
  const request=validateRequest(raw,deps.sources), traceId=randomUUID();
  let intent: Intent | null=null, observations: (Observation & {sourceId: string})[]=[], failures: {sourceId: string; kind: string}[]=[], tasks: {sourceId: string; query: string; status: string}[]=[], stopped='', reviewedIds: string[] | null=null;
  let reviewStatus: 'not_run' | 'accepted' | 'fallback' = 'not_run';
  const rankingDay=deps.rankingDay??new Date().toISOString().slice(0,10);
  let sourceOrder: PilotSource[]=[];
  function finish(override?: {status: string; reason: string}) {
    // A search snippet is always a candidate in this pilot. It does not prove a working file or version.
    const hits=intent?deduplicate(observations.map(o => {
      const hit=assessHit(intent!,{id:o.id,title:o.title,url:o.url,sourceId:o.sourceId,level:'search_snippet',fields:{},forms:[]});
      return {...hit,snippet:o.snippet,taskIndex:o.taskIndex,sourcePosition:o.sourcePosition,match:'candidate',missing:[...hit.missing,'detail_not_verified']};
    })):[];
    // Ranking never filters observations; only the existing display limit truncates cards.
    const selected=intent?rankCandidates(hits,intent,deps.sources,reviewedIds??[],deps.ratings,rankingDay):[];
    const result={...conclude({candidates:selected.length,errors:failures.length,completed:!stopped,stopped}),...override};
    return {traceId,mode:request.mode,...result,intent,reviewStatus,results:selected.slice(0,8),failures,tasks,used:{...budget.used},scope:'selected_sources_only',candidatePolicy:'list_variants',rankingPolicy:RANKING_VERSION,sourceOrder:sourceOrder.map(s=>({sourceId:s.id,priority:s.priority,general:s.general,quality:sourceQuality(s.id,deps.ratings,rankingDay)})),candidateCounts:{retainedUnique:selected.length,displayed:Math.min(selected.length,8),omittedByDisplayLimit:Math.max(0,selected.length-8)},detailVerified:false,commentsRead:false,elapsedMs:Date.now()-budget.started};
  }
  try {
    budget.check();
    if (request.mode==='model') {
      emit({stage:'understanding',message:'正在理解目标和明确条件'});
      if (!deps.extract) return finish({status:'unavailable',reason:'model_not_configured'});
      try {intent=validateIntent(await deps.extract(request.messages,budget),request.messages);}
      catch {if (budget.signal.aborted) throw budget.signal.reason;return finish({status:'unavailable',reason:'model_unavailable'});}
      const known=new Set(deps.sources.map(s => s.id));
      if ([...intent.constraints.siteIds,...intent.constraints.excludedSiteIds].some(id => !known.has(id))) return finish({status:'needs_clarification',reason:'unknown_source'});
      // Explicit user labels win over model inference (same rule as rounds.ts).
      if (request.mediaTypes?.length) intent.mediaTypes = [...request.mediaTypes];
      if (request.forms?.length) intent.forms = [...request.forms];
    } else intent=keywordIntent(request);
    if (intent.needsClarification) return finish({status:'needs_clarification',reason:'ambiguous'});
    let eligible=selectSources(intent,deps.sources,6,deps.ratings,rankingDay) as PilotSource[];
    // Unknown media uses general web discovery first, unless the user explicitly selected a site.
    if (!intent.mediaTypes.length && intent.constraints.siteScope==='any') eligible=eligible.filter(s => s.general);
    sourceOrder=eligible;
    if (!eligible.length) return finish({status:'unavailable',reason:'no_eligible_sources'});
    const first=eligible[0];
    async function execute(source: PilotSource, query: string) {
      budget.check();emit({stage:tasks.length?'expanding':'searching',message:`正在查询${source.name}`,sourceId:source.id});
      try {
        const reply=await deps.search(source,safeQuery(query),budget);
        tasks.push({sourceId:source.id,query,status:reply.status});
        if (reply.failures.length || ['partial','unavailable'].includes(reply.status)) failures.push({sourceId:source.id,kind:'source_unresponsive'});
        const newly: typeof observations = [];
        for (const [sourcePosition,o] of reply.results.entries()) {
          try {
            if (!o.engines.includes(source.engine) || o.engines.some(e => e!==source.engine) || !validPublicLink(o.url,source.allowedHosts)) {failures.push({sourceId:source.id,kind:'result_scope_rejected'});continue;}
            newly.push({...o,taskIndex:tasks.length-1,sourcePosition,id:randomUUID(),title:o.title.slice(0,300),snippet:o.snippet.slice(0,600),sourceId:source.id,url:canonicalUrl(o.url)});
          } catch {failures.push({sourceId:source.id,kind:'invalid_result_url'});}
        }
        observations=[...observations,...newly].slice(0,16);
      } catch (e) {
        if (budget.signal.aborted) throw budget.signal.reason;
        tasks.push({sourceId:source.id,query,status:'failed'});failures.push({sourceId:source.id,kind:e instanceof SourceGate?e.kind:'request_or_validation_failed'});
      }
    }
    await execute(first,intent.subject);
    let nextSource: PilotSource | undefined, nextQuery=intent.subject;
    if (request.mode==='model' && observations.length && deps.review) {
      emit({stage:'reviewing',message:'正在比较候选与补查依据'});
      try {
        const review=validateReview(await deps.review(intent,observations,budget),observations);
        reviewStatus='accepted';
        reviewedIds=review.relevantIds;
        if (review.expansion && norm(review.expansion.query)!==norm(intent.subject)) {nextSource=first;nextQuery=review.expansion.query;}
        else if (!review.relevantIds.length) nextSource=eligible[1];
      } catch {reviewStatus='fallback'; /* Keep observed cards when review is unavailable or invalid. */ }
    } else if (!observations.some(o => norm(o.title).includes(norm(intent!.subject)))) nextSource=eligible[1];
    if (!observations.length && !nextSource) nextSource=eligible[1];
    if (nextSource) {
      await execute(nextSource,nextQuery);
      // Review nominations still prioritize first-batch observations; expansion retains every variant.
    }
    budget.check();
    emit({stage:'complete',message:observations.length?'已整理候选和来源':'所查来源未返回候选'});
    return finish();
  } catch {
    stopped=budget.signal.aborted && budget.signal.reason?.name!=='TimeoutError'?'cancelled':'budget_exhausted';
    reviewedIds=null;
    return finish();
  }
}
