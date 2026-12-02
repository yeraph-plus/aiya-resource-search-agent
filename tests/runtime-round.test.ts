import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/storage.ts';
import { createRuntime } from '../src/runtime.ts';
import { Budget } from '../src/budget.ts';
import { AppError } from '../src/settings.ts';
import type { RoundRequest } from '../src/rounds.ts';

// The real runtime round path (store → model adapter → SearXNG adapter → gate) with fake HTTP only.
const PASSWORD='runtime round test password';
const ALL=['nyaa','steam','mwmbl','aiya423down','aiyaghxi'];
const instance={registered:ALL,version:'fixture',checkedAt:Date.now(),url:'http://searxng.test/'};
const rating=(values: Record<string, number | null>)=>({values:{cleanliness:null,directness:null,accessibility:null,titleClarity:null,linkIntegrity:null,...values},evidence:['https://www.ghxi.com/sample'],note:'抽查'});
const json=(data: unknown)=>new Response(JSON.stringify(data),{status:200,headers:{'content-type':'application/json'}});
const intent={subject:'Frieren',mediaTypes:['anime'],task:'resource',resourceKind:'unspecified',constraints:{season:null,year:null,platform:null,language:null,siteScope:'any',siteIds:[],excludedSiteIds:[],excludedDeliveries:[]},needsClarification:false,claims:[{field:'mediaTypes',userTurn:0,quote:'动漫'}]};
const answers: Record<string, {url: string; title: string}[]> = {
  nyaa:[{url:'https://nyaa.si/?c=1_2&q=Frieren',title:'Frieren'}],
  aiya423down:[{url:'https://www.423down.com/frieren',title:'Frieren'}],
  aiyaghxi:[{url:'https://www.ghxi.com/frieren',title:'Frieren'}],
};
type Round = {status: string;reason?: string;cursor: string|null;results: unknown[];progress:{state: string;remaining: number;total: number;exhausted: boolean;queried: {sourceId: string;status: string}[]};attempted: {sourceId: string;status: string}[]};

