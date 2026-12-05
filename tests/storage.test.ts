import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/storage.ts';
import { AppError } from '../src/settings.ts';

const PASSWORD='correct horse battery staple';
async function sandbox(env: Record<string,string> = {}) {
  const dir=await mkdtemp(join(tmpdir(),'rsa-store-'));
  let clock=Date.parse('2026-12-01T00:00:00Z');
  const now=()=>clock;
  const opened: ReturnType<typeof openStore> extends Promise<infer T> ? T[] : never=[] as any;
  const open=async()=>{const store=await openStore({dataDir:dir,env:{ADMIN_INITIAL_PASSWORD:PASSWORD,...env},now});opened.push(store);return store;};
  return {dir,open,now,advance:(ms:number)=>{clock+=ms;},close:async()=>{for(const store of opened){try{store.close();}catch{}}await rm(dir,{recursive:true,force:true});}};
}
const status=(e: unknown)=>e instanceof AppError?e.code:String(e);

test('first boot seeds the administrator and settings; reopening keeps them; a different master key is rejected',async()=>{
  const s=await sandbox();try{
    const store=await s.open();
    assert.equal(store.admin().username,'admin');
    assert.deepEqual(store.view().readiness,{model:false,search:false,site:false});
    // The association is a deployment switch: hidden until the deployer enables it, never settable from the admin page alone.
    assert.deepEqual(store.view().capabilities,{siteIntegration:false});
    assert.throws(() => store.save({expectedVersion:1,settings:{...store.view().settings,access:'core'},secrets:{}}),(e: unknown)=>e instanceof AppError&&e.code==='site_integration_disabled');
    assert.equal(store.view().version,1);
    const key=await readFile(join(s.dir,'master.key'),'utf8');assert.match(key,/^[a-f0-9]{64}\n$/);
    const first=store.view().settings;store.close();
    const again=await s.open();assert.deepEqual(again.view().settings,first);assert.equal(again.admin().username,'admin');again.close();
    await writeFile(join(s.dir,'master.key'),'0'.repeat(64)+'\n');
    await assert.rejects(s.open(),/invalid master key/);
  }finally{await s.close();}
});

test('without an initial password a random one is written once to bootstrap-admin.txt',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rsa-store-'));try{
    const store=await openStore({dataDir:dir,env:{}});const text=await readFile(join(dir,'bootstrap-admin.txt'),'utf8');
    assert.ok(text.trim().length>=32);assert.ok(await store.login('admin',text.trim(),'c'));store.close();
    const second=await openStore({dataDir:dir,env:{}});assert.equal(second.admin().username,'admin');second.close();
    assert.equal((await readFile(join(dir,'bootstrap-admin.txt'),'utf8')),text);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('login rejects wrong credentials, rate limits per client, and sessions can be looked up and revoked',async()=>{
  const s=await sandbox();try{
    const store=await s.open();
    await assert.rejects(store.login('admin','wrong password 1','a'),(e: unknown)=>status(e)==='invalid_credentials');
    for(let i=0;i<8;i++) await assert.rejects(store.login('admin','wrong password 2','a'),(e: unknown)=>['invalid_credentials','login_rate_limited'].includes(status(e)));
    await assert.rejects(store.login('admin',PASSWORD,'a'),(e: unknown)=>status(e)==='login_rate_limited');
    const other=await store.login('admin',PASSWORD,'b');
    assert.equal(other.session.username,'admin');assert.match(other.token,/^[A-Za-z0-9_-]{43}$/);
    assert.equal(store.session(other.token)!.csrf,other.session.csrf);
    assert.equal(store.session('x'.repeat(43)),null);
    store.logout(other.session);assert.equal(store.session(other.token),null);
    s.advance(16*60*1000);
    await assert.rejects(store.login('admin','wrong password 3','a'),(e: unknown)=>status(e)==='invalid_credentials');
  }finally{await s.close();}
});

test('a password change revokes every session and accepts only the new password',async()=>{
  const s=await sandbox();try{
    const store=await s.open();const {token}=await store.login('admin',PASSWORD,'a');assert.ok(store.session(token));
    await assert.rejects(store.changeAdmin(store.session(token)!,{username:'admin',currentPassword:'not the password',newPassword:'another long password'}),(e: unknown)=>status(e)==='invalid_credentials');
    await store.changeAdmin(store.session(token)!,{username:'root',currentPassword:PASSWORD,newPassword:'another long password'});
    assert.equal(store.session(token),null);
    await assert.rejects(store.login('root',PASSWORD,'a'),(e: unknown)=>status(e)==='invalid_credentials');
    assert.equal((await store.login('root','another long password','a')).session.username,'root');
  }finally{await s.close();}
});

test('settings are versioned; secrets can be kept, replaced or cleared and are never echoed',async()=>{
  const s=await sandbox();try{
    const store=await s.open();let view=store.view();
    const settings={...view.settings,model:{...view.settings.model,preset:'groq' as const,endpoint:'https://api.groq.example/v1/chat/completions',model:'llama-test'}};
    view=store.save({expectedVersion:1,settings,secrets:{modelKey:{value:'sk-test-secret-0001',clear:false}}});
    assert.equal(view.version,2);assert.deepEqual(view.secrets.modelKey,{configured:true,suffix:'0001'});
    assert.equal(store.secret('modelKey'),'sk-test-secret-0001');
    assert.ok(!JSON.stringify(view).includes('sk-test-secret'));
    assert.throws(()=>store.save({expectedVersion:1,settings,secrets:{}}),(e: unknown)=>status(e)==='settings_version_conflict');
    // Absent or blank secret edits keep the stored value.
    view=store.save({expectedVersion:2,settings,secrets:{modelKey:{value:'',clear:false}}});
    assert.deepEqual(view.secrets.modelKey,{configured:true,suffix:'0001'});
    // Changing the preset requires a replacement key.
    assert.throws(()=>store.save({expectedVersion:3,settings:{...settings,model:{...settings.model,preset:'cloudflare' as const}},secrets:{}}),(e: unknown)=>status(e)==='replace_key_for_model_change');
    view=store.save({expectedVersion:3,settings:{...settings,model:{...settings.model,preset:'cloudflare' as const,endpoint:'https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1/chat/completions',tokenLimitParam:'max_completion_tokens' as const}},secrets:{modelKey:{value:'cf-token-2',clear:false},cloudflareAccount:{value:'a'.repeat(32),clear:false},searchToken:{value:'',clear:true}}});
    assert.equal(view.readiness.model,true);assert.equal(store.secret('modelKey'),'cf-token-2');
    view=store.save({expectedVersion:4,settings,secrets:{modelKey:{value:'',clear:true},cloudflareAccount:{value:'',clear:true}}});
    assert.deepEqual(view.secrets.modelKey,{configured:false,suffix:''});assert.equal(store.secret('modelKey'),'');assert.equal(view.readiness.model,false);
    // The stored secret is sealed, not plaintext, on disk.
    const raw=await readFile(join(s.dir,'app.sqlite'),'latin1');assert.ok(!raw.includes('cf-token-2')&&!raw.includes('sk-test-secret'));
    // Sites per round is a bounded setting (1..5) carried into the runtime snapshot.
    assert.equal(store.snapshot().sitesPerRound,3);
    assert.throws(()=>store.save({expectedVersion:5,settings:{...settings,search:{...settings.search,sitesPerRound:6}},secrets:{}}),(e: unknown)=>status(e)==='invalid_settings');
    view=store.save({expectedVersion:5,settings:{...settings,search:{...settings.search,sitesPerRound:4}},secrets:{}});
    assert.equal(view.settings.search.sitesPerRound,4);assert.equal(store.snapshot().sitesPerRound,4);
    // A settings row written before R3-C has no sitesPerRound; it reads as the default instead of failing.
    const legacy={...view.settings,search:{baseUrl:view.settings.search.baseUrl,language:view.settings.search.language,timeoutMs:view.settings.search.timeoutMs}};
    store.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(legacy));
    assert.equal(store.snapshot().sitesPerRound,3);assert.equal(store.view().settings.search.sitesPerRound,3);
  }finally{await s.close();}
});

