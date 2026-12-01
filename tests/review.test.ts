import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Budget} from '../src/budget.ts';
import {runAgent} from '../src/agent.ts';
import {reviewCandidates} from '../src/review.ts';
const sources=JSON.parse(await readFile(new URL('../sources/registry.json',import.meta.url),'utf8')).sources;
const intent={subject:'Hades',mediaTypes:[],task:'resource',resourceKind:'unspecified',constraints:{season:null,year:null,platform:null,language:null,siteScope:'any',siteIds:[],excludedSiteIds:[],excludedDeliveries:[]},needsClarification:false,claims:[]};
const observation={id:'one',title:'Hades',url:'https://example.org/hades',snippet:'Hades',engines:['mwmbl'],level:'search_snippet',match:'candidate'};
test('slow understanding skips optional review without a second model call and still returns source cards',async()=>{
 let clock=Date.now(),called=0;const b=new Budget({totalMs:60000},undefined,()=>clock);
 const client={timeoutMs:45000,chat:async()=>{called++;throw new Error('must not call');}};
 try {const r=await runAgent({mode:'model',messages:[{role:'user',content:'Hades'}]},{sources,extract:async(_,budget)=>{budget.reserve('model');clock+=35000;return intent;},search:async(source,q,budget)=>{budget.reserveSearch([source.engine],q);return {status:'observed',results:[observation],failures:[],observedCount:1,cropped:false};},review:(i,o,budget)=>reviewCandidates(client,i,o,budget)},b);
 assert.equal(called,0);assert.equal(r.used.model,1);assert.equal(r.results.length,1);assert.equal(r.reason,'no_match');assert.equal(r.reviewStatus,'fallback');assert.equal(client.timeoutMs,45000);
 }finally{b.close();}
});
test('optional review has its own request timeout and restores the client after acceptance',async()=>{
 const b=new Budget({totalMs:60000});let called=0;
 const client={timeoutMs:45000,chat:async(_messages:unknown[],budget:Budget)=>{called++;assert.equal(client.timeoutMs,25000);budget.reserve('model');return{content:JSON.stringify({relevantIds:['one'],expansion:null})};}};
 try {const r=await reviewCandidates(client,intent,[observation],b);assert.deepEqual(r.relevantIds,['one']);assert.equal(called,1);assert.equal(client.timeoutMs,45000);}finally{b.close();}
});
test('failed optional review restores timeout and does not retry the model',async()=>{
 const b=new Budget({totalMs:60000});let called=0;
 const client={timeoutMs:45000,chat:async()=>{called++;throw new Error('provider timeout');}};
 try {await assert.rejects(reviewCandidates(client,intent,[observation],b));assert.equal(called,1);assert.equal(client.timeoutMs,45000);}finally{b.close();}
});
