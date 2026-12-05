import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.ts';
import { openStore } from '../src/storage.ts';

const PASSWORD='server test password';
async function listen(options: Parameters<typeof createApp>[1], readiness: {model: boolean;search: boolean} = {model:false,search:false}) {
  let calls=0;
  const app=createApp({sources:[],readiness:()=>readiness,round:async()=>{calls++;return {};}},options);
  app.listen(0,'127.0.0.1');await once(app,'listening');const a=app.address() as any;
  return {base:`http://127.0.0.1:${a.port}`,calls:()=>calls,close:async()=>{app.closeAllConnections();await new Promise<void>(resolve=>app.close(()=>resolve()));}};
}
const searchBody={roundId:'round-00000001',messages:[{role:'user',content:'Blender'}]};

test('admin session, settings, CSRF and health endpoints are enforced by the server',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rsa-http-'));const store=await openStore({dataDir:dir,env:{ADMIN_INITIAL_PASSWORD:PASSWORD}});
  const f=await listen({store,staticDir:null});
  const call=(path: string,init: RequestInit = {})=>fetch(f.base+path,{...init,headers:{'content-type':'application/json',...(init.headers as Record<string,string>|undefined)}});
  try{
    assert.equal((await fetch(f.base+'/health/live')).status,200);
    const ready=await fetch(f.base+'/health/ready');assert.equal(ready.status,503);assert.deepEqual(await ready.json(),{status:'needs_config',model:false,search:false});
    const boot=await (await fetch(f.base+'/api/bootstrap')).json() as Record<string, unknown>;
    assert.equal(boot.access,'admin');assert.ok(!JSON.stringify(boot).includes(PASSWORD));assert.ok(!('secrets'in boot));
    assert.equal((await fetch(f.base+'/api/admin/settings')).status,401);
    assert.equal((await call('/api/admin/session',{method:'POST',body:JSON.stringify({username:'admin',password:'wrong password'})})).status,401);
    assert.equal((await call('/api/admin/session',{method:'POST',body:'{bad'})).status,400);
    const login=await call('/api/admin/session',{method:'POST',body:JSON.stringify({username:'admin',password:PASSWORD})});assert.equal(login.status,200);
    const setCookie=login.headers.get('set-cookie')!;const cookie=setCookie.split(';')[0];
    assert.ok(setCookie.includes('HttpOnly')&&setCookie.includes('SameSite=Strict')&&setCookie.includes('Path=/'));assert.ok(!setCookie.includes('Secure'));
    const {csrfToken}=await login.json() as {csrfToken:string};assert.ok(csrfToken);
    assert.equal((await call('/api/admin/settings',{headers:{cookie}})).status,200);
    // Visitors cannot search while access=admin; the admin still needs a configured service.
    assert.equal((await call('/api/chat/rounds',{method:'POST',body:JSON.stringify(searchBody)})).status,403);
    assert.equal((await call('/api/chat/rounds',{method:'POST',headers:{cookie},body:JSON.stringify(searchBody)})).status,503);
    assert.equal(f.calls(),0);
    const view=await (await call('/api/admin/settings',{headers:{cookie}})).json() as {version:number;settings:any};
    assert.ok(!JSON.stringify(view).includes(PASSWORD));
    const put=(body: unknown,headers: Record<string,string>={})=>call('/api/admin/settings',{method:'PUT',headers:{cookie,...headers},body:JSON.stringify(body)});
    assert.equal((await put({expectedVersion:view.version,settings:view.settings,secrets:{}})).status,403);
    assert.equal((await put({expectedVersion:view.version,settings:{...view.settings,siteName:'新站名'},secrets:{}},{'x-csrf-token':'forged'})).status,403);
    assert.equal((await put({expectedVersion:view.version,settings:{...view.settings,siteName:'新站名'},secrets:{}},{'x-csrf-token':csrfToken})).status,200);
    assert.equal((await put({expectedVersion:view.version,settings:view.settings,secrets:{}},{'x-csrf-token':csrfToken})).status,409);
    assert.equal(store.view().settings.siteName,'新站名');
    assert.equal((await (await fetch(f.base+'/api/bootstrap')).json() as {siteName:string}).siteName,'新站名');
    // Changing the account rotates the session cookie; the old cookie stops working.
    const account=await call('/api/admin/account',{method:'PUT',headers:{cookie,'x-csrf-token':csrfToken},body:JSON.stringify({username:'root',currentPassword:PASSWORD,newPassword:'a newer long password'})});
    assert.equal(account.status,200);
    assert.equal((await call('/api/admin/settings',{headers:{cookie}})).status,401);
    const fresh=account.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await call('/api/admin/settings',{headers:{cookie:fresh}})).status,200);
    assert.equal((await call('/api/admin/session',{method:'DELETE',headers:{cookie:fresh}})).status,403);
    const newCsrf=await (await call('/api/admin/session',{headers:{cookie:fresh}})).json() as {csrfToken:string};
    assert.equal((await call('/api/admin/session',{method:'DELETE',headers:{cookie:fresh,'x-csrf-token':newCsrf.csrfToken}})).status,204);
    assert.equal((await call('/api/admin/settings',{headers:{cookie:fresh}})).status,401);
    assert.equal((await call('/api/admin/session',{method:'POST',body:JSON.stringify({username:'root',password:'a newer long password'})})).status,200);
  }finally{await f.close();store.close();await rm(dir,{recursive:true,force:true});}
});

