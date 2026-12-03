import test from 'node:test';
import assert from 'node:assert/strict';
import { Budget } from '../src/budget.ts';
import { CursorCodec } from '../src/cursor.ts';
import { continuationKind, eligibleSources, runRound, validateRound, CURSOR_TTL_MS } from '../src/rounds.ts';
import type { RoundDeps, RoundRequest } from '../src/rounds.ts';
import { byQuality, validateRatings } from '../src/ranking.ts';
import type { PilotSource } from '../src/agent.ts';
import { AppError } from '../src/settings.ts';

const SECRET='test cursor secret 0123456789';
const cursors=new CursorCodec(SECRET);
const payloadOf=(token: string)=>{const d=cursors.decode(token);assert.equal(d.ok,true);return (d as {ok: true;value: any}).value;};
const source=(i: number,extra: Partial<PilotSource>={}): PilotSource=>({id:`site-${i}`,name:`Site ${i}`,enabled:true,mediaTypes:['anime'],forms:['full_work','subtitle'],general:false,priority:100-i,access:'searchable',engine:`engine-${i}`,allowedHosts:[`s${i}.example`],...extra});
const sites=[source(1),source(2),source(3),source(4),source(5)];
const day='2026-12-01';
const dims={cleanliness:2,directness:2,accessibility:2,titleClarity:2,linkIntegrity:2};
// Only site-5 is rated (full marks); the rest stays unrated at the neutral 50.
const ratings=validateRatings({version:1,expiresAfterDays:30,neutralValue:1,description:'fixture',dimensions:Object.fromEntries(Object.keys(dims).map(k=>[k,{label:k,weight:0.2,anchors:['a','b','c']}])),profiles:{'site-5':{reviewedOn:day,reviewer:'tester',basis:'manual',evidence:['https://s5.example/'],note:'',values:dims}}},new Set(sites.map(s=>s.id)));
const obs=(i: number)=>({id:`o-${i}`,title:'Frieren',url:`https://s${i}.example/1`,snippet:'Frieren / 葬送的芙莉莲',engines:[`engine-${i}`],level:'search_snippet',match:'candidate'});
const reply=(results: any[]=[])=>({status:results.length?'observed':'empty',results,failures:[],observedCount:results.length,cropped:false});
const intent=(extra: any={})=>({subject:'Frieren',mediaTypes:['anime'],forms:[],constraints:{season:null,year:null,platform:null,language:null,siteScope:'any',siteIds:[],excludedSiteIds:[]},needsClarification:false,claims:[{field:'mediaTypes',userTurn:0,quote:'动漫'}],...extra});
const first=(extra: Partial<RoundRequest>={}): RoundRequest=>({roundId:'round-00000001',messages:[{role:'user',content:'找动漫 Frieren 的资源'}],...extra});
type Result={status: string;reason?: string;cursor: string|null;progress:{state: string;queried: {sourceId: string;status: string}[];remaining: number;total: number;exhausted: boolean;resetReason: string|null};attempted: {sourceId: string;status: string}[];used: Record<string,number>;results: unknown[]};
function backend(calls: string[],fn?: (id: string)=>any) {
  let inFlight=0,maxInFlight=0;
  const search=async (s: PilotSource,q: string,b: Budget)=>{calls.push(s.id);inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);b.reserveSearch([s.engine],q);try{await new Promise(r=>setTimeout(r,5));return fn?fn(s.id):reply([obs(Number(s.id.slice(5)))]);}finally{inFlight--;}};
  return {search,maxInFlight:()=>maxInFlight};
}
function deps(calls: string[],extra: Partial<RoundDeps>={},fn?: (id: string)=>any): RoundDeps & {maxInFlight: ()=>number} {
  const b=backend(calls,fn);
  return {sources:sites,ratings,rankingDay:day,cursors,extract:async(_m,budget: Budget)=>{budget.reserve('model');return intent();},review:async(_i,_o,budget: Budget)=>{budget.reserve('model');return {relevantIds:[],expansion:null};},...extra,...b};
}
async function run(request: RoundRequest,d: RoundDeps): Promise<Result> {
  const budget=new Budget({totalMs:10000});
  try {return await runRound(request,d,budget) as unknown as Result;} finally {budget.close();}
}

