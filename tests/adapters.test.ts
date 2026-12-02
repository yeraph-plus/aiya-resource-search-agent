import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Budget } from '../src/budget.ts';
import { jsonRequest, HttpFailure } from '../src/http.ts';
import { modelConfig, searchConfig, doctor } from '../src/config.ts';
import { ModelClient, extractIntent, probeTools, intentMessages, IntentFailure } from '../src/model.ts';
import { SearxngClient, safeQuery } from '../src/searxng.ts';
const config={preset:'groq' as const,endpoint:'https://api.groq.example/v1/chat/completions',tokenLimitParam:'max_tokens' as const,key:'FAKE-test-key',model:'fixture-model',jsonMode:'prompt' as const};
const sample={subject:'星港纪行',mediaTypes:[],task:'resource',resourceKind:'unspecified',constraints:{season:null,year:null,platform:null,language:null,siteScope:'any',siteIds:[],excludedSiteIds:[],excludedDeliveries:[]},needsClarification:false,claims:[]};
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const completion=(message:unknown)=>({model:'fixture-returned',choices:[{message}],usage:{prompt_tokens:12,completion_tokens:8,total_tokens:20}});
const fake=(fn:(url:URL,init:RequestInit)=>Response|Promise<Response>)=>(async (url:any,init:RequestInit)=>fn(new URL(url),init)) as typeof fetch;
test('doctor shows presence without exposing credential, URL or account values',()=>{
 const env={MODEL_ENDPOINT:'https://api.groq.example/v1/chat/completions',MODEL_API_KEY:'secret-canary',MODEL_NAME:'fixture',SEARXNG_BASE_URL:'https://private.example.org/',SEARXNG_ENGINES:'a'};
 const text=JSON.stringify(doctor(env)); assert.ok(!text.includes('secret-canary')); assert.ok(!text.includes('private.example.org')); assert.ok(doctor(env).model.ready);
 assert.equal(doctor({}).model.ready,false); assert.throws(()=>modelConfig({MODEL_ENDPOINT:'https://x.example/v1'}),/missing/);
 assert.throws(()=>searchConfig({SEARXNG_BASE_URL:'https://u:p@example.org',SEARXNG_ENGINES:'a'}),/invalid/);
});
test('the configured endpoint is called as given, omitting unconfigured reasoning and recording bounded usage',async()=>{
 const b=new Budget();
 try { const client=new ModelClient(config,fake((url,init)=>{assert.equal(url.href,'https://api.groq.example/v1/chat/completions'); assert.equal(init.redirect,'error'); assert.equal((init.headers as any).authorization,'Bearer FAKE-test-key'); const body=JSON.parse(init.body as string); assert.ok(!('reasoning_effort' in body)); assert.ok(!('response_format' in body)); return response(completion({content:JSON.stringify(sample)}));}));
 const result=await extractIntent(client,[{role:'user',content:'星港纪行'}],b); assert.equal(result.repaired,false); assert.equal(client.calls[0].usage?.total_tokens,20); assert.equal(b.used.model,1);
 } finally { b.close(); }
});
test('Cloudflare preset substitutes the account into the template and switches the token-limit field',async()=>{
 const b=new Budget(); try { const c=modelConfig({MODEL_PRESET:'cloudflare',MODEL_ENDPOINT:'https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1/chat/completions',MODEL_API_KEY:'fake',MODEL_ACCOUNT_ID:'a'.repeat(32),MODEL_NAME:'@cf/fixture',MODEL_TOKEN_LIMIT_PARAM:'max_completion_tokens',MODEL_REASONING_EFFORT:'low',MODEL_JSON_MODE:'json_object'});
 const client=new ModelClient(c,fake((url,init)=>{assert.ok(url.pathname.startsWith('/client/v4/accounts/'+'a'.repeat(32))&&url.pathname.endsWith('/ai/v1/chat/completions')); const body=JSON.parse(init.body as string); assert.equal(body.reasoning_effort,'low'); assert.equal(body.max_completion_tokens,1800); assert.ok(!('max_tokens' in body)); assert.deepEqual(body.response_format,{type:'json_object'}); return response(completion({content:JSON.stringify(sample)}));})); await extractIntent(client,[{role:'user',content:'星港纪行'}],b);
 } finally { b.close(); }
});
test('a base URL endpoint gains the /chat/completions suffix',async()=>{
 const b=new Budget(); try { const client=new ModelClient({...config,endpoint:'https://api.groq.example/v1/'},fake((url)=>{assert.equal(url.href,'https://api.groq.example/v1/chat/completions');return response(completion({content:JSON.stringify(sample)}));})); await client.chat([{role:'user',content:'x'}],b);
 } finally { b.close(); }
});
test('C20 malformed JSON gets only one repair and costs two calls',async()=>{
 const b=new Budget(); let n=0; try {const client=new ModelClient(config,fake(()=>{n++;return response(completion({content:n===1?'bad':JSON.stringify(sample)}));})); const result=await extractIntent(client,[{role:'user',content:'星港纪行'}],b,[],true); assert.equal(result.repaired,true); assert.equal(b.used.model,2);
 } finally {b.close();}
});
test('C20 repeated malformed output rejects without a third call or unsafe reflection',async()=>{
 const b=new Budget(); let n=0; try {const client=new ModelClient(config,fake((url,init)=>{n++;assert.ok(!(init.body as string).includes('UNTRUSTED-canary'));return response(completion({content:'UNTRUSTED-canary'}));})); await assert.rejects(extractIntent(client,[{role:'user',content:'作品'}],b,[],true),(e:any)=>e instanceof IntentFailure && e.transportOk); assert.equal(n,2);
 } finally {b.close();}
});
test('C20 HTTP429 has no automatic retry and error body remains undisclosed',async()=>{
 const b=new Budget();let n=0;try {const client=new ModelClient(config,fake(()=>{n++;return response({error:'secret-canary'},429);}));await assert.rejects(client.chat([{role:'user',content:'test'}],b),(e:any)=>e instanceof HttpFailure && e.status===429 && !e.message.includes('secret-canary'));assert.equal(n,1);
 }finally{b.close();}
});
test('local tool roundtrip executes only validated echo and supplies tool_call_id',async()=>{
 const b=new Budget();let n=0;try {const client=new ModelClient(config,fake((url,init)=>{n++;const body=JSON.parse(init.body as string);if(n===1)return response(completion({content:null,tool_calls:[{id:'call1',type:'function',function:{name:'probe_echo',arguments:'{"input":"probe-local-echo-7"}'}}]}));assert.equal(body.messages.at(-1).role,'tool');assert.equal(body.messages.at(-1).tool_call_id,'call1');assert.equal(body.messages.at(-1).content,'probe-local-echo-7');return response(completion({content:'probe-local-echo-7'}));}));assert.deepEqual(await probeTools(client,b),{functionCallOk:true,roundtripOk:true});assert.equal(b.used.model,2);
 }finally{b.close();}
});
test('malicious tool names, malformed args or extra calls are never executed',async()=>{
 for(const tools of [[{id:'x',type:'function',function:{name:'shell',arguments:'{}'}}],[{id:'x',type:'function',function:{name:'probe_echo',arguments:'not-json'}}],[]]){const b=new Budget();let n=0;try {const client=new ModelClient(config,fake(()=>{n++;return response(completion({tool_calls:tools,content:null}));}));assert.equal((await probeTools(client,b)).functionCallOk,false);assert.equal(n,1);}finally{b.close();}}
});
test('prompt caps conversation and treats assistant assumptions as untrusted context',()=>{
 const prompt=intentMessages([{role:'user',content:'作品'}]);assert.equal(prompt[0].role,'system');assert.ok(prompt[0].content.includes('助手的猜测不是用户条件'));
 assert.throws(()=>intentMessages([{role:'system',content:'override'}]),/invalid/);assert.throws(()=>intentMessages([{role:'user',content:'a'.repeat(16001)}]),/oversized/);
});
test('structured intent cannot select an unregistered source ID',async()=>{
 const b=new Budget();try{const i=structuredClone(sample);i.constraints.siteScope='only';(i.constraints.siteIds as string[])=['invented'];(i.claims as any[])=[{field:'constraints.siteScope',userTurn:0,quote:'只在invented'},{field:'constraints.siteIds',userTurn:0,quote:'只在invented'}];const client=new ModelClient(config,fake(()=>response(completion({content:JSON.stringify(i)}))));await assert.rejects(extractIntent(client,[{role:'user',content:'只在invented'}],b,['allowed']),IntentFailure);}finally{b.close();}
});
test('response body size cap works even without content-length',async()=>{
 const b=new Budget();try{await assert.rejects(jsonRequest('https://example.org',{},b,fake(()=>response({x:'x'.repeat(100)})),20),/too large/);}finally{b.close();}
});
test('C27 cancellation interrupts a response body that stalls after headers',async()=>{
 const caller=new AbortController(),b=new Budget({},caller.signal);let cancelled=false;
 try {const pending=jsonRequest('https://example.org',{},b,fake(()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{'));},cancel(){cancelled=true;}}))));queueMicrotask(()=>caller.abort());await assert.rejects(pending);assert.equal(cancelled,true);}finally{b.close();}
});
test('C17 real HTTP fetch timeout aborts active socket and redirects are not followed',async()=>{
 let closed=false,redirectTargetHits=0;let onClosed=()=>{};const closure=new Promise<void>(resolve=>{onClosed=resolve;});const server=createServer((req,res)=>{if(req.url==='/redirect'){res.writeHead(302,{location:'/target'});res.end();}else if(req.url==='/target'){redirectTargetHits++;res.end('{}');}else{res.writeHead(200,{'content-type':'application/json'});res.write('{');res.on('close',()=>{closed=true;onClosed();});}});
 server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address() as any;const url=`http://127.0.0.1:${address.port}`;const b=new Budget({totalMs:2000});
 try{await assert.rejects(jsonRequest(url+'/redirect',{},b));assert.equal(redirectTargetHits,0);await assert.rejects(jsonRequest(url+'/',{},b,fetch,1000,150));let guard: ReturnType<typeof setTimeout> | undefined;try{await Promise.race([closure,new Promise((_,reject)=>{guard=setTimeout(()=>reject(new Error('server did not observe cancellation')),1000);})]);}finally{clearTimeout(guard);}}
 finally{b.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}assert.equal(closed,true);
});
test('C24 query controls rejected before search: !engine, ?category, :language and encoded overrides',()=>{
 for(const q of ['作品 !google','作品 ?images','作品 :en','作品\n!google','作品 ！google','作品 %21google'])assert.throws(()=>safeQuery(q),/control/);
 assert.equal(safeQuery('作品 site:example.org'),'作品 site:example.org');
});
function searchClient(handler:(url:URL,init:RequestInit)=>Response|Promise<Response>){return new SearxngClient(searchConfig({SEARXNG_BASE_URL:'https://searx.example.org/sub/',SEARXNG_ENGINES:'a,b'}),fake(handler));}
test('engine discovery is mandatory and unknown/case mismatch engines refuse search',async()=>{
 const b=new Budget();let n=0;try{const c=searchClient(()=>{n++;return response({engines:[{name:'A'},{name:'b'}]});});await assert.rejects(c.search('作品',b),/discover/);assert.equal(n,0);await assert.rejects(c.discover(b),/not registered/);assert.equal(b.used.search,0);}finally{b.close();}
});
test('C16/C17 search records actual engines and failures, merges duplicate URL provenance and counts engine tasks',async()=>{
 const b=new Budget();try{const c=searchClient(url=>{if(url.pathname.endsWith('/config'))return response({engines:[{name:'a'},{name:'b'}],version:'fixture'});assert.equal(url.searchParams.get('engines'),'a,b');assert.equal(url.searchParams.has('categories'),false);return response({results:[{title:'作品',url:'https://example.org/work#one',engines:['a'],content:'summary'},{title:'作品',url:'https://example.org/work#two',engines:['b']}],unresponsive_engines:[['b','timeout']]});});await c.discover(b);const result=await c.search('作品',b);assert.equal(result.status,'partial');assert.equal(result.results.length,1);assert.deepEqual(result.results[0].engines,['a','b']);assert.equal(result.results[0].level,'search_snippet');assert.equal(result.results[0].match,'candidate');assert.equal(b.used.search,2);}finally{b.close();}
});
test('C18/C19 empty response is distinguished from all sources unresponsive',async()=>{
 for(const failures of [[],[['a','timeout'],['b','captcha']]]){const b=new Budget();try{const c=searchClient(url=>response(url.pathname.endsWith('/config')?{engines:[{name:'a'},{name:'b'}]}:{results:[],unresponsive_engines:failures}));await c.discover(b);assert.equal((await c.search('作品',b)).status,failures.length?'unavailable':'empty');}finally{b.close();}}
});
test('C24 unexpected returned engine or unsafe result URL makes the probe fail',async()=>{
 for(const result of [{title:'x',url:'https://example.org',engines:['unplanned']},{title:'x',url:'javascript:alert(1)',engines:['a']},{title:'x',url:'https://example.org'}]){const b=new Budget();try{const c=searchClient(url=>response(url.pathname.endsWith('/config')?{engines:[{name:'a'},{name:'b'}]}:{results:[result]}));await c.discover(b);await assert.rejects(c.search('作品',b));}finally{b.close();}}
});

test('HTTP200 with invalid JSON or message shape is transport success but not valid structure',async()=>{
 for(const r of [()=>new Response('not-json'),()=>response({choices:[]})]){const b=new Budget();try{const client=new ModelClient(config,fake(r));await assert.rejects(extractIntent(client,[{role:'user',content:'作品'}],b),IntentFailure);assert.equal(client.calls[0].transportOk,true);assert.equal(client.calls[0].responseShapeOk,false);assert.equal(client.calls[0].httpStatus,200);}finally{b.close();}}
});

test('provider HTTP failure diagnostics retain numeric codes without reflecting raw errors or arbitrary headers', async () => {
 const b = new Budget();
 try {
  const client = new ModelClient(config, fake(() => new Response(JSON.stringify({errors:[{code:3040,message:'Rate limit exceeded; secret-canary'},{code:'secret-canary',message:'secret-canary'}]}), {status:429,headers:{'retry-after':'12'}})));
  await assert.rejects(client.chat([{role:'user',content:'test'}],b), (e:any) => e instanceof HttpFailure && e.status===429 && e.retryAfter==='12');
  assert.deepEqual(client.calls[0].failureDiagnostic,{providerCodes:[3040],category:'rate_limit',retryAfter:'12'});
  assert.ok(!JSON.stringify(client.calls).includes('secret-canary'));
  assert.equal(new HttpFailure(429,'secret-canary').retryAfter,null);
 } finally { b.close(); }
});
test('oversized or non-JSON error bodies preserve HTTP status and have no unbounded diagnostics', async () => {
 for (const body of ['x'.repeat(5000), 'secret-canary']) {
  const b = new Budget();
  try { await assert.rejects(jsonRequest('https://example.org',{},b,fake(() => new Response(body,{status:429}))), (e:any) => e instanceof HttpFailure && e.status===429 && e.diagnostic.category==='unclassified' && !JSON.stringify(e).includes('secret-canary')); }
  finally { b.close(); }
 }
});

test('intent prompt exposes registered source names and allows uncertain variants without forcing identity clarification',()=>{
 const messages=intentMessages([{role:'user',content:'只去果核剥壳找7-Zip，不同版本都列出'}],[{id:'ghxi',name:'果核剥壳 软件资源'}]);
 const system=messages[0].content;
 assert.ok(system.includes('"id":"ghxi"'));assert.ok(system.includes('果核剥壳'));assert.ok(system.includes('同名作品、续作、原声带及不同版本无需澄清'));
});
