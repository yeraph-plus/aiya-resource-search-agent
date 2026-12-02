import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createApp } from '../src/server.ts';
import { CursorCodec } from '../src/cursor.ts';
import type { Budget } from '../src/budget.ts';
import type { RoundRequest } from '../src/rounds.ts';
import type { EventSink } from '../src/agent.ts';
const request: RoundRequest={roundId:'round-00000001',messages:[{role:'user',content:'Blender'}],task:'official',mediaType:'software'};
const cursors=new CursorCodec('server test cursor secret');
async function fixture(round: any = async (_: any,_b: Budget,emit: EventSink) => {emit({stage:'searching',message:'fixture'});return {status:'partial',results:[]};}) {
 const app=createApp({sources:[],readiness:()=>({model:true,search:true}),round,verifyCursor:t=>{const d=cursors.decode(t);return d.ok||d.reason!=='bad_signature';}},{staticDir:null});app.listen(0,'127.0.0.1');await once(app,'listening');const a=app.address() as any;
 return {base:`http://127.0.0.1:${a.port}`,app,close:async()=>{app.closeAllConnections();await new Promise<void>(resolve=>app.close(()=>resolve()));}};
}
const post=(base: string,body: unknown = request,extra: RequestInit = {})=>fetch(base+'/api/chat/rounds',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),...extra});
const read=async (response: Response) => {const text=await response.text();const block=text.split('\n\n').find(b=>b.startsWith('event: result\n'));return {text,result:JSON.parse(block!.split('\n').find(l=>l.startsWith('data: '))!.slice(6))};};
test('chat rounds stream stages and the final result; the legacy search and status routes are gone and pages need a frontend build',async()=>{
 const f=await fixture();try{const r=await post(f.base);assert.equal(r.status,200);assert.ok(r.headers.get('content-type')?.includes('text/event-stream'));const {text}=await read(r);assert.ok(text.includes('event: progress'));assert.equal((await fetch(f.base)).status,404);assert.ok((await fetch(f.base)).headers.get('content-security-policy')?.includes("script-src 'self'"));assert.equal((await fetch(f.base+'/api/search',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,404);assert.equal((await fetch(f.base+'/api/status')).status,404);}finally{await f.close();}
});
test('liveness always answers and readiness distinguishes ready from needs_config without leaking configuration',async()=>{
 const f=await fixture();try{
  const live=await fetch(f.base+'/health/live');assert.equal(live.status,200);assert.deepEqual(await live.json(),{status:'live'});
  const ready=await fetch(f.base+'/health/ready');assert.equal(ready.status,200);assert.deepEqual(await ready.json(),{status:'ready',model:true,search:true});
 }finally{await f.close();}
 const app=createApp({sources:[],readiness:()=>({model:false,search:false}),round:async()=>({})},{staticDir:null});app.listen(0,'127.0.0.1');await once(app,'listening');
 try{const a=app.address() as any;const r=await fetch(`http://127.0.0.1:${a.port}/health/ready`);assert.equal(r.status,503);assert.deepEqual(await r.json(),{status:'needs_config',model:false,search:false});}
 finally{app.closeAllConnections();await new Promise<void>(resolve=>app.close(()=>resolve()));}
});
test('cross-origin and rebinding Host requests are rejected before any model or search activity',async()=>{
 let calls=0;const f=await fixture(async()=>{calls++;return {};});try{assert.equal((await post(f.base,request,{headers:{'content-type':'application/json',origin:'https://evil.example'}})).status,403);const hostStatus=await new Promise<number>((resolve,reject)=>{const req=httpRequest(f.base+'/health/live',{headers:{host:'evil.example'}},res=>{res.resume();resolve(res.statusCode!);});req.on('error',reject);req.end();});assert.equal(hostStatus,403);assert.equal(calls,0);}finally{await f.close();}
});
test('invalid rounds, source switches, forged cursors and oversized bodies do not enter the workflow',async()=>{
 let calls=0;const f=await fixture(async()=>{calls++;return {};});try{
  assert.equal((await post(f.base,{...request,sourceId:'invented'})).status,400);
  assert.equal((await post(f.base,{...request,mode:'keyword'})).status,400);
  assert.equal((await post(f.base,{...request,roundId:'x'})).status,400);
  const forged=await post(f.base,{...request,cursor:'eyJ2IjoxfQ.forged'});assert.equal(forged.status,400);assert.equal((await forged.json() as {error: string}).error,'invalid_cursor');
  assert.equal((await post(f.base,request,{headers:{'content-type':'text/plain'}})).status,415);
  assert.equal((await post(f.base,{...request,messages:[{role:'user',content:'x'.repeat(61000)}]})).status,413);
  assert.equal(calls,0);}finally{await f.close();}
});
test('a single active round is enforced and released after completion',async()=>{
 let release=()=>{};const waiting=new Promise<void>(resolve=>{release=resolve;});const f=await fixture(async()=>{await waiting;return {};});try{const first=post(f.base);assert.equal((await post(f.base,{...request,roundId:'round-00000002'})).status,409);release();await (await first).text();assert.equal((await post(f.base,{...request,roundId:'round-00000003'})).status,200);}finally{release();await f.close();}
});
test('disconnecting the browser propagates cancellation to the actual workflow budget',async()=>{
 let cancelled=()=>{};const seen=new Promise<void>(resolve=>{cancelled=resolve;});const f=await fixture(async (_:any,b:Budget)=>new Promise(resolve=>b.signal.addEventListener('abort',()=>{cancelled();resolve({});},{once:true})));
 const abort=new AbortController();let guard: ReturnType<typeof setTimeout> | undefined;
 try{const r=await post(f.base,request,{signal:abort.signal});assert.equal(r.status,200);abort.abort();await Promise.race([seen,new Promise((_,reject)=>{guard=setTimeout(()=>reject(new Error('workflow was not cancelled')),1000);})]);}finally{clearTimeout(guard);await f.close();}
});
test('the same roundId with the same content replays the stored result; the same id with other content is refused',async()=>{
 let calls=0;const f=await fixture(async(_r: unknown,_b: Budget,_e: EventSink)=>{calls++;return {roundId:'round-00000001',status:'partial',results:[{title:'Blender',url:'https://www.blender.org/',sourceId:'x'}],progress:{state:'first'}};});try{
  const first=await read(await post(f.base));assert.equal(calls,1);
  const second=await read(await post(f.base));assert.equal(calls,1,'a double click must not query upstream again');assert.ok(second.text.includes('"stage":"replay"'));assert.deepEqual(second.result,first.result);
  const other=await post(f.base,{...request,messages:[{role:'user',content:'Other'}]});assert.equal(other.status,409);assert.equal((await other.json() as {error: string}).error,'round_id_reused');assert.equal(calls,1);
  const fresh=await read(await post(f.base,{...request,roundId:'round-00000002'}));assert.equal(calls,2);}finally{await f.close();}
});