test('a signed cursor round-trips; tampering, garbage and weak secrets are refused',()=>{
  const token=cursors.encode({v:1,sid:'abc',target:'t',eligible:[],queried:[],exp:1,intent:{}});
  assert.equal(cursors.decode(token).ok,true);
  assert.deepEqual(cursors.decode(token.slice(0,-2)+'xx'),{ok:false,reason:'bad_signature'});
  const [body,sig]=token.split('.');assert.deepEqual(cursors.decode(`${Buffer.from('{"v":2}').toString('base64url')}.${sig}`),{ok:false,reason:'bad_signature'});
  assert.deepEqual(cursors.decode('garbage'),{ok:false,reason:'malformed'});assert.deepEqual(cursors.decode('a.b'),{ok:false,reason:'bad_signature'});assert.deepEqual(cursors.decode(''),{ok:false,reason:'malformed'});
  assert.throws(()=>new CursorCodec('short'),/16 bytes/);assert.equal(new CursorCodec(Buffer.from(SECRET)).decode(token).ok,true);
});

test('scheduling order is the manual score only: priority never moves the first batch',()=>{
  assert.deepEqual(byQuality(sites,ratings,day).map(s=>s.id),['site-5','site-1','site-2','site-3','site-4']);
  assert.deepEqual(eligibleSources(intent(),sites,ratings,day).map(s=>s.id),['site-5','site-1','site-2','site-3','site-4']);
  // Hard filters still apply before the order: media, task, exclusions, named sites.
  assert.deepEqual(eligibleSources(intent({mediaTypes:['game']}),sites,ratings,day),[]);
  assert.deepEqual(eligibleSources(intent({constraints:{...intent().constraints,excludedSiteIds:['site-5']}}),sites,ratings,day).map(s=>s.id),['site-1','site-2','site-3','site-4']);
  assert.deepEqual(eligibleSources(intent({constraints:{...intent().constraints,siteScope:'only',siteIds:['site-3']}}),sites,ratings,day).map(s=>s.id),['site-3']);
});

test('the first round queries at most three unqueried sources in score order and hands back a cursor',async()=>{
  const calls: string[]=[];
  const r=await run(first(),deps(calls));
  assert.deepEqual(r.progress.state,'first');assert.equal(r.status,'partial');
  assert.deepEqual(r.attempted.map(a=>a.sourceId),['site-5','site-1','site-2']);
  assert.equal(r.progress.queried.length,3);assert.equal(r.progress.total,5);assert.equal(r.progress.remaining,2);assert.equal(r.progress.exhausted,false);
  assert.equal(r.used.search,3);assert.equal(r.used.model,2,'one extraction and one review');
  assert.ok(r.cursor);assert.equal(payloadOf(r.cursor).v,1);
  assert.ok(!JSON.stringify(r).includes('"price"'));
  // A smaller batch is honoured.
  const fewer: string[]=[];const r2=await run(first({roundId:'round-00000002'}),deps(fewer,{sitesPerRound:1}));
  assert.deepEqual(r2.attempted.map(a=>a.sourceId),['site-5']);
});

test('"继续" advances through unqueried sources without another extraction, then reports that everything was queried',async()=>{
  const calls: string[]=[];const d=deps(calls);
  const r1=await run(first(),d);
  const r2=await run(first({roundId:'round-00000003',cursor:r1.cursor!,messages:[{role:'user',content:'找动漫 Frieren 的资源'},{role:'assistant',content:'找到 3 个候选'},{role:'user',content:'继续'}]}),d);
  assert.deepEqual(r2.progress.state,'continued');assert.deepEqual(r2.attempted.map(a=>a.sourceId),['site-3','site-4']);
  assert.equal(r2.progress.queried.length,5);assert.equal(r2.progress.remaining,0);assert.equal(r2.progress.exhausted,true);
  assert.equal(r2.used.model,1,'review only; the cursor already held the target');
  const before=calls.length;
  const r3=await run(first({roundId:'round-00000004',cursor:r2.cursor!,messages:[{role:'user',content:'继续'}]}),d);
  assert.deepEqual([r3.status,r3.reason],['no_search','all_sources_queried']);assert.equal(calls.length,before,'exhausted sources trigger no new query');assert.equal(r3.used.model,0);assert.equal(r3.used.search,0);assert.ok(r3.cursor);
});

test('a changed target or narrowed condition is a new task: progress resets and the state says so',async()=>{
  const calls: string[]=[];const d=deps(calls);
  const r1=await run(first(),d);
  calls.length=0;
  const narrowed={...intent(),forms:['subtitle'],claims:[{field:'mediaTypes',userTurn:0,quote:'动漫'},{field:'forms',userTurn:1,quote:'字幕'}]};
  const r2=await run(first({roundId:'round-00000005',cursor:r1.cursor!,messages:[{role:'user',content:'找动漫 Frieren 的资源'},{role:'assistant',content:'找到 3 个候选'},{role:'user',content:'只要字幕'}]}),{...d,extract:async(_m,b: Budget)=>{b.reserve('model');return narrowed;}});
  assert.equal(r2.progress.state,'reset');assert.equal(r2.progress.queried.length,3);assert.equal(r2.progress.remaining,2);
  assert.deepEqual(r2.attempted.map(a=>a.sourceId),['site-5','site-1','site-2'],'the same sources may be asked again for the new condition');
  assert.equal(payloadOf(r2.cursor!).sid!==payloadOf(r1.cursor!).sid,true);
});

