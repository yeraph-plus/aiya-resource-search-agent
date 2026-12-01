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
  const app=createApp({sources:[],status:()=>({}),readiness:()=>readiness,run:async()=>{calls++;return {};}},options);
  app.listen(0,'127.0.0.1');await once(app,'listening');const a=app.address() as any;
  return {base:`http://127.0.0.1:${a.port}`,calls:()=>calls,close:async()=>{app.closeAllConnections();await new Promise<void>(resolve=>app.close(()=>resolve()));}};
}
const searchBody={mode:'keyword',messages:[{role:'user',content:'Blender'}]};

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
    assert.equal((await call('/api/search',{method:'POST',body:JSON.stringify(searchBody)})).status,403);
    assert.equal((await call('/api/search',{method:'POST',headers:{cookie},body:JSON.stringify(searchBody)})).status,503);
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
    const origin=await fetch(f.base+'/api/search',{method:'POST',headers:{'content-type':'application/json',origin:'https://search.example.com'},body:JSON.stringify(searchBody)});
    assert.equal(origin.status,200);assert.equal(f.calls(),1);
    assert.equal((await fetch(f.base+'/api/search',{method:'POST',headers:{'content-type':'application/json',origin:'https://evil.example'},body:JSON.stringify(searchBody)})).status,403);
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
