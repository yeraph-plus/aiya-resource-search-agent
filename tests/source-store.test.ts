import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/storage.ts';
import { createRuntime } from '../src/runtime.ts';
import { Budget } from '../src/budget.ts';
import { AppError } from '../src/settings.ts';
import type { Instance } from '../src/source-store.ts';
import type { AgentRequest, EventSink } from '../src/agent.ts';

const PASSWORD='source store test password';
const ALL=['nyaa','steam','mwmbl','aiya423down','aiyaghxi'];
const instance=(registered=ALL): Instance=>({registered,version:'fixture',checkedAt:Date.now(),url:'http://searxng.test/'});
const status=(e: unknown)=>e instanceof AppError?e.code:String(e);
type Sandbox=Awaited<ReturnType<typeof sandbox>>;
// By default the sandbox pretends an instance check already happened, exactly as the runtime records it after a search.
async function sandbox(options: {checked?: boolean} = {}) {
  const dir=await mkdtemp(join(tmpdir(),'rsa-sources-'));let clock=Date.parse('2026-12-02T00:00:00Z');
  const store=await openStore({dataDir:dir,env:{ADMIN_PASSWORD:PASSWORD},now:()=>clock});
  if(options.checked!==false)store.sources.recordInstance(instance());
  return {store,sources:store.sources,advance:(ms:number)=>{clock+=ms;},close:async()=>{store.close();await rm(dir,{recursive:true,force:true});}};
}
const rating=(values: Record<string, number | null>, evidence = ['https://nyaa.si/?q=sample'])=>({values:{cleanliness:null,directness:null,accessibility:null,titleClarity:null,linkIntegrity:null,...values},evidence,note:'抽查三页'});

// A fake SearXNG: registration is whatever /config says and each engine answers from a fixed table.
function fakeSearxng(registered: string[], answers: Record<string, {url: string; title: string}[]>) {
  const calls: string[]=[];let afterRequest: (engine: string) => void = () => {};
  const fetcher=(async (input: any) => {
    const url=new URL(input instanceof Request?input.url:String(input));
    if (url.pathname.endsWith('/config')) return new Response(JSON.stringify({engines:registered.map(name=>({name})),version:'fixture'}),{headers:{'content-type':'application/json'}});
    const engines=(url.searchParams.get('engines')??'').split(',');calls.push(...engines);afterRequest(engines[0]!);
    return new Response(JSON.stringify({results:(answers[engines[0]!]??[]).map(r=>({url:r.url,title:r.title,content:'',engine:engines[0]})),unresponsive_engines:[]}),{headers:{'content-type':'application/json'}});
  }) as unknown as typeof fetch;
  return {fetcher,calls,hook:(fn: (engine: string) => void)=>{afterRequest=fn;}};
}
const runtimeFor=(s: Sandbox, fetcher: typeof fetch, base='http://searxng.test/') => createRuntime({snapshot:()=>({model:null,search:{base:new URL(base),engines:[],language:'auto',timeoutMs:3000},modelTimeoutMs:1000}),fetcher,sources:s.sources});
const keyword=(mediaTypes?: string[], sourceId?: string): AgentRequest=>({mode:'keyword',messages:[{role:'user',content:'7-Zip'}],...(mediaTypes?.length?{mediaTypes}:{}),...(sourceId?{sourceId}:{})});
const silence: EventSink=()=>{};

test('first boot seeds 162 catalog candidates and the five pilot sources; nothing is rated and old scores are not imported',async()=>{
  const s=await sandbox({checked:false});try{
    const all=s.sources.list(instance());
    assert.equal(all.length,162);
    const pilot=all.filter(x=>x.origin==='registry');
    assert.deepEqual(pilot.map(x=>x.id).sort(),['down423','ghxi','mwmbl','nyaa','steam']);
    assert.ok(pilot.every(x=>x.desiredEnabled&&x.assessment.state==='ready'&&x.verifiedBy==='seed'));
    assert.ok(all.filter(x=>x.origin==='catalog').every(x=>!x.desiredEnabled&&x.assessment.state==='catalog_only'));
    assert.equal(Object.keys(s.sources.ratingBook().profiles).length,0);
    assert.ok(all.every(x=>x.quality.status==='unrated'&&x.quality.score===50));
    // Without a checked instance nothing claims to be executable.
    assert.deepEqual(s.sources.effectiveSources(null),[]);
    assert.deepEqual(s.sources.list(null).filter(x=>x.origin==='registry').map(x=>x.assessment.detail),Array(5).fill('not_checked'));
    s.sources.recordInstance(instance());
    assert.equal(s.sources.list(s.sources.instance()).filter(x=>x.assessment.state==='ready').length,5);
  }finally{await s.close();}
});

