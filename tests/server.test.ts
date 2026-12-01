import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createApp } from '../src/server.ts';
import type { Budget } from '../src/budget.ts';
const request={mode:'keyword',messages:[{role:'user',content:'Blender'}],task:'official',mediaType:'software'};
async function fixture(run: any = async (_: any,_b: Budget,emit: any) => {emit({stage:'searching',message:'fixture'});return {status:'partial',results:[]};}) {
 const app=createApp({sources:[],status:()=>({localOnly:true,modelConfigured:false,sources:[]}),run},{staticDir:null});app.listen(0,'127.0.0.1');await once(app,'listening');const a=app.address() as any;
 return {base:`http://127.0.0.1:${a.port}`,app,close:async()=>{app.closeAllConnections();await new Promise<void>(resolve=>app.close(()=>resolve()));}};
}
const post=(base: string,body: unknown = request,extra: RequestInit = {})=>fetch(base+'/api/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),...extra});
test('local search API streams stages and final result; status has no external dependency and pages need a frontend build',async()=>{
 const f=await fixture();try{const r=await post(f.base);assert.equal(r.status,200);assert.ok(r.headers.get('content-type')?.includes('text/event-stream'));const text=await r.text();assert.ok(text.includes('event: progress'));assert.ok(text.includes('event: result'));const html=await fetch(f.base);assert.equal(html.status,404);assert.ok(html.headers.get('content-security-policy')?.includes("script-src 'self'"));assert.equal((await fetch(f.base+'/api/status')).status,200);}finally{await f.close();}
});
test('cross-origin and rebinding Host requests are rejected before any model or search activity',async()=>{
 let calls=0;const f=await fixture(async()=>{calls++;return {};});try{assert.equal((await post(f.base,request,{headers:{'content-type':'application/json',origin:'https://evil.example'}})).status,403);const hostStatus=await new Promise<number>((resolve,reject)=>{const req=httpRequest(f.base+'/api/status',{headers:{host:'evil.example'}},res=>{res.resume();resolve(res.statusCode!);});req.on('error',reject);req.end();});assert.equal(hostStatus,403);assert.equal(calls,0);}finally{await f.close();}
});
test('invalid requests, unknown sources and oversized bodies do not enter the workflow',async()=>{
 let calls=0;const f=await fixture(async()=>{calls++;return {};});try{assert.equal((await post(f.base,{...request,sourceId:'invented'})).status,400);assert.equal((await post(f.base,request,{headers:{'content-type':'text/plain'}})).status,415);assert.equal((await post(f.base,{...request,messages:[{role:'user',content:'x'.repeat(61000)}]})).status,413);assert.equal(calls,0);}finally{await f.close();}
});
test('single active local request is enforced and released after completion',async()=>{
 let release=()=>{};const waiting=new Promise<void>(resolve=>{release=resolve;});const f=await fixture(async()=>{await waiting;return {};});try{const first=await post(f.base);assert.equal((await post(f.base)).status,409);release();await first.text();assert.equal((await post(f.base)).status,200);}finally{release();await f.close();}
});
test('disconnecting the browser propagates cancellation to the actual workflow budget',async()=>{
 let cancelled=()=>{};const seen=new Promise<void>(resolve=>{cancelled=resolve;});const f=await fixture(async (_:any,b:Budget)=>new Promise(resolve=>b.signal.addEventListener('abort',()=>{cancelled();resolve({});},{once:true})));
 const abort=new AbortController();let guard: ReturnType<typeof setTimeout> | undefined;
 try{const r=await post(f.base,request,{signal:abort.signal});assert.equal(r.status,200);abort.abort();await Promise.race([seen,new Promise((_,reject)=>{guard=setTimeout(()=>reject(new Error('workflow was not cancelled')),1000);})]);}finally{clearTimeout(guard);await f.close();}
});