test('a configured public instance accepts search; HTTPS origins get Secure cookies and the public host is accepted',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rsa-public-'));const store=await openStore({dataDir:dir,env:{ADMIN_INITIAL_PASSWORD:PASSWORD}});
  store.save({expectedVersion:1,settings:{...store.view().settings,access:'public'},secrets:{}});
  const f=await listen({store,staticDir:null,publicOrigin:'https://search.example.com'},{model:true,search:true});
  try{
    const origin=await fetch(f.base+'/api/chat/rounds',{method:'POST',headers:{'content-type':'application/json',origin:'https://search.example.com'},body:JSON.stringify(searchBody)});
    assert.equal(origin.status,200);assert.equal(f.calls(),1);
    assert.equal((await fetch(f.base+'/api/chat/rounds',{method:'POST',headers:{'content-type':'application/json',origin:'https://evil.example'},body:JSON.stringify(searchBody)})).status,403);
    // The bootstrap lists only labels that an enabled source can serve, plus the configured batch size.
    const boot=await (await fetch(f.base+'/api/bootstrap')).json() as {sitesPerRound: number;labels: {mediaTypes: string[];forms: string[]}};
    assert.equal(boot.sitesPerRound,3);assert.deepEqual(boot.labels,{mediaTypes:[],forms:[]});
    const login=await fetch(f.base+'/api/admin/session',{method:'POST',headers:{'content-type':'application/json',host:'search.example.com'},body:JSON.stringify({username:'admin',password:PASSWORD})});
    assert.equal(login.status,200);assert.ok(login.headers.get('set-cookie')!.includes('Secure'));
    const ready=await fetch(f.base+'/health/ready');assert.equal(ready.status,200);
  }finally{await f.close();store.close();await rm(dir,{recursive:true,force:true});}
});