test('unconnected catalog sites can never be switched on; a closed pilot source leaves the effective list immediately',async()=>{
  const s=await sandbox();try{
    assert.throws(()=>s.sources.setEnabled('0cili',{enabled:true},'admin'),(e: unknown)=>status(e)==='source_not_ready');
    assert.equal(s.sources.get('0cili',instance()).desiredEnabled,false);
    assert.throws(()=>s.sources.setEnabled('nyaa',{enabled:'yes'},'admin'),(e: unknown)=>status(e)==='invalid_source');
    const off=s.sources.setEnabled('ghxi',{enabled:false},'admin');
    assert.equal(off.assessment.state,'disabled');assert.equal(off.desiredEnabled,false);
    assert.ok(!s.sources.effectiveSources(instance()).some(x=>x.id==='ghxi'));
    assert.equal(s.sources.gate('ghxi',instance()).reason,'source_disabled');
    assert.equal(s.sources.setEnabled('ghxi',{enabled:true},'admin').assessment.state,'ready');
    assert.deepEqual(s.sources.audit('ghxi').map(a=>a.action),['enable','disable']);
    assert.deepEqual(s.sources.audit('ghxi')[1]!.after,false);
  }finally{await s.close();}
});

test('bindings validate the recipe, uniqueness and verified hosts; any change voids the previous verification',async()=>{
  const s=await sandbox();try{
    const inst=instance([...ALL,'github']);
    s.sources.recordInstance(inst);
    assert.throws(()=>s.sources.bind('bangumi',{engine:'nope',allowedHosts:['bangumi.com']},'admin'),(e: unknown)=>status(e)==='recipe_not_in_pack');
    assert.throws(()=>s.sources.bind('bangumi',{engine:'nyaa',allowedHosts:['nyaa.si']},'admin'),(e: unknown)=>status(e)==='engine_name_conflict','one engine serves one source');
    const {record,changed}=s.sources.bind('bangumi',{engine:'github',allowedHosts:['github.com']},'admin');
    assert.equal(changed,true);assert.equal(record.assessment.state,'verification_pending');assert.equal(record.verifiedRecipeVersion,null);
    assert.throws(()=>s.sources.setEnabled('bangumi',{enabled:true},'admin'),(e: unknown)=>status(e)==='source_not_ready');
    s.sources.recordVerification('bangumi','probe ok','admin');
    assert.equal(s.sources.get('bangumi',inst).assessment.state,'disabled','verification alone does not switch it on');
    assert.equal(s.sources.get('bangumi',inst).verifiedRecipeVersion,s.sources.get('bangumi',inst).recipeVersion);
    assert.equal(s.sources.setEnabled('bangumi',{enabled:true},'admin').assessment.state,'ready');
    assert.equal(s.sources.bind('bangumi',{engine:'github',allowedHosts:['github.com']},'admin').changed,false,'an identical binding keeps verification');
    const rebound=s.sources.bind('bangumi',{engine:'github',allowedHosts:['github.com','github.io']},'admin');
    assert.equal(rebound.changed,true);assert.equal(rebound.record.assessment.state,'verification_pending');assert.equal(rebound.record.verifiedRecipeVersion,null);
    assert.throws(()=>s.sources.bind('bangumi',{engine:'github',allowedHosts:['bad host']},'admin'),(e: unknown)=>status(e)==='invalid_source');
    // proxy=cf is an execution flag: xpath recipes and relayable builtin engines (BUILTIN_RELAY) accept it,
    // builtin engines without a rewritable fetch URL (wikipedia) stay direct.
    assert.equal(s.sources.bind('bangumi',{engine:'github',allowedHosts:['github.com'],proxy:'cf'},'admin').record.proxy,'cf');
    assert.throws(()=>s.sources.bind('bangumi',{engine:'wikipedia',allowedHosts:['wikipedia.org'],proxy:'cf'},'admin'),(e: unknown)=>status(e)==='invalid_source');
    assert.throws(()=>s.sources.bind('bangumi',{engine:null,allowedHosts:[],proxy:'cf'},'admin'),(e: unknown)=>status(e)==='invalid_source');
    s.sources.create({id:'pxtest',name:'PX 测试',hosts:['px.example.com']},'admin');
    const def={searchUrl:'https://px.example.com/?s={query}',resultsXpath:'//li',urlXpath:'.//a/@href',titleXpath:'.//a',contentXpath:'.//p',shortcut:'pxtest'};
    const px=s.sources.bind('pxtest',{engine:'pxtest',allowedHosts:['px.example.com'],definition:def,proxy:'cf'},'admin');
    assert.equal(px.record.proxy,'cf');assert.equal(px.record.assessment.state,'engine_missing');
    assert.equal(px.changed,true,'proxy toggle voids verification like any binding change');
    assert.equal(s.sources.bind('pxtest',{engine:'pxtest',allowedHosts:['px.example.com'],definition:def,proxy:'cf'},'admin').changed,false);
    assert.equal(s.sources.bind('pxtest',{engine:'pxtest',allowedHosts:['px.example.com'],definition:def,proxy:null},'admin').record.proxy,null);
  }finally{await s.close();}
});