test('the same target without a continuation starts no search: same_target or explain_existing, cursor kept',async()=>{
  const calls: string[]=[];const d=deps(calls);
  const r1=await run(first(),d);calls.length=0;
  const base=[{role:'user',content:'找动漫 Frieren 的资源'},{role:'assistant',content:'找到 3 个候选'}];
  const r2=await run(first({roundId:'round-00000006',cursor:r1.cursor!,messages:[...base,{role:'user',content:'谢谢，这些先看看'}]}),d);
  assert.deepEqual([r2.status,r2.reason],['no_search','same_target']);
  const c1=payloadOf(r1.cursor!),c2=payloadOf(r2.cursor!);
  assert.equal(c2.sid,c1.sid);assert.equal(c2.target,c1.target);assert.deepEqual(c2.queried,c1.queried,'nothing changed, the same progress continues');
  assert.equal(calls.length,0);assert.equal(r2.used.search,0);
  const r3=await run(first({roundId:'round-00000007',cursor:r1.cursor!,messages:[...base,{role:'user',content:'第二个链接是什么意思'}]}),d);
  assert.deepEqual([r3.status,r3.reason],['no_search','explain_existing']);assert.equal(calls.length,0);
  // A longer sentence that still asks to continue does continue.
  const r4=await run(first({roundId:'round-00000008',cursor:r1.cursor!,messages:[...base,{role:'user',content:'这些都不太合适，再找找别的来源'}]}),d);
  assert.equal(r4.progress.state,'continued');assert.deepEqual(r4.attempted.map(a=>a.sourceId),['site-3','site-4']);
});

test('a failed source is not retried on "继续" but comes back on an explicit "重试"',async()=>{
  const calls: string[]=[];
  const d=deps(calls,{},id=>{if(id==='site-1')throw new Error('boom');return reply();});
  const r1=await run(first(),d);
  assert.deepEqual(r1.progress.queried.map(a=>a.sourceId+':'+a.status).sort(),['site-1:failed','site-2:empty','site-5:empty']);
  calls.length=0;
  const base=[{role:'user',content:'找动漫 Frieren 的资源'},{role:'assistant',content:'x'}];
  const r2=await run(first({roundId:'round-00000009',cursor:r1.cursor!,messages:[...base,{role:'user',content:'继续'}]}),d);
  assert.deepEqual(r2.attempted.map(a=>a.sourceId),['site-3','site-4'],'site-1 stays failed and is skipped');
  const r3=await run(first({roundId:'round-00000010',cursor:r2.cursor!,messages:[...base,{role:'user',content:'重试'}]}),d);
  assert.deepEqual(r3.attempted.map(a=>a.sourceId),['site-1'],'only the failed source is asked again');assert.equal(r3.progress.state,'continued');
});

test('cursor progress is re-validated against the current source configuration and labelled as adjusted',async()=>{
  const calls: string[]=[];const d=deps(calls);
  const r1=await run(first(),d);calls.length=0;
  const r2=await run(first({roundId:'round-00000011',cursor:r1.cursor!,messages:[{role:'user',content:'继续'}]}),{...d,sources:sites.filter(s=>s.id!=='site-4')});
  assert.equal(r2.progress.state,'adjusted');assert.equal(r2.progress.total,4);assert.deepEqual(r2.attempted.map(a=>a.sourceId),['site-3']);
  assert.equal(r2.progress.exhausted,true);assert.equal(calls.length,1);
});

test('a tampered cursor is refused, an expired one starts over and says why',async()=>{
  const calls: string[]=[];const d=deps(calls);
  const r1=await run(first(),d);const token=r1.cursor!;
  assert.throws(()=>validateRound(first({cursor:token.slice(0,-3)+'abc'}),sites,t=>{const x=cursors.decode(t);return x.ok||x.reason!=='bad_signature';}),(e: unknown)=>e instanceof AppError&&e.status===400&&e.code==='invalid_cursor');
  await assert.rejects(run(first({roundId:'round-00000012',cursor:token.slice(0,-3)+'abc'}),d),/invalid_cursor/);
  const payload=payloadOf(token);payload.exp=Date.now()-1;
  calls.length=0;
  const r2=await run(first({roundId:'round-00000013',cursor:cursors.encode(payload),messages:[{role:'user',content:'继续'}]}),{...d,extract:async(_m,b: Budget)=>{b.reserve('model');return intent({claims:[{field:'mediaTypes',userTurn:0,quote:'继续'}]});}});
  assert.equal(r2.progress.state,'first');assert.equal(r2.progress.resetReason,'cursor_expired');assert.deepEqual(r2.attempted.map(a=>a.sourceId),['site-5','site-1','site-2']);
  // Cursor lifetime is bounded.
  assert.equal(CURSOR_TTL_MS,12*60*60*1000);assert.ok(payloadOf(r1.cursor!).exp-Date.now()<=CURSOR_TTL_MS);
});