test('the real runtime runs rounds in manual-score order, continues through unqueried sources and writes a metadata-only report',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rsa-round-'));
  const store=await openStore({dataDir:dir,env:{ADMIN_INITIAL_PASSWORD:PASSWORD}});
  const searches: string[]=[], extractions: string[]=[];
  // Fake HTTP: SearXNG registration and fixed replies; a model that returns a fixed intent and an empty review.
  const fetcher=(async (input: any,init?: RequestInit)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    if(url.pathname.endsWith('/config')) return json({engines:ALL.map(name=>({name})),version:'fixture'});
    if(url.pathname.endsWith('/search')) {const engine=(url.searchParams.get('engines')??'').split(',')[0]!;searches.push(engine);return json({results:(answers[engine]??[]).map(r=>({url:r.url,title:r.title,content:'',engine})),unresponsive_engines:[]});}
    assert.equal(url.href,'https://api.groq.example/v1/chat/completions','only the configured endpoint is called');
    const body=JSON.parse(init!.body as string) as {messages: {role: string;content: string}[]};
    const review=body.messages.some(m=>m.role==='system'&&m.content.includes('资源候选检查器'));
    if(!review) extractions.push(body.messages.at(-1)!.content);
    return json({model:'fixture-returned',choices:[{message:{content:JSON.stringify(review?{relevantIds:[],expansion:null}:intent)}}],usage:{prompt_tokens:12,completion_tokens:8,total_tokens:20}});
  }) as unknown as typeof fetch;
  let sitesPerRound=2;
  const runtime=await createRuntime({snapshot:()=>({model:{preset:'groq',endpoint:'https://api.groq.example/v1/chat/completions',tokenLimitParam:'max_tokens',key:'FAKE-test-key',model:'fixture-model',jsonMode:'prompt',reasoningEffort:'',maxOutputTokens:1800},search:{base:new URL('http://searxng.test/'),engines:[],language:'auto',timeoutMs:3000},modelTimeoutMs:3000,sitesPerRound}),fetcher,sources:store.sources,cursorSecret:'runtime round test secret 0123456789'});
  const run=async (request: RoundRequest): Promise<Round>=>{const budget=new Budget({totalMs:60000});try{return await runtime.round(request,budget,()=>{}) as Round;}finally{budget.close();}};
  const reportOf=async (roundId: string)=>{const names=(await readdir(new URL('../eval/runs/',import.meta.url))).filter(n=>n.endsWith(`-round-${roundId}.json`));assert.equal(names.length,1,'one metadata report per round');return readFile(new URL('../eval/runs/'+names[0]!,import.meta.url),'utf8');};
  const tag=`t${Date.now().toString(36)}`,id=(n: number)=>`${tag}-${n}`;
  const message=(n: number,content: string,extra: Partial<RoundRequest>={}): RoundRequest=>({roundId:id(n),messages:[{role:'user',content}],...extra});
  try{
    store.sources.recordInstance(instance);
    // Editing a profile withdraws verification, so each edited source is verified again by a real probe round trip.
    for(const id of ['down423','ghxi']) {
      const v=store.sources.get(id,instance) as Record<string, any>;
      // Only the profile fields are accepted; the view carries state, ratings and audit as well.
      const view=Object.fromEntries(['name','mediaTypes','tasks','resourceKinds','deliveries','role','priority'].map(k=>[k,v[k]])) as {mediaTypes: string[]};
      store.sources.update(id,{...view,mediaTypes:[...view.mediaTypes,'anime']},'admin');
      assert.equal((await runtime.probe(id,'Frieren') as {status: string}).status,'verified');
    }
    // Only ghxi carries a manual score; it leads the first batch ahead of the unrated sources.
    store.sources.rate('ghxi',rating({cleanliness:2}),'admin');
    assert.deepEqual(runtime.sources().map(s=>s.id).sort(),['down423','ghxi','mwmbl','nyaa','steam']);
    searches.length=0;

    const first=await run(message(1,'找动漫 Frieren 的资源'));
    assert.deepEqual([...searches].sort(),['aiya423down','aiyaghxi'],'the first round is bounded by sitesPerRound');
    assert.equal(first.status,'partial');assert.equal(first.results.length,2);
    // mwmbl covers every medium, so four sources qualify for an anime resource target.
    assert.deepEqual([first.progress.state,first.progress.total,first.progress.remaining,first.progress.exhausted],['first',4,2,false]);
    assert.ok(first.cursor);assert.equal(extractions.length,1);
    const firstReport=JSON.parse(await reportOf(id(1))) as {modelCalls: unknown[];sources: {sourceId: string}[]};
    assert.deepEqual([firstReport.modelCalls.length,[...firstReport.sources.map(s=>s.sourceId)].sort()],[2,['down423','ghxi']],'one extraction, one optional review, and the report lists this round only');

    searches.length=0;
    const second=await run(message(2,'继续',{cursor:first.cursor!}));
    assert.deepEqual([...searches].sort(),['mwmbl','nyaa'],'"继续" queries only the sources not asked before');
    assert.deepEqual([second.progress.state,second.progress.remaining,second.progress.exhausted],['continued',0,true]);
    assert.equal(second.results.length,1,'earlier cards stay in the browser; a round shows its own batch');
    assert.equal(extractions.length,1,'a pure continuation costs no intent extraction');

    searches.length=0;
    const third=await run(message(3,'继续',{cursor:second.cursor!}));
    assert.deepEqual([third.status,third.reason],['no_search','all_sources_queried']);
    assert.equal(searches.length,0);assert.equal(extractions.length,1);

    // A token not signed by this server is refused before anything runs.
    assert.equal(runtime.verifyCursor?.('forged.token'),false);
    assert.ok(runtime.verifyCursor?.(second.cursor!));
    await assert.rejects(run(message(4,'继续',{cursor:'forged.token'})),(e: unknown)=>e instanceof AppError&&e.code==='invalid_cursor');

    const text=await reportOf(id(2));
    assert.ok(!text.includes('Frieren')&&!text.includes('找动漫'),'the report keeps no query text or result body');
    const meta=JSON.parse(text) as {kind: string;privacy: string;sources: {sourceId: string}[];modelCalls: unknown[]};
    assert.deepEqual([meta.kind,meta.privacy,[...meta.sources.map(s=>s.sourceId)].sort()],['live_local_round','metadata_only',['mwmbl','nyaa']]);
  }finally{
    // The reports this test produced stay out of the ignored run directory.
    for(const name of (await readdir(new URL('../eval/runs/',import.meta.url))).filter(n=>n.includes(`-round-${tag}-`))) await rm(new URL('../eval/runs/'+name,import.meta.url),{force:true});
    store.close();await rm(dir,{recursive:true,force:true});
  }
});