test('the user-visible note is edited with the profile, audited, exported and imported; it never rides on model output',async()=>{
  const s=await sandbox();try{
    const pilot=s.sources.get('nyaa',instance());
    // The admin profile edit only accepts priority/note; name/mediaTypes/forms are catalog seeds (read-only).
    const updated=s.sources.update('nyaa',{priority: pilot.priority, note:'注册登录后可免费下载'},'admin');
    assert.equal(updated.note,'注册登录后可免费下载');
    assert.deepEqual(updated.mediaTypes,pilot.mediaTypes);
    assert.deepEqual(updated.forms,pilot.forms);
    assert.throws(()=>s.sources.update('nyaa',{priority: pilot.priority, mediaTypes:['game']},'admin'),(e: unknown)=>status(e)==='invalid_source');
    assert.throws(()=>s.sources.update('nyaa',{priority: pilot.priority, name:'renamed'},'admin'),(e: unknown)=>status(e)==='invalid_source');
    const audit=s.sources.audit('nyaa');
    assert.equal(JSON.stringify(audit[0]!.after).includes('注册登录后可免费下载'),true);
    assert.throws(()=>s.sources.update('nyaa',{priority: pilot.priority, note:'x'.repeat(121)},'admin'),(e: unknown)=>status(e)==='invalid_source');
    assert.throws(()=>s.sources.update('nyaa',{priority: pilot.priority, note:'bad\nnote'},'admin'),(e: unknown)=>status(e)==='invalid_source');
    const file=s.sources.exportFile();
    assert.equal(file.sources.find(x=>x.id==='nyaa')!.note,'注册登录后可免费下载');
    // Import restores the note onto another record from the same file shape.
    const exported=JSON.parse(JSON.stringify(file));
    const target=exported.sources.find((x: any)=>x.id==='mwmbl');
    target.note='无需登录，直接下载';
    s.sources.importFile(exported,'admin');
    assert.equal(s.sources.get('mwmbl',instance()).note,'无需登录，直接下载');
    assert.equal(s.sources.get('nyaa',instance()).note,'注册登录后可免费下载');
  }finally{await s.close();}
});