test('labels are explicit conditions that win over the model; a label no source covers is a coverage gap',async()=>{
  const calls: string[]=[];
  const unknown={...intent(),mediaTypes:[],claims:[]};
  const d=deps(calls,{extract:async(_m,b: Budget)=>{b.reserve('model');return unknown;}});
  const r=await run(first({mediaTypes:['anime']}),d);
  assert.deepEqual(r.attempted.map(a=>a.sourceId),['site-5','site-1','site-2']);
  const gap=await run(first({roundId:'round-00000014',mediaTypes:['comic']}),d);
  assert.deepEqual([gap.status,gap.reason],['unavailable','no_eligible_sources']);assert.equal(calls.length,3);
  const forms=await run(first({roundId:'round-00000015',forms:['netdisk']}),d);
  assert.deepEqual([forms.status,forms.reason],['unavailable','no_eligible_sources']);
  // Unknown media without a label uses general web discovery only.
  const web=source(9,{general:true,mediaTypes:['anime']});
  const r2=await run(first({roundId:'round-00000016'}),{...d,sources:[...sites,web]});
  assert.deepEqual(r2.attempted.map(a=>a.sourceId),['site-9']);
});

test('the round request rejects source switches, modes and any extra field; at most two sources run at once',async()=>{
  for (const bad of [{sourceId:'site-1'},{mode:'keyword'},{price:0},{userId:'u'},{roundId:'x'},{roundId:'round-00000001',mediaTypes:['nope']},{roundId:'round-00000001',mediaTypes:['anime','anime']},{roundId:'round-00000001',task:'nope'},{roundId:'round-00000001',forms:['nope']},{roundId:'round-00000001',forms:['subtitle','subtitle']},{roundId:'round-00000001',forms:['info','official','full_work','subtitle','patch']},{roundId:'round-00000001',messages:[{role:'assistant',content:'a'}]},{roundId:'round-00000001',messages:[{role:'user',content:'  '}]}]) assert.throws(()=>validateRound({...first(),...bad},sites));
  assert.deepEqual(validateRound(first({cursor:''}),sites),{roundId:'round-00000001',messages:[{role:'user',content:'找动漫 Frieren 的资源'}]});
  const calls: string[]=[];const d=deps(calls,{sitesPerRound:5});
  await run(first(),d);
  assert.equal(d.maxInFlight(),2);assert.equal(calls.length,5);
});

test('without a model the round is explicitly unavailable and a model failure is never an empty result',async()=>{
  const calls: string[]=[];
  const r=await run(first(),deps(calls,{extract:undefined,review:undefined}));
  assert.deepEqual([r.status,r.reason],['unavailable','model_not_configured']);assert.equal(r.cursor,null);assert.equal(calls.length,0);
  const r2=await run(first(),deps(calls,{extract:async()=>{throw new Error('down');}}));
  assert.deepEqual([r2.status,r2.reason],['unavailable','model_unavailable']);assert.equal(calls.length,0);
  const r3=await run(first(),deps(calls,{extract:async(_m,b: Budget)=>{b.reserve('model');return intent({needsClarification:true});}}));
  assert.deepEqual([r3.status,r3.reason],['needs_clarification','ambiguous']);
  const r4=await run(first(),deps(calls,{extract:async(_m,b: Budget)=>{b.reserve('model');return intent({constraints:{...intent().constraints,siteScope:'only',siteIds:['nope']},claims:[{field:'mediaTypes',userTurn:0,quote:'动漫'},{field:'constraints.siteIds',userTurn:0,quote:'动漫'},{field:'constraints.siteScope',userTurn:0,quote:'动漫'}]});}}));
  assert.deepEqual([r4.status,r4.reason],['needs_clarification','unknown_source']);
});

test('a pure continuation is recognised from the words alone',()=>{
  for (const t of ['继续','继续。','还有吗','下一批','再来一批','再找找','换别的来源',' MORE ','嗯，继续吧']) assert.equal(continuationKind(t),'continue',t);
  for (const t of ['重试','请重试一次','重新查','再试一下']) assert.equal(continuationKind(t),'retry',t);
  for (const t of ['继续找 葬送的芙莉莲 的字幕','谢谢','这是一部关于魔法使者的动画','Frieren']) assert.equal(continuationKind(t),'other',t);
});
