import type { Hit, Intent, Source } from './contracts.ts';
export const RANKING_VERSION='source-order-r1';
export const DIMENSIONS=['cleanliness','directness','accessibility','titleClarity','linkIntegrity'] as const;
type Dimension=typeof DIMENSIONS[number];
export type RatingProfile={reviewedOn:string|null;reviewer:string|null;basis:'unrated'|'manual'|'sample';evidence:string[];note:string;values:Record<Dimension,number|null>};
export type RatingBook={version:1;expiresAfterDays:number;neutralValue:1;description:string;dimensions:Record<Dimension,{label:string;weight:number;anchors:string[]}>;profiles:Record<string,RatingProfile>};
const exactKeys=(value:any,keys:readonly string[])=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const dayMs=86400000;
function dateValue(date:string){const ms=Date.parse(date+'T00:00:00Z');return /^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===date?ms:NaN;}
export function validateRatings(raw:any,knownSourceIds:Set<string>):RatingBook {
  if(!exactKeys(raw,['version','expiresAfterDays','neutralValue','description','dimensions','profiles'])||raw.version!==1||raw.neutralValue!==1||!Number.isInteger(raw.expiresAfterDays)||raw.expiresAfterDays<1||raw.expiresAfterDays>365||typeof raw.description!=='string'||!exactKeys(raw.dimensions,DIMENSIONS)||!raw.profiles||typeof raw.profiles!=='object'||Array.isArray(raw.profiles))throw new Error('invalid source rating policy');
  let weight=0;
  for(const key of DIMENSIONS){const d=raw.dimensions[key];if(!exactKeys(d,['label','weight','anchors'])||typeof d.label!=='string'||!d.label||!Number.isFinite(d.weight)||d.weight<=0||d.weight>1||!Array.isArray(d.anchors)||d.anchors.length!==3||d.anchors.some((v:any)=>typeof v!=='string'||!v))throw new Error('invalid rating dimension');weight+=d.weight;}
  if(Math.abs(weight-1)>1e-9)throw new Error('rating weights must sum to one');
  for(const [id,value] of Object.entries(raw.profiles)){
    const p:any=value;
    if(!knownSourceIds.has(id)||!exactKeys(p,['reviewedOn','reviewer','basis','evidence','note','values'])||!exactKeys(p.values,DIMENSIONS)||typeof p.note!=='string'||p.note.length>2000||!['unrated','manual','sample'].includes(p.basis)||!Array.isArray(p.evidence)||p.evidence.length>12||p.evidence.some((v:any)=>typeof v!=='string'||!v||v.length>1000)||DIMENSIONS.some(d=>p.values[d]!==null&&(!Number.isInteger(p.values[d])||p.values[d]<0||p.values[d]>2)))throw new Error('invalid source rating profile');
    const rated=DIMENSIONS.some(d=>p.values[d]!==null);
    if(rated?(!Number.isFinite(dateValue(p.reviewedOn??''))||typeof p.reviewer!=='string'||!p.reviewer.trim()||p.basis==='unrated'||!p.evidence.length):(p.reviewedOn!==null||p.reviewer!==null||p.basis!=='unrated'||p.evidence.length!==0))throw new Error('rating values require dated evidence and a reviewer');
  }
  return raw;
}
export function sourceQuality(sourceId:string,ratings?:RatingBook,onDay=new Date().toISOString().slice(0,10)){
  const now=dateValue(onDay);if(!Number.isFinite(now))throw new Error('invalid ranking date');
  const profile=ratings?.profiles[sourceId];
  if(!ratings||!profile||DIMENSIONS.every(d=>profile.values[d]===null))return {sourceId,status:'unrated',score:50,measuredScore:null,coverage:0,reviewedOn:null,expiresOn:null,basis:'unrated'};
  const coverage=DIMENSIONS.reduce((sum,d)=>sum+(profile.values[d]===null?0:ratings.dimensions[d].weight),0);
  // Missing dimensions remain neutral; do not rescale a single favorable observation to 100.
  const measuredScore=Math.round(DIMENSIONS.reduce((sum,d)=>sum+ratings.dimensions[d].weight*(profile.values[d]??ratings.neutralValue)/2*100,0)*100)/100;
  const reviewed=dateValue(profile.reviewedOn!),age=(now-reviewed)/dayMs;
  const status=age<0?'future':age>=ratings.expiresAfterDays?'stale':coverage>=1-1e-9?'rated':'partial';
  const score=['stale','future'].includes(status)?50:measuredScore;
  return {sourceId,status,score,measuredScore,coverage:Math.round(coverage*10000)/10000,reviewedOn:profile.reviewedOn,expiresOn:new Date(reviewed+ratings.expiresAfterDays*dayMs).toISOString().slice(0,10),basis:profile.basis};
}
export function compareSources(a:Source,b:Source,intent:Intent,ratings?:RatingBook,onDay?:string){
  const c=intent.constraints;
  const preferred=(s:Source)=>Number(c.siteScope==='prefer'&&c.siteIds.includes(s.id));
  const discovery=(s:Source)=>Number((s as Source&{role?:string}).role==='web_discovery');
  return preferred(b)-preferred(a)||discovery(a)-discovery(b)||sourceQuality(b.id,ratings,onDay).score-sourceQuality(a.id,ratings,onDay).score||a.priority-b.priority||a.id.localeCompare(b.id,'en');
}
// R3-C scheduling order: only the current effective manual score, descending; ties fall back to the stable sourceId.
// priority, model preference and SearXNG weight no longer move the first-batch order. Hard filters run before this.
export function byQuality(sources:Source[],ratings?:RatingBook,onDay?:string){
  return sources.map(s=>({s,q:sourceQuality(s.id,ratings,onDay).score})).sort((a,b)=>b.q-a.q||a.s.id.localeCompare(b.s.id,'en')).map(x=>x.s);
}
const normalized=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function titleMatch(title:string,subject:string){const target=normalized(subject),text=normalized(title);return target&&text===target?'exact':target&&text.includes(target)?'contains':'other';}
export type CandidateOrderInput=Hit&{taskIndex?:number;sourcePosition?:number};
export function rankCandidates<T extends CandidateOrderInput>(hits:T[],intent:Intent,sources:Source[],reviewedIds:readonly string[]=[],ratings?:RatingBook,onDay?:string){
  const preferred=new Set(reviewedIds),byId=new Map(sources.map(s=>[s.id,s]));
  const weight:Record<string,number>={exact:2,contains:1,other:0};
  return hits.map(hit=>{
    const source=byId.get(hit.sourceId);if(!source)throw new Error('candidate source is not registered');
    const quality=sourceQuality(source.id,ratings,onDay);
    const ranking={policyVersion:RANKING_VERSION,titleMatch:titleMatch(hit.title,intent.subject),modelRelevant:Boolean(preferred.has(hit.id)||hit.observations?.some(o=>preferred.has(o.id))),sourcePreferred:intent.constraints.siteScope==='prefer'&&intent.constraints.siteIds.includes(source.id),sourceQuality:quality,sourcePriority:source.priority,taskIndex:hit.taskIndex??0,sourcePosition:hit.sourcePosition??0};
    return {...hit,ranking};
  }).sort((a,b)=>weight[b.ranking.titleMatch]-weight[a.ranking.titleMatch]||Number(b.ranking.modelRelevant)-Number(a.ranking.modelRelevant)||Number(b.ranking.sourcePreferred)-Number(a.ranking.sourcePreferred)||b.ranking.sourceQuality.score-a.ranking.sourceQuality.score||a.ranking.sourcePriority-b.ranking.sourcePriority||a.ranking.taskIndex-b.ranking.taskIndex||a.ranking.sourcePosition-b.ranking.sourcePosition||a.url.localeCompare(b.url,'en'));
}
