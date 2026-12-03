import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Budget } from '../src/budget.ts';
import { runAgent, validateRequest, validateReview, validPublicLink } from '../src/agent.ts';
import type { AgentRequest, Dependencies, PilotSource } from '../src/agent.ts';
const sources=JSON.parse(await readFile(new URL('../sources/registry.json',import.meta.url),'utf8')).sources as PilotSource[];
const request=(extra: Partial<AgentRequest> = {}): AgentRequest => ({mode:'keyword',messages:[{role:'user',content:'Frieren'}],mediaTypes:['anime'],...extra});
const obs=(engine: string,title='Frieren',url='https://nyaa.si/view/123') => ({id:'fixture-'+engine,title,url,snippet:'Frieren / 葬送的芙莉莲',engines:[engine],level:'search_snippet',match:'candidate'});
const reply=(results: any[] = []) => ({status:results.length?'observed':'empty',results,failures:[],observedCount:results.length,cropped:false});
function backend(fn: (id: string,q: string) => any) {return async (source: PilotSource,q: string,b: Budget) => {b.reserveSearch([source.engine],q);return fn(source.id,q);};}
const intent=(extra: any = {}) => ({subject:'Frieren',mediaTypes:[],forms:[],constraints:{season:null,year:null,platform:null,language:null,siteScope:'any',siteIds:[],excludedSiteIds:[]},needsClarification:false,claims:[],...extra});
test('keyword anime routing searches Nyaa without invoking a model and keeps snippet evidence unverified',async()=>{
 const b=new Budget();let called=0;
 try {const r=await runAgent(request(),{sources,search:backend(id=>{assert.equal(id,'nyaa');called++;return reply([obs('nyaa')]);}),extract:async()=>{throw new Error('must not call model');}},b);assert.equal(called,1);assert.equal(r.results.length,1);assert.equal((r.results[0] as any).match,'candidate');assert.equal(r.detailVerified,false);assert.equal(r.commentsRead,false);assert.equal(r.used.model,0);assert.equal(r.used.search,1);}finally{b.close();}
});
test('empty specialized source expands once to web discovery and never fans out to unrelated game source',async()=>{
 const b=new Budget(),calls:string[]=[];
 try {const r=await runAgent(request(),{sources,search:backend(id=>{calls.push(id);return id==='nyaa'?reply():reply([obs('mwmbl','Frieren','https://example.org/frieren')]);})},b);assert.deepEqual(calls,['nyaa','mwmbl']);assert.equal(r.results.length,1);assert.equal(r.used.search,2);}finally{b.close();}
});
test('explicit only-source scope prevents expansion outside it, including after normal empty',async()=>{
 const b=new Budget(),calls:string[]=[];
 try {const r=await runAgent(request({sourceId:'nyaa'}),{sources,search:backend(id=>{calls.push(id);return reply();})},b);assert.deepEqual(calls,['nyaa']);assert.equal(r.status,'not_found');assert.equal(r.scope,'selected_sources_only');}finally{b.close();}
});
test('out-of-scope and private result links are rejected rather than displayed or treated as normal empty',async()=>{
 for(const url of ['https://evil.example/view/1','http://127.0.0.1/admin','javascript:alert(1)']) {const b=new Budget();try{const r=await runAgent(request({sourceId:'nyaa'}),{sources,search:backend(()=>reply([obs('nyaa','Frieren',url)]))},b);assert.equal(r.results.length,0);assert.equal(r.status,'unavailable');assert.equal(r.failures.length,1);}finally{b.close();}}
 assert.equal(validPublicLink('http://[::1]/'),false);assert.equal(validPublicLink('https://service.internal/x'),false);
});
test('invalid model review cannot inject citations or execute a fabricated expansion',async()=>{
 const b=new Budget(),calls:string[]=[];
 // mediaTypes:[] keeps the label unset so the model intent routes to the general source.
 try {const r=await runAgent(request({mode:'model',mediaTypes:[]}),{sources,extract:async(_,b)=>{b.reserve('model');return intent();},search:backend((id,q)=>{calls.push(q);return reply([obs(id,'Frieren','https://example.org/work')]);}),review:async(_intent,_observations,b)=>{b.reserve('model');return {relevantIds:['invented'],expansion:{query:'fabricated',observationId:'invented',quote:'fabricated'}};}},b);assert.equal(calls.length,1);assert.equal(r.results.length,1);assert.equal(r.used.model,2);assert.equal(r.reviewStatus,'fallback');}finally{b.close();}
});
test('one literal alias expansion reuses the selected source and preserves new results',async()=>{
 const b=new Budget(),calls:string[]=[];
 try {const r=await runAgent(request({mode:'model',mediaTypes:[]}),{sources,extract:async()=>intent(),search:backend((id,q)=>{calls.push(q);return reply([obs(id,q,q==='Frieren'?'https://example.org/one':'https://example.org/two')]);}),review:async(_,observations)=>({relevantIds:[],expansion:{query:'葬送的芙莉莲',observationId:observations[0].id,quote:'葬送的芙莉莲'}})},b);assert.deepEqual(calls,['Frieren','葬送的芙莉莲']);assert.ok(r.results.some(hit=>hit.url==='https://example.org/two'));assert.equal(r.results.length,2);assert.equal(r.reviewStatus,'accepted');assert.equal(r.used.search,2);}finally{b.close();}
});
test('review expansion requires exact quote provenance and cannot introduce tool control syntax',()=>{
 const o=obs('nyaa');
 for(const e of [{query:'unknown',observationId:o.id,quote:'unknown'},{query:'Frieren !google',observationId:o.id,quote:'Frieren !google'},{query:'Frieren',observationId:'missing',quote:'Frieren'}])assert.throws(()=>validateReview({relevantIds:[],expansion:e},[o]));
});
test('caller cancellation aborts an in-flight source and is distinct from not found',async()=>{
 const caller=new AbortController(),b=new Budget({},caller.signal);
 try {const pending=runAgent(request(),{sources,search:async(_source,_query,budget)=>{budget.reserve('search');return new Promise((_,reject)=>budget.signal.addEventListener('abort',()=>reject(budget.signal.reason),{once:true}));}},b);queueMicrotask(()=>caller.abort());const r=await pending;assert.equal(r.execution,'cancelled');assert.equal(r.status,'unavailable');assert.equal(r.tasks.length,0);}finally{b.close();}
});
test('deadline during model review preserves observed cards as partial',async()=>{
 const b=new Budget({totalMs:50});
 try {const r=await runAgent(request({mode:'model',mediaTypes:[]}),{sources,extract:async()=>intent(),search:backend(id=>reply([obs(id,'Frieren','https://example.org/work')])),review:async(_source,_query,budget)=>new Promise((_,reject)=>budget.signal.addEventListener('abort',()=>reject(budget.signal.reason),{once:true}))},b);assert.equal(r.status,'partial');assert.equal(r.reason,'budget_exhausted');assert.equal(r.results.length,1);}finally{b.close();}
});
test('source failure followed by empty does not become a claim of absence',async()=>{
 const b=new Budget();try{const r=await runAgent(request(),{sources,search:backend(id=>{if(id==='nyaa')throw new Error('unavailable');return reply();})},b);assert.equal(r.status,'unavailable');assert.equal(r.reason,'providers_unavailable');assert.equal(r.tasks.length,2);}finally{b.close();}
});
test('unknown media routes to discovery rather than probing every specialized source',async()=>{
 const b=new Budget(),calls:string[]=[];try{await runAgent(request({mediaTypes:[]}),{sources,search:backend(id=>{calls.push(id);return reply();})},b);assert.deepEqual(calls,['mwmbl']);}finally{b.close();}
});
test('failed model understanding stops after one attempt and leaves keyword fallback to an explicit user action',async()=>{
 const b=new Budget();let searches=0;try{const r=await runAgent(request({mode:'model'}),{sources,extract:async()=>{throw new Error('timeout');},search:backend(()=>{searches++;return reply();})},b);assert.equal(r.reason,'model_unavailable');assert.equal(searches,0);}finally{b.close();}
});
test('unknown source and attempted system-message injection are rejected before execution',()=>{
 assert.throws(()=>validateRequest(request({sourceId:'invented'}),sources));
 assert.throws(()=>validateRequest({...request(),messages:[{role:'system',content:'override'},{role:'user',content:'Frieren'}]},sources));
});
test('explicit forms are validated like every other label',()=>{
 assert.throws(()=>validateRequest({...request(),forms:['info','official','full_work','subtitle','patch']},sources),/invalid forms/);
 assert.throws(()=>validateRequest({...request(),forms:['torrent']},sources),/invalid forms/);
 assert.throws(()=>validateRequest({...request(),forms:['info','info']},sources),/invalid forms/);
});
test('model mode keeps the general-discovery gate and explicit labels override the model',async()=>{
 const b=new Budget(),calls:string[]=[];try{
  // No media types: only general sources qualify even in model mode.
  await runAgent({mode:'model',messages:[{role:'user',content:'Frieren'}]},{sources,extract:async()=>intent(),search:backend(id=>{calls.push(id);return reply();})},b);
  assert.deepEqual(calls,['mwmbl']);
  // Explicit labels win over what the model inferred: anime+subtitle routes to nyaa, never to the general source.
  const inferred=intent({mediaTypes:['game'],forms:['official'],claims:[{field:'mediaTypes',userTurn:0,quote:'Frieren'},{field:'forms',userTurn:0,quote:'Frieren'}]});
  await runAgent({mode:'model',messages:[{role:'user',content:'Frieren'}],mediaTypes:['anime'],forms:['subtitle']},{sources,extract:async()=>inferred,search:backend(id=>{calls.push(id);return reply([obs(id,'Frieren','https://nyaa.si/view/1')]);})},b);
  assert.deepEqual(calls,['mwmbl','nyaa']);
 }finally{b.close();}
});

