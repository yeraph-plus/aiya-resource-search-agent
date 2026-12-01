import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { modelConfig } from '../src/config.ts';
import { Budget } from '../src/budget.ts';
import { ModelClient, extractIntent, probeTools, PROMPT_VERSION } from '../src/model.ts';
import { readData, semanticDifferences } from '../src/evaluation.ts';
import { NeuronsAllowance, qwen27UpperBound } from '../src/allowance.ts';
import type { Message } from '../src/contracts.ts';
const config = modelConfig();
if (config.provider !== 'cloudflare' || config.model !== '@cf/qwen/qwen3.8-27b') throw new Error('this measured allowance only supports the selected Cloudflare Qwen 27B model');
const dir=new URL('../eval/runs/',import.meta.url);await mkdir(dir,{recursive:true});
const today=new Date().toISOString().slice(0,10);let prior=0, unknownPrior=false;
for(const name of await readdir(dir)){
 if(!name.endsWith('.json'))continue;
 const r=JSON.parse(await readFile(new URL(name,dir),'utf8'));
 if(!r.recordedAt?.startsWith(today)||r.provider!=='cloudflare'||r.model!==config.model)continue;
 if(r.kind==='live_model_batch' && typeof r.additionalNeurons==='number'){prior+=r.additionalNeurons;continue;}
 const calls=r.calls??r.results?.flatMap((x:any)=>x.calls??[])??[];
 for(const c of calls){if(typeof c.usage?.neurons==='number')prior+=c.usage.neurons;else if(typeof c.neuronReserveUpperBound==='number')prior+=c.neuronReserveUpperBound;else unknownPrior=true;}
}
if(unknownPrior)throw new Error('prior successful request has unknown consumption; inspect reports before another batch');
const allowance=new NeuronsAllowance(8000,prior);
class GuardedClient extends ModelClient {
 async chat(messages:Message[],budget:Budget,extra:Record<string,unknown>={}){
  allowance.reserve(qwen27UpperBound(messages,extra));const before=this.calls.length;
  try{return await super.chat(messages,budget,extra);}
  finally{const call=this.calls[before];allowance.settle(call?call.usage?.neurons??null:0);}
 }
}
const data=await readData('eval/model-cases.json'), sources=await readData('eval/fixtures/sources.json'),plan=await readData('eval/sample-plan.json');
const cancel=new AbortController();process.once('SIGINT',()=>cancel.abort());
const report:any={recordedAt:new Date().toISOString(),kind:'live_model_batch',provider:config.provider,model:config.model,datasetVersion:data.version,promptVersion:PROMPT_VERSION,reasoningEffort:config.reasoningEffort??'provider_default',jsonMode:config.jsonMode,priorRecordedNeurons:prior,localDailyLimit:8000,accountWideRemaining:'unknown',priorMayIncludeConservativeReservations:true,results:[],status:'running',stopReason:null};
const path=new URL(`${new Date().toISOString().replace(/[:.]/g,'-')}-model-batch-${randomUUID()}.json`,dir);
async function save(){report.recordedNeuronsIncludingPrior=allowance.used;report.additionalNeurons=allowance.used-prior;await writeFile(path,JSON.stringify(report,null,2)+'\n');}
console.log(JSON.stringify({report:path.pathname.split('/').at(-1),priorRecordedNeurons:prior,localLimit:allowance.limit}));
try{
 outer:for(let repeat=1;repeat<=plan.modelRepetitions;repeat++)for(const c of data.cases){
  if(cancel.signal.aborted){report.stopReason='cancelled';break outer;}
  const client=new GuardedClient(config),budget=new Budget({model:2},cancel.signal);let row:any={id:c.id,repeat,kind:'intent',transportOk:false,structureOk:false,semanticOk:false};
  try{const output=await extractIntent(client,c.messages,budget,sources.map((s:any)=>s.id),true);const differences=semanticDifferences(output.intent,c.expected);row={...row,transportOk:true,structureOk:true,semanticOk:!differences.length,differences,repaired:output.repaired,intent:output.intent};}
  catch{row.transportOk=client.calls.some(c=>c.transportOk);row.failure=allowance.uncertain?'usage_unknown':allowance.used+qwen27UpperBound(c.messages)>allowance.limit?'local_allowance':'request_or_structure_failed';}
  finally{budget.close();}
  report.results.push({...row,calls:client.calls});await save();console.log(`${repeat}/${c.id}: structure=${row.structureOk}, semantic=${row.semanticOk}, localNeurons=${Math.ceil(allowance.used)}`);
  if(!row.transportOk||allowance.uncertain||client.calls.some(c=>c.httpStatus!==null&&c.httpStatus>=400)){report.stopReason=row.failure??'http_failure';break outer;}
 }
 if(!report.stopReason)for(let repeat=1;repeat<=plan.toolRoundtrips;repeat++){
  const client=new GuardedClient(config),budget=new Budget({model:2},cancel.signal);let row:any={id:'tool',repeat,kind:'tool',roundtripOk:false};
  try{row={...row,...await probeTools(client,budget)};}catch{report.stopReason=allowance.uncertain?'usage_unknown':'request_or_local_allowance';}finally{budget.close();}
  report.results.push({...row,calls:client.calls});await save();console.log(`tool/${repeat}: roundtrip=${row.roundtripOk}, localNeurons=${Math.ceil(allowance.used)}`);if(report.stopReason)break;
 }
}finally{
 const intents=report.results.filter((r:any)=>r.kind==='intent'),tools=report.results.filter((r:any)=>r.kind==='tool');
 report.summary={intentEvaluations:intents.length,expectedIntentEvaluations:plan.modelCount*plan.modelRepetitions,structurePass:intents.filter((r:any)=>r.structureOk).length,semanticPass:intents.filter((r:any)=>r.semanticOk).length,repaired:intents.filter((r:any)=>r.repaired).length,toolRoundtrips:tools.length,toolPass:tools.filter((r:any)=>r.roundtripOk).length};
 report.status=report.stopReason?'partial':'completed';await save();console.log(JSON.stringify({report:path.pathname.split('/').at(-1),status:report.status,stopReason:report.stopReason,summary:report.summary,additionalNeurons:report.additionalNeurons}));
 if(report.stopReason||report.summary.semanticPass!==report.summary.expectedIntentEvaluations||report.summary.toolPass!==plan.toolRoundtrips)process.exitCode=1;
}