test('admin reset replaces credentials and revokes sessions; malformed input is rejected with 400',async()=>{
  const s=await sandbox();try{
    const store=await s.open();const {token}=await store.login('admin',PASSWORD,'a');
    assert.throws(()=>store.save({expectedVersion:'1',settings:{},secrets:{}}),(e: unknown)=>status(e)==='invalid_settings');
    assert.throws(()=>store.save({expectedVersion:1,settings:{...store.view().settings,siteName:''},secrets:{}}),(e: unknown)=>status(e)==='invalid_settings');
    await assert.rejects(store.login('admin',null,'a'),(e: unknown)=>status(e)==='invalid_credentials');
    await store.resetAdmin('admin','reset password value');
    assert.equal(store.session(token),null);assert.equal((await store.login('admin','reset password value','a')).session.username,'admin');
  }finally{await s.close();}
});
test('a pre-v5 database is rebuilt on the v5 shape and reseeded without legacy rows',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rsa-v5-'));
  try{
    const {DatabaseSync}=await import('node:sqlite');
    const {randomBytes}=await import('node:crypto');
    await writeFile(join(dir,'master.key'),randomBytes(32).toString('hex')+'\n',{mode:0o600});
    const db=new DatabaseSync(join(dir,'app.sqlite'));
    // A v4-shaped sources table with the retired task/resourceKind/delivery/role columns and a stale row.
    db.exec(`CREATE TABLE sources(id TEXT PRIMARY KEY,name TEXT NOT NULL,hosts TEXT NOT NULL,urls TEXT NOT NULL,media_types TEXT NOT NULL,tasks TEXT NOT NULL,resource_kinds TEXT NOT NULL,deliveries TEXT NOT NULL,role TEXT NOT NULL,priority INTEGER NOT NULL,access TEXT NOT NULL,engine TEXT,allowed_hosts TEXT NOT NULL,desired_enabled INTEGER NOT NULL,profile_confirmed INTEGER NOT NULL,origin TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      INSERT INTO sources VALUES('legacy','旧来源','["a.example"]','[]','["anime"]','["resource"]','["full_work"]','["page"]','web_discovery',1,'searchable',NULL,'[]',0,0,'manual',1,2);`);
    db.exec('PRAGMA user_version=4;');db.close();
    const store=await openStore({dataDir:dir,env:{ADMIN_INITIAL_PASSWORD:PASSWORD}});
    try{
      assert.equal((store.db.prepare('PRAGMA user_version').get() as any).user_version,6);
      assert.ok(!store.db.prepare(`SELECT 1 FROM sources WHERE id='legacy'`).get(),'legacy rows must not survive the rebuild');
      assert.ok(store.db.prepare(`SELECT 1 FROM sources WHERE id='nyaa'`).get(),'registry pilot is reseeded');
      const columns=store.db.prepare(`SELECT name FROM pragma_table_info('sources')`).all().map((r:any)=>r.name);
      assert.ok(columns.includes('forms')&&columns.includes('general')&&!columns.includes('role')&&!columns.includes('tasks'));
    }finally{store.close();}
  }finally{await rm(dir,{recursive:true,force:true});}
});
