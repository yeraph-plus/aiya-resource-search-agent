import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

// Bounded live keyword checks: five existing samples, one per enabled source. No model requests.
if(process.argv.length!==2)throw new Error('usage: eval:app:ranking');
const selected=new Set(['A01','A04','A05','B01','B03']);
const datasets=await Promise.all(['r2-cases.json','r2b-cases.json'].map(async name=>JSON.parse(await readFile(new URL('../eval/'+name,import.meta.url),'utf8'))));
const cases:any[]=datasets.flatMap((d:any)=>d.cases).filter((c:any)=>selected.has(c.id));
if(cases.length!==5)throw new Error('ranking samples missing');
const port=Number(process.env.SEARCH_AGENT_PORT??8798);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('invalid local app port');
const report:{results:any[];summary?:any;[key:string]:any}={recordedAt:new Date().toISOString(),kind:'live_keyword_ranking_samples',expected:cases.length,status:'running',results:[],scope:'routing, ranking metadata and literal title tiers only; no detail, file, access-experience or model-quality assessment'};
const dir=new URL('../eval/runs/',import.meta.url);await mkdir(dir,{recursive:true});
const path=new URL(`${report.recordedAt.replace(/[:.]/g,'-')}-ranking-samples-${randomUUID()}.json`,dir);
const cancel=new AbortController();process.once('SIGINT',()=>cancel.abort());
const tier:Record<string,number>={exact:2,contains:1,other:0};
for(const c of cases){
 try{
  const res=await fetch(`http://127.0.0.1:${port}/api/search`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'keyword',messages:[{role:'user',content:c.query}],mediaType:c.mediaType,task:c.task,...(c.sourceId?{sourceId:c.sourceId}:{})}),signal:AbortSignal.any([cancel.signal,AbortSignal.timeout(65000)])});
  if(!res.ok)throw new Error('local endpoint failure');
  const block=(await res.text()).split('\n\n').find(b=>b.startsWith('event: result\n'));
  if(!block)throw new Error('missing final result');
  const result:{tasks:any[];results:any[];rankingPolicy:string;elapsedMs:number;candidateCounts:Record<string,number>;used:Record<string,number>}=JSON.parse(block.split('\n').find(l=>l.startsWith('data: '))!.slice(6));
  const cards:any[]=result.results;
  const checks={firstSource:result.tasks[0]?.sourceId===c.expectedFirstSource,zeroModelCalls:result.used.model===0,boundedSearch:result.tasks.length>=1&&result.tasks.length<=2,nonempty:cards.length>0,onlyScope:!c.sourceId||result.tasks.every(t=>t.sourceId===c.sourceId),metadata:result.rankingPolicy==='source-order-r1'&&cards.every(h=>h.ranking?.policyVersion===result.rankingPolicy&&h.ranking.sourceQuality.sourceId===h.sourceId&&Number.isFinite(h.ranking.sourceQuality.score)),literalTitleTiers:cards.every((h,i)=>i===0||tier[cards[i-1].ranking.titleMatch]>=tier[h.ranking.titleMatch]),counts:result.candidateCounts.displayed===cards.length&&result.candidateCounts.retainedUnique===cards.length+result.candidateCounts.omittedByDisplayLimit&&cards.length<=8};
  const row={id:c.id,query:c.query,checks,provisionalTop3TitleRelated:cards.slice(0,3).some(h=>c.titleTerms.some((term:string)=>h.title.toLowerCase().includes(term.toLowerCase()))),manualReview:'pending',result};
  report.results.push(row);
  console.log(JSON.stringify({id:c.id,checks,tasks:result.tasks.map(t=>t.sourceId),elapsedMs:result.elapsedMs,candidateCounts:result.candidateCounts,titles:cards.map(h=>h.title)}));
 }catch{report.stopReason=cancel.signal.aborted?'cancelled':'local_endpoint_failure';break;}
 finally{await writeFile(path,JSON.stringify(report,null,2)+'\n');}
}
report.status=report.results.length===report.expected?'completed':'partial';
report.summary={executed:report.results.length,passed:report.results.filter(r=>Object.values(r.checks).every(Boolean)).length,modelCalls:report.results.reduce((sum,r)=>sum+r.result.used.model,0),searchCalls:report.results.reduce((sum,r)=>sum+r.result.used.search,0),provisionalTop3TitleRelated:report.results.filter(r=>r.provisionalTop3TitleRelated).length};
await writeFile(path,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({report:path.pathname.split('/').at(-1),status:report.status,summary:report.summary}));
if(report.status!=='completed'||report.summary.passed!==report.expected)process.exitCode=1;