test('ratings accept dimensions only, are scored by the server and keep an audit trail of old and new values',async()=>{
  const s=await sandbox();try{
    assert.throws(()=>s.sources.rate('nyaa',{values:{cleanliness:2},evidence:['https://nyaa.si/'],note:'',score:100},'admin'),(e: unknown)=>status(e)==='invalid_source');
    assert.throws(()=>s.sources.rate('nyaa',rating({cleanliness:3}),'admin'),(e: unknown)=>status(e)==='invalid_rating');
    assert.throws(()=>s.sources.rate('nyaa',rating({cleanliness:2},[]),'admin'),(e: unknown)=>status(e)==='invalid_rating','rated dimensions need evidence');
    const saved=s.sources.rate('nyaa',{...rating({cleanliness:2}),reviewer:'someone else',basis:'sample'},'admin');
    assert.equal(saved.reviewer,'admin');assert.equal(saved.basis,'manual');assert.equal(saved.reviewedOn,'2026-12-02');
    const view=s.sources.get('nyaa',instance());
    assert.equal(view.quality.score,60);assert.equal(view.quality.coverage,0.2);assert.equal(view.quality.status,'partial');assert.equal(view.quality.measuredScore,60);
    const [entry]=s.sources.audit('nyaa');assert.equal(entry.action,'rating');assert.equal(entry.before,null);assert.deepEqual((entry.after as {values: unknown}).values,{cleanliness:2,directness:null,accessibility:null,titleClarity:null,linkIntegrity:null});
    // The policy expiry is bounded and applies to stored ratings.
    assert.throws(()=>s.sources.setExpiresAfterDays({expiresAfterDays:2}),(e: unknown)=>status(e)==='invalid_source');
    s.sources.setExpiresAfterDays({expiresAfterDays:7});s.advance(8*86400000);
    assert.equal(s.sources.get('nyaa',instance()).quality.status,'stale','an expired score falls back to neutral until reviewed again');
    assert.equal(s.sources.get('nyaa',instance()).quality.score,50);
    s.sources.rate('nyaa',rating({cleanliness:null},[]),'admin');
    assert.equal(s.sources.rating('nyaa'),null);assert.equal(s.sources.audit('nyaa')[0]!.action,'rating_clear');
    assert.equal(s.sources.get('steam',instance()).quality.score,50);
  }finally{await s.close();}
});

test('drift check compares bindings, recipes, manifest and the instance; a stale recipe version is never treated as verified',async()=>{
  const s=await sandbox();try{
    const unchecked=s.sources.check(null,null);
    assert.equal(unchecked.ok,false);assert.ok(unchecked.issues.some(i=>i.code==='manifest_missing'));assert.ok(unchecked.issues.some(i=>i.code==='instance_unchecked'));
    const manifest=s.sources.manifest();
    const partial=s.sources.check(manifest,instance(ALL.slice(0,4)));
    assert.equal(partial.ok,false);assert.deepEqual(partial.issues.filter(i=>i.code==='engine_missing').map(i=>i.sourceId),['ghxi']);
    assert.equal(s.sources.check(manifest,instance()).ok,true);
    assert.equal(s.sources.check({...manifest,sourceBundleVersion:'stale'},instance()).issues.some(i=>i.code==='manifest_outdated'),true);
    // Corrupt the stored recipe version (content no longer matches): never treated as verified or ready.
    s.store.db.prepare("UPDATE sources SET recipe_version='0000000000000000' WHERE id='nyaa'").run();
    const drifted=s.sources.check(manifest,instance());
    assert.ok(drifted.issues.some(i=>i.code==='recipe_corrupt'&&i.sourceId==='nyaa'));
    assert.equal(s.sources.get('nyaa',instance()).assessment.state,'verification_pending');
    assert.ok(!s.sources.effectiveSources(instance()).some(x=>x.id==='nyaa'));
  }finally{await s.close();}
});

test('three recent failures cool a source down; it returns after the window and after a healthy request',async()=>{
  const s=await sandbox();try{
    for(let i=0;i<3;i++){s.sources.noteOutcome('steam','steam','v','failed');s.advance(1000);}
    assert.equal(s.sources.get('steam',instance()).assessment.state,'cooling_down');
    assert.equal(s.sources.gate('steam',instance()).reason,'cooling_down');
    assert.ok(!s.sources.effectiveSources(instance()).some(x=>x.id==='steam'));
    assert.equal(s.sources.get('steam',instance()).quality.score,50,'cooling never lowers the experience score');
    s.advance(11*60000);
    assert.equal(s.sources.get('steam',instance()).assessment.state,'ready');
    for(let i=0;i<3;i++)s.sources.noteOutcome('steam','steam','v','failed');
    s.sources.noteOutcome('steam','steam','v','observed');
    assert.equal(s.sources.get('steam',instance()).assessment.state,'ready');
    assert.equal(s.sources.health('steam',1)[0]!.outcome,'observed');
  }finally{await s.close();}
});