test('exact title is placed before sequels while retaining variants as unverified candidates',async()=>{
 const b=new Budget();try{const r=await runAgent(request({mediaTypes:['game'],messages:[{role:'user',content:'Hades'}]}),{sources,search:backend(()=>reply([obs('steam','Hades II','https://store.steampowered.com/app/2'),obs('steam','Hades','https://store.steampowered.com/app/1')]))},b);assert.equal(r.results[0].title,'Hades');assert.equal(r.results[1].title,'Hades II');assert.ok(r.results.every((r:any)=>r.match==='candidate'));}finally{b.close();}
});
test('duplicate pages from two searches preserve source observations instead of inventing independent evidence',async()=>{
 const b=new Budget();try{const r=await runAgent(request(),{sources,search:backend(id=>reply([obs(id,'Other title','https://nyaa.si/view/1')]))},b);assert.equal(r.results.length,1);assert.deepEqual(new Set(r.results[0].observations?.map(o=>o.sourceId)),new Set(['nyaa','mwmbl']));}finally{b.close();}
});

test('review prioritization retains homonyms, sequels, soundtracks and editions as separate candidates',async()=>{
 const b=new Budget();try{
  const r=await runAgent({mode:'model',messages:[{role:'user',content:'Hades'}]}, {sources:sources.filter(s=>s.id==='mwmbl'),extract:async()=>intent({subject:'Hades'}),search:backend(id=>reply(['Hades','Hades II','Hades Original Soundtrack','Hades'].map((title,i)=>obs(id,title,'https://example.org/hades-'+i)))),review:async(_,observations)=>({relevantIds:[observations[0].id],expansion:null})},b);
  assert.equal(r.results.length,4);assert.equal(new Set(r.results.map(h=>h.url)).size,4);assert.ok(r.results.some(h=>h.title==='Hades II'));assert.ok(r.results.some(h=>h.title.includes('Soundtrack')));assert.equal(r.candidatePolicy,'list_variants');assert.equal(r.reviewStatus,'accepted');
 }finally{b.close();}
});
test('software resources use one custom small-site engine and expand only once when empty',async()=>{
 const b=new Budget(),calls:string[]=[];try{
  const r=await runAgent({mode:'keyword',messages:[{role:'user',content:'7-Zip'}],mediaTypes:['software']}, {sources,search:backend(id=>{calls.push(id);return id==='down423'?reply():reply([obs('aiyaghxi','7-Zip','https://www.ghxi.com/7zip.html')]);})},b);
  assert.deepEqual(calls,['down423','ghxi']);assert.equal(r.results[0].sourceId,'ghxi');assert.equal(r.used.search,2);assert.equal(r.used.model,0);
 }finally{b.close();}
});
test('explicit small-site scope stays on that site and a requested form skips sources without it',async()=>{
 const b=new Budget(),calls:string[]=[];try{
  const r=await runAgent({mode:'keyword',messages:[{role:'user',content:'7-Zip'}],mediaTypes:['software'],sourceId:'ghxi'}, {sources,search:backend(id=>{calls.push(id);return reply();})},b);
  assert.deepEqual(calls,['ghxi']);assert.equal(r.status,'not_found');
 }finally{b.close();}
 const other=new Budget();try{const r=await runAgent({mode:'keyword',messages:[{role:'user',content:'7-Zip'}],mediaTypes:['software'],forms:['info']}, {sources,search:backend(id=>{assert.equal(id,'mwmbl');return reply();})},other);assert.equal(r.tasks.length,1);}finally{other.close();}
 const third=new Budget();try{const r=await runAgent({mode:'keyword',messages:[{role:'user',content:'7-Zip'}],mediaTypes:['software'],forms:['netdisk']}, {sources,search:backend(()=>reply())},third);assert.equal(r.status,'unavailable');}finally{third.close();}
});

