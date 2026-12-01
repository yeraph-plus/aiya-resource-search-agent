import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { searchConfig } from '../src/config.ts';
import { Budget } from '../src/budget.ts';
import { SearxngClient } from '../src/searxng.ts';
import { readData } from '../src/evaluation.ts';
const config=searchConfig(),data=await readData('eval/search-cases.json'),plan=await readData('eval/sample-plan.json');
const cancel=new AbortController();process.once('SIGINT',()=>cancel.abort());
const client=new SearxngClient(config),setup=new Budget({},cancel.signal);try{await client.discover(setup);}finally{setup.close();}
const dir=new URL('../eval/runs/',import.meta.url);await mkdir(dir,{recursive:true});const path=new URL(`${new Date().toISOString().replace(/[:.]/g,'-')}-search-batch-${randomUUID()}.json`,dir);
const report:any={recordedAt:new Date().toISOString(),kind:'live_search_batch',datasetVersion:data.version,engineVersion:client.version,engines:config.engines,language:config.language,status:'running',results:[],stopReason:null,identityReview:'pending'};
const save=()=>writeFile(path,JSON.stringify(report,null,2)+'\n');
try{outer:for(let repeat=1;repeat<=plan.searchRepetitions;repeat++)for(const c of data.cases){
 const b=new Budget({},cancel.signal),started=Date.now();try{const result=await client.search(c.query,b);report.results.push({id:c.id,repeat,query:c.query,...result,elapsedMs:Date.now()-started,reviewStatus:'pending'});console.log(`${repeat}/${c.id}: ${result.status}, count=${result.observedCount}, top=${JSON.stringify(result.results.slice(0,3).map(r=>r.title))}`);if(['unavailable','partial'].includes(result.status)){report.stopReason='source_failure';break outer;}}
 catch{report.results.push({id:c.id,repeat,query:c.query,status:'failed',elapsedMs:Date.now()-started});report.stopReason=cancel.signal.aborted?'cancelled':'request_or_validation_failure';break outer;}
 finally{b.close();await save();}
 await new Promise(resolve=>setTimeout(resolve,750));
}}finally{report.status=report.stopReason?'partial':'completed';report.summary={executed:report.results.length,expected:plan.searchCount*plan.searchRepetitions,observed:report.results.filter((r:any)=>r.status==='observed').length,empty:report.results.filter((r:any)=>r.status==='empty').length};await save();console.log(JSON.stringify({report:path.pathname.split('/').at(-1),status:report.status,summary:report.summary}));if(report.stopReason)process.exitCode=1;}