test('export carries business settings only; import previews without writing, restores them and never enables an unverified source',async()=>{
  const s=await sandbox();try{
    s.sources.rate('nyaa',rating({cleanliness:2}),'admin');s.sources.setEnabled('ghxi',{enabled:false},'admin');
    const file=s.sources.exportFile();
    assert.equal(file.sources.length,162);assert.ok(!JSON.stringify(file).includes(PASSWORD));assert.ok(!('secrets' in file));
    const report=s.sources.importFile(s.sources.exportFile(),'admin',true);
    assert.equal(report.updated.length,162);
    assert.equal(s.sources.get('ghxi',instance()).desiredEnabled,false,'the dry run changed nothing');
    assert.deepEqual(s.sources.rating('nyaa')!.values,{cleanliness:2,directness:null,accessibility:null,titleClarity:null,linkIntegrity:null});
    s.sources.setEnabled('ghxi',{enabled:true},'admin');
    s.sources.importFile(file,'admin');
    assert.equal(s.sources.get('ghxi',instance()).desiredEnabled,false);assert.equal(s.sources.get('ghxi',instance()).assessment.state,'disabled');
    // A file that claims a catalog site is enabled cannot switch it on here.
    const forged=structuredClone(file);forged.sources.find(x=>x.id==='0cili')!.desiredEnabled=true;
    assert.deepEqual(s.sources.importFile(forged,'admin').keptDisabled,['0cili']);assert.equal(s.sources.get('0cili',instance()).desiredEnabled,false);
    assert.throws(()=>s.sources.importFile({format:'other',version:1,sources:[]},'admin'),(e: unknown)=>status(e)==='invalid_import');
    assert.throws(()=>s.sources.importFile({format:'resource-search-agent-sources',version:1,sources:[{id:'nyaa'}]},'admin'),(e: unknown)=>status(e)==='invalid_import');
  }finally{await s.close();}
});

test('the runtime reads the table on every round: a source closed mid-round is not queried and a missing engine is a failure, never an empty result',async()=>{
  const s=await sandbox({checked:false});try{
    const fake=fakeSearxng(ALL,{steam:[{url:'https://store.steampowered.com/app/400',title:'Portal 2'}]});
    const runtime=await runtimeFor(s,fake.fetcher);
    assert.deepEqual(runtime.sources().map(x=>x.id),[],'before the first discovery nothing is executable');
    // Close the second software source right after the first one answered, before the next source is scheduled.
    fake.hook(engine=>{if(engine==='aiya423down')s.sources.setEnabled('ghxi',{enabled:false},'admin');});
    const result=await runtime.run(keyword(['software']),new Budget({totalMs:5000}),silence) as {status: string;reason: string;tasks: {sourceId: string;status: string}[];failures: {sourceId: string;kind: string}[]};
    assert.deepEqual(fake.calls,['aiya423down'],'the closed source received no request');
    assert.deepEqual(result.failures.map(f=>f.sourceId+':'+f.kind),['ghxi:source_disabled']);
    assert.equal(result.status,'unavailable');assert.equal(result.reason,'providers_unavailable');
    assert.deepEqual(s.sources.instance()?.registered,ALL,'discovery is recorded for the admin page');
    assert.deepEqual(runtime.sources().map(x=>x.id).sort(),['down423','mwmbl','nyaa','steam']);
    s.sources.setEnabled('ghxi',{enabled:true},'admin');
    // An engine the instance never registered is reported as such by the probe and excluded from scheduling.
    const missing=await runtimeFor(s,fakeSearxng(ALL.slice(0,4),{}).fetcher,'http://searxng.test/other/');
    const probe=await missing.probe('ghxi','7-Zip') as {status: string;reason: string|null};
    assert.deepEqual([probe.status,probe.reason],['failed','engine_missing']);
    assert.equal(s.sources.get('ghxi',s.sources.instance()).assessment.state,'engine_missing');
    await assert.rejects(missing.run(keyword(['software'],'ghxi'),new Budget({totalMs:5000}),silence),/unknown source/);
    assert.equal(s.sources.health('ghxi')[0]!.outcome,'engine_missing');
    const ok=await runtime.probe('steam','Portal 2') as {status: string;observedCount: number};
    assert.deepEqual([ok.status,ok.observedCount],['verified',1]);
    const empty=await runtime.probe('nyaa','anything') as {status: string;reason: string|null};
    assert.deepEqual([empty.status,empty.reason],['failed','empty_or_partial'],'a normal empty reply never verifies a recipe');
  }finally{await s.close();}
});