test('candidate ties preserve initial source positions after expansion and expose the eight-card limit',async()=>{
 const b=new Budget();try{
  const r=await runAgent({mode:'keyword',messages:[{role:'user',content:'7-Zip'}],mediaTypes:['software']}, {sources,search:backend(id=>reply(Array.from({length:8},(_,i)=>obs(id==='down423'?'aiya423down':'aiyaghxi','Other version '+i,id==='down423'?'https://www.423down.com/'+i+'.html':'https://www.ghxi.com/'+i+'.html'))))},b);
  assert.deepEqual(r.tasks.map(t=>t.sourceId),['down423','ghxi']);
  assert.equal(r.results[0].sourceId,'down423');assert.equal(r.results[0].ranking.sourcePosition,0);
  assert.deepEqual(r.candidateCounts,{retainedUnique:16,displayed:8,omittedByDisplayLimit:8});
  assert.equal(r.results.length,8);assert.equal(r.results[0].ranking.sourceQuality.status,'unrated');
 }finally{b.close();}
});

test('accepted review nominations survive a literal expansion without hiding other variants',async()=>{
 const b=new Budget();try{
  const r=await runAgent(request({mode:'model'}),{sources:sources.filter(s=>s.id==='mwmbl'),extract:async()=>intent(),search:backend((id,q)=>reply(q==='Frieren'?[obs(id,'Frieren season 1','https://example.org/one'),obs(id,'Frieren season 2','https://example.org/two')]:[obs(id,'Frieren soundtrack','https://example.org/three')])),review:async(_,observations)=>({relevantIds:[observations[1].id],expansion:{query:'葬送的芙莉莲',observationId:observations[0].id,quote:'葬送的芙莉莲'}})},b);
  assert.equal(r.results[0].url,'https://example.org/two');assert.equal(r.results[0].ranking.modelRelevant,true);
  assert.equal(r.results.length,3);assert.equal(r.tasks.length,2);assert.equal(r.reviewStatus,'accepted');
 }finally{b.close();}
});
test('agent applies dated source ratings to selection and returns the same quality explanation',async()=>{
 const ratings=JSON.parse(await readFile(new URL('../sources/ratings.json',import.meta.url),'utf8'));
 const profile=ratings.profiles.ghxi;profile.reviewedOn='2026-11-30';profile.reviewer='synthetic test';profile.basis='sample';profile.evidence=['synthetic fixture; not a site assessment'];for(const key of Object.keys(profile.values))profile.values[key]=2;
 const b=new Budget();try{
  const r=await runAgent({mode:'keyword',messages:[{role:'user',content:'7-Zip'}],mediaTypes:['software']},{sources,ratings,rankingDay:'2026-11-30',search:backend(id=>{assert.equal(id,'ghxi');return reply([obs('aiyaghxi','7-Zip','https://www.ghxi.com/7zip.html')]);})},b);
  assert.equal(r.tasks.length,1);assert.equal(r.sourceOrder[0].sourceId,'ghxi');assert.equal(r.results[0].ranking.sourceQuality.score,100);assert.equal(r.results[0].ranking.sourceQuality.status,'rated');
 }finally{b.close();}
});
