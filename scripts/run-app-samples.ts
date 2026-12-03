import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { semanticDifferences } from '../src/evaluation.ts';
import { legacyRun } from './lib/legacy-run.ts';
// Legacy R2 sample runner: the single-source flow runs in-process against the SQLite configuration; the server need not be running.
const args=process.argv.slice(2);if(args.some(a=>!['--model','--expanded'].includes(a)&&!/^--case=[AB]\d{2}$/.test(a))||new Set(args).size!==args.length)throw new Error('usage: eval:app [--model] [--expanded] [--case=B07]');
const model=args.includes('--model'),dataset=args.includes('--expanded')?'r2b-cases.json':'r2-cases.json',data=JSON.parse(await readFile(new URL('../eval/'+dataset,import.meta.url),'utf8'));
const selectedCase=args.find(a=>a.startsWith('--case='))?.slice(7);
const cases=data.cases.filter((c:any)=>c.mode===(model?'model':'keyword')&&(!selectedCase||c.id===selectedCase)),repetitions=model?data.modelRepetitions:data.keywordRepetitions;
if(!cases.length)throw new Error('no matching cases');
const report:any={recordedAt:new Date().toISOString(),kind:'live_local_app_samples',datasetVersion:data.version,mode:model?'model':'keyword',selectedCase:selectedCase??null,expected:cases.length*repetitions,results:[],status:'running',transport:'in_process_legacy',grading:'literal top3 title check is provisional; independent manual review required'};
const dir=new URL('../eval/runs/',import.meta.url);await mkdir(dir,{recursive:true});const path=new URL(`${report.recordedAt.replace(/[:.]/g,'-')}-app-samples-${randomUUID()}.json`,dir);
const cancel=new AbortController();process.once('SIGINT',()=>cancel.abort());
outer:for(let repeat=1;repeat<=repetitions;repeat++)for(const c of cases){
 const messages=c.messages??[{role:'user',content:c.query}];
 try{
  const result:any=await legacyRun(model?{mode:'model',messages}:{mode:'keyword',messages,mediaTypes:c.mediaType?[c.mediaType]:[],...(c.sourceId?{sourceId:c.sourceId}:{})},()=>{},{totalMs:60000});
  const top3=result.results.slice(0,3).map((r:any)=>({title:r.title,url:r.url,sourceId:r.sourceId}));
  const provisionalTitleRelated=top3.some((r:any)=>c.titleTerms.some((term:string)=>r.title.toLowerCase().includes(term.toLowerCase())));
  const semanticFields=c.expectedIntent?(result.intent?semanticDifferences(result.intent,c.expectedIntent):['intent_missing']):null;
  const row={id:c.id,repeat,semanticFields,reviewStatus:result.reviewStatus??'not_recorded',top3,provisionalTitleRelated,firstSourceCorrect:result.tasks[0]?.sourceId===c.expectedFirstSource,manualReview:'pending',result};report.results.push(row);
  console.log(JSON.stringify({id:c.id,repeat,status:result.status,reason:result.reason,tasks:result.tasks.map((t:any)=>t.sourceId),modelCalls:result.used.model,semanticFields,reviewStatus:result.reviewStatus,top3,provisionalTitleRelated}));
  if(model&&['model_unavailable','model_not_configured','budget_exhausted'].includes(result.reason)){report.stopReason=result.reason;break outer;}
 }catch{report.stopReason=cancel.signal.aborted?'cancelled':'local_run_failure';break outer;}
 finally{await writeFile(path,JSON.stringify(report,null,2)+'\n');}
 await new Promise(resolve=>setTimeout(resolve,750));
}
report.status=report.results.length===report.expected?'completed':'partial';report.summary={executed:report.results.length,nonempty:report.results.filter((r:any)=>r.result.results.length).length,firstSourceCorrect:report.results.filter((r:any)=>r.firstSourceCorrect).length,provisionalTitleRelated:report.results.filter((r:any)=>r.provisionalTitleRelated).length,semanticEvaluated:report.results.filter((r:any)=>r.semanticFields!==null).length,semanticPassed:report.results.filter((r:any)=>r.semanticFields?.length===0).length};await writeFile(path,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({report:path.pathname.split('/').at(-1),status:report.status,summary:report.summary}));if(report.status!=='completed'||report.results.some((r:any)=>r.semanticFields?.length||!r.firstSourceCorrect))process.exitCode=1;