test('static files come only from web/dist; missing builds and traversal are not served',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rsa-static-'));const dist=join(dir,'dist');await mkdir(join(dist,'assets'),{recursive:true});
  await writeFile(join(dist,'index.html'),'<!doctype html><html lang="zh-CN"></html>');
  await mkdir(join(dist,'admin'));await writeFile(join(dist,'admin/index.html'),'<!doctype html><html lang="zh-CN"></html>');
  await writeFile(join(dist,'assets','a.js'),'x');await writeFile(join(dir,'secret.txt'),'s');
  const f=await listen({staticDir:dist},{model:true,search:true});
  try{
    const html=await fetch(f.base);assert.equal(html.status,200);assert.equal(html.headers.get('cache-control'),'no-store');assert.ok((await html.text()).includes('lang="zh-CN"'));
    const redirect=await fetch(f.base+'/admin',{redirect:'manual'});assert.equal(redirect.status,308);assert.equal(redirect.headers.get('location'),'/admin/');
    assert.equal((await fetch(f.base+'/admin/')).status,200);
    const js=await fetch(f.base+'/assets/a.js');assert.equal(js.status,200);assert.ok(js.headers.get('cache-control')?.includes('immutable'));assert.ok(js.headers.get('content-type')?.includes('javascript'));
    assert.equal((await fetch(f.base+'/assets/../secret.txt')).status,404);
    const encoded=await new Promise<number>((resolve,reject)=>{const req=httpRequest(f.base+'/assets/..%2F..%2Fsecret.txt',res=>{res.resume();resolve(res.statusCode!);});req.on('error',reject);req.end();});assert.equal(encoded,404);
    assert.equal((await fetch(f.base+'/assets%5Ca.js')).status,404);
    assert.equal((await fetch(f.base+'/')).headers.get('content-security-policy'),"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  }finally{await f.close();await rm(dir,{recursive:true,force:true});}
  const bare=await listen({staticDir:null});
  try{assert.equal((await fetch(bare.base)).status,404);}finally{await bare.close();}
});

test('source administration is admin-only, CSRF-protected on writes and refuses to enable unconnected sites',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rsa-sources-api-'));const store=await openStore({dataDir:dir,env:{ADMIN_INITIAL_PASSWORD:PASSWORD}});
  store.sources.recordInstance({registered:['nyaa','steam','mwmbl','aiya423down','aiyaghxi'],version:'fixture',checkedAt:Date.now(),url:'http://searxng.test/'});
  const f=await listen({store,staticDir:null,manifestPath:null});
  const call=(path: string,init: RequestInit = {},cookie = '',csrf = '')=>fetch(f.base+path,{...init,headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{}),...(init.headers as Record<string,string>|undefined)}});
  try{
    assert.equal((await fetch(f.base+'/api/admin/sources')).status,401);
    assert.equal((await call('/api/admin/sources',{method:'PUT',body:'{}'})).status,401);
    const login=await call('/api/admin/session',{method:'POST',body:JSON.stringify({username:'admin',password:PASSWORD})});
    const cookieHeader=login.headers.get('set-cookie')!.split(';')[0];
    const {csrfToken}=await login.json() as {csrfToken:string};
    const view=await (await call('/api/admin/sources',{},cookieHeader)).json() as {sourcesVersion: string;policy: {expiresAfterDays: number};sources: {id: string;assessment: {state: string}}[]};
    assert.equal(view.sources.length,155);assert.equal(view.policy.expiresAfterDays,30);assert.match(view.sourcesVersion,/^[0-9a-f]{16}$/);
    assert.ok(view.sources.filter(s=>s.assessment.state==='ready').length===5);
    assert.equal((await call('/api/admin/sources/nyaa/enabled',{method:'PUT',body:JSON.stringify({enabled:false})},cookieHeader)).status,403,'writes need the CSRF token');
    assert.equal((await call('/api/admin/sources/0cili/enabled',{method:'PUT',body:JSON.stringify({enabled:true})},cookieHeader,csrfToken)).status,409);
    const off=await call('/api/admin/sources/nyaa/enabled',{method:'PUT',body:JSON.stringify({enabled:false})},cookieHeader,csrfToken);assert.equal(off.status,200);assert.equal(((await off.json()) as {assessment: {state: string}}).assessment.state,'disabled');
    const bad=await call('/api/admin/sources/nyaa/rating',{method:'PUT',body:JSON.stringify({values:{cleanliness:9},evidence:['https://nyaa.si/'],note:''})},cookieHeader,csrfToken);assert.equal(bad.status,400);
    const good=await call('/api/admin/sources/nyaa/rating',{method:'PUT',body:JSON.stringify({values:{cleanliness:2,directness:null,accessibility:null,titleClarity:null,linkIntegrity:null},evidence:['https://nyaa.si/?q=x'],note:'抽查'})},cookieHeader,csrfToken);assert.equal(good.status,200);
    const detail=await (await call('/api/admin/sources/nyaa',{},cookieHeader)).json() as {rating: {reviewer: string};audit: {action: string;actor: string}[]};
    assert.equal(detail.rating.reviewer,'admin');assert.deepEqual(detail.audit.map(a=>a.action),['rating','disable']);
    assert.equal((await call('/api/admin/sources/nyaa/binding',{method:'PUT',body:JSON.stringify({engine:'invented',allowedHosts:['a.b']})},cookieHeader,csrfToken)).status,400);
    assert.equal((await call('/api/admin/sources/0cili/probe',{method:'POST',body:JSON.stringify({query:'x'})},cookieHeader,csrfToken)).status,503,'probe needs a runtime with a configured search backend');
    const exported=await call('/api/admin/sources/export',{},cookieHeader);assert.equal(exported.status,200);assert.ok((exported.headers.get('content-disposition')??'').includes('attachment'));assert.ok(!((await exported.text()) as string).includes(PASSWORD));
    const report=await (await call('/api/admin/sources/check',{method:'POST'},cookieHeader,csrfToken)).json() as {ok: boolean;issues: {code: string}[]};
    assert.equal(report.ok,false);assert.ok(report.issues.some(i=>i.code==='manifest_missing'));
    assert.equal((await call('/api/admin/sources/policy',{method:'PUT',body:JSON.stringify({expiresAfterDays:14})},cookieHeader,csrfToken)).status,200);
    assert.equal(store.sources.expiresAfterDays(),14);
    assert.equal((await call('/api/admin/sources/does-not-exist',{},cookieHeader)).status,404);
  }finally{await f.close();store.close();await rm(dir,{recursive:true,force:true});}
});
