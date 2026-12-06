import { randomBytes, createHash, createCipheriv, createDecipheriv, scrypt, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile, stat, chmod } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { AppError, DEFAULT_CAPABILITIES, DEFAULT_MODEL, SECRET_NAMES, initialSettings, runtimeConfig, siteComplete, validateSettings, validateSecrets } from './settings.ts';
import type { Capabilities, Settings, Secrets, SecretName } from './settings.ts';
import { SourceStore } from './source-store.ts';
import { RoundLedger, newInstanceId } from './ledger.ts';
import { loadSeeds } from './recipes.ts';
import { recipeVersionOf } from './source-validate.ts';
import type { RatingBook } from './ranking.ts';
const digest=(value: string)=>createHash('sha256').update(value).digest('hex');
const random=()=>randomBytes(32).toString('base64url');
const SESSION_MS=8*60*60*1000;
export function capabilitiesFromEnv(env: Record<string,string|undefined>): Capabilities {
  const cookie=(env.SITE_SESSION_COOKIE??'aiya_session').trim();
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(cookie))throw new Error('SITE_SESSION_COOKIE must be a cookie name');
  return {siteIntegration:env.SITE_INTEGRATION_ENABLED==='1',sessionCookie:cookie};
}
function validPassword(value: unknown): asserts value is string {
  if(typeof value!=='string'||value.length<12||value.length>256)throw new AppError(400,'password_length');
}
function validUsername(value: unknown): asserts value is string {
  if(typeof value!=='string'||!/^[A-Za-z0-9_.-]{3,40}$/.test(value))throw new AppError(400,'invalid_username');
}
async function derive(password: string,salt: string) {
  return new Promise<Buffer>((resolve,reject)=>scrypt(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024},(e,key)=>e?reject(e):resolve(key)));
}
async function passwordHash(password: string) {validPassword(password);const salt=randomBytes(16).toString('hex');return `scrypt1:${salt}:${(await derive(password,salt)).toString('hex')}`;}
async function passwordMatches(password: unknown,hash: string) {
  if(typeof password!=='string'||password.length>256)return false;
  const [format,salt,hex]=hash.split(':');if(format!=='scrypt1'||!salt||!hex)throw new Error('invalid password record');
  const actual=await derive(password,salt);const expected=Buffer.from(hex,'hex');return actual.length===expected.length&&timingSafeEqual(actual,expected);
}
export type Session={digest: string;username: string;csrf: string};
export class AppStore {
  db: DatabaseSync; key: Buffer; dataDir: string; now: ()=>number; sources: SourceStore; rounds: RoundLedger;
  capabilities: Capabilities; instanceId: string;
  constructor(db: DatabaseSync,key: Buffer,dataDir: string,now=Date.now,policyBook: RatingBook,capabilities: Capabilities=DEFAULT_CAPABILITIES,instanceId: string=newInstanceId()) {
    this.db=db;this.key=key;this.dataDir=dataDir;this.now=now;this.capabilities=capabilities;this.instanceId=instanceId;
    this.sources=new SourceStore(this,policyBook);this.rounds=new RoundLedger(this);
  }
  close(){this.db.close();}
  transaction<T>(fn: ()=>T): T {this.db.exec('BEGIN IMMEDIATE');try{const out=fn();this.db.exec('COMMIT');return out;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  // Runs a write path and rolls everything back: previews for imports. Nothing here may reach the network.
  preview<T>(fn: ()=>T): T {this.db.exec('BEGIN IMMEDIATE');try{const out=fn();this.db.exec('ROLLBACK');return out;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  seal(name: string,value: string) {const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,iv);cipher.setAAD(Buffer.from('resource-search-agent:v1:'+name));const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64');}
  unseal(name: string,value: string) {const data=Buffer.from(value,'base64');const cipher=createDecipheriv('aes-256-gcm',this.key,data.subarray(0,12));cipher.setAAD(Buffer.from('resource-search-agent:v1:'+name));cipher.setAuthTag(data.subarray(12,28));return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString('utf8');}
  secret(name: SecretName) {const row=this.db.prepare('SELECT value FROM secrets WHERE name=?').get(name) as any;return row?this.unseal(name,row.value):'';}
  metaValue(name: string) {const row=this.db.prepare('SELECT value FROM meta WHERE name=?').get(name) as any;if(!row)return null;try {return this.unseal(name,row.value);}catch {return null;}}
  setMeta(name: string,value: string) {this.db.prepare('INSERT INTO meta(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value').run(name,this.seal(name,value));}
  privateSettings() {const row=this.db.prepare('SELECT version,value FROM settings WHERE id=1').get() as any;const secrets=Object.fromEntries(SECRET_NAMES.map(n=>[n,this.secret(n)])) as Secrets;
    // Pre-R3-G rows carry a provider enum and are not migrated: the model section reads as unconfigured.
    let raw=JSON.parse(row.value) as any;
    if(raw?.model&&!raw.model.preset)raw={...raw,model:{...DEFAULT_MODEL}};
    return {version:row.version as number,settings:validateSettings(raw),secrets};}
  snapshot() {const row=this.privateSettings();return {version:row.version,settings:row.settings,...runtimeConfig(row.settings,row.secrets,this.capabilities)};}
  view() {const row=this.privateSettings(),config=runtimeConfig(row.settings,row.secrets,this.capabilities);
    // With the deployment switch off, the main site leaves no trace anywhere in the admin UI.
    const names=SECRET_NAMES.filter(n=>n!=='siteServiceKey'||this.capabilities.siteIntegration);
    return {version:row.version,settings:row.settings,secrets:Object.fromEntries(names.map(name=>[name,{configured:Boolean(row.secrets[name]),suffix:row.secrets[name]?row.secrets[name].slice(-4):''}])),readiness:{model:Boolean(config.model),search:Boolean(config.search),site:Boolean(config.site)},capabilities:{siteIntegration:this.capabilities.siteIntegration}};}
  save(raw: any) {
    if(!raw||!Number.isInteger(raw.expectedVersion)||!raw.secrets||typeof raw.secrets!=='object'||Array.isArray(raw.secrets)||Object.keys(raw).some(k=>!['expectedVersion','settings','secrets'].includes(k))||Object.keys(raw.secrets).some(k=>!SECRET_NAMES.includes(k as SecretName)))throw new AppError(400,'invalid_settings');
    const settings=validateSettings(raw.settings);
    return this.transaction(()=>{
      const old=this.privateSettings();if(old.version!==raw.expectedVersion)throw new AppError(409,'settings_version_conflict');
      const secrets={...old.secrets};
      for(const name of SECRET_NAMES){const edit=raw.secrets[name];if(edit===undefined)continue;if(!edit||typeof edit!=='object'||Array.isArray(edit)||Object.keys(edit).some(k=>!['value','clear'].includes(k))||typeof edit.value!=='string'||typeof edit.clear!=='boolean'||(edit.clear&&edit.value.trim()))throw new AppError(400,'invalid_secret_edit');if(edit.clear)secrets[name]='';else if(edit.value.trim())secrets[name]=edit.value.trim();}
      validateSecrets(secrets);
      if((old.settings.model.preset!==settings.model.preset||old.settings.model.endpoint!==settings.model.endpoint)&&old.secrets.modelKey&&!raw.secrets.modelKey?.clear&&!raw.secrets.modelKey?.value?.trim())throw new AppError(400,'replace_key_for_model_change');
      // core mode needs the deployment switch and a complete configuration; a stored core row stays readable without the switch.
      if(settings.access==='core') {
        if(old.settings.access!=='core'&&!this.capabilities.siteIntegration)throw new AppError(400,'site_integration_disabled');
        if(!siteComplete(settings,secrets))throw new AppError(400,'site_incomplete');
      }
      this.db.prepare('UPDATE settings SET version=version+1,value=? WHERE id=1').run(JSON.stringify(settings));
      for(const name of SECRET_NAMES){if(secrets[name])this.db.prepare('INSERT INTO secrets(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value').run(name,this.seal(name,secrets[name]));else this.db.prepare('DELETE FROM secrets WHERE name=?').run(name);}
      return this.view();
    });
  }
  admin(){return this.db.prepare('SELECT username,password_hash,revision FROM admin WHERE id=1').get() as {username:string;password_hash:string;revision:number};}
  async login(username: unknown,password: unknown,client: string) {
    const now=this.now();const key=digest(client);
    // Reserve attempts before asynchronous hashing: concurrent guesses cannot bypass the cap.
    this.transaction(()=>{this.db.prepare('DELETE FROM login_limits WHERE since<?').run(now-15*60*1000);for(const bucket of ['all',key]){const row=this.db.prepare('SELECT attempts FROM login_limits WHERE bucket=?').get(bucket) as any;const cap=bucket==='all'?30:8;if(row?.attempts>=cap)throw new AppError(429,'login_rate_limited');}for(const bucket of ['all',key])this.db.prepare('INSERT INTO login_limits(bucket,since,attempts) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1').run(bucket,now);});
    const admin=this.admin(),ok=await passwordMatches(password,admin.password_hash);
    if(username!==admin.username||!ok)throw new AppError(401,'invalid_credentials');
    return this.transaction(()=>{
      // A password reset during hashing must not create a session for the old password.
      if(this.admin().revision!==admin.revision)throw new AppError(401,'invalid_credentials');
      this.db.prepare('DELETE FROM sessions WHERE expires<=?').run(now);
      const count=this.db.prepare('SELECT count(*) AS n FROM sessions').get() as any;
      if(count.n>=20)this.db.exec('DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions ORDER BY expires LIMIT 1)');
      const token=random();this.db.prepare('INSERT INTO sessions(token_hash,expires,revision) VALUES(?,?,?)').run(digest(token),now+SESSION_MS,admin.revision);
      this.db.prepare('DELETE FROM login_limits WHERE bucket=?').run(key);
      return {token,session:this.session(token)!};
    });
  }
  session(token: string|undefined): Session|null {
    if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;const hash=digest(token);const row=this.db.prepare('SELECT expires,revision FROM sessions WHERE token_hash=?').get(hash) as any;
    const admin=this.admin();if(!row||row.expires<=this.now()||row.revision!==admin.revision)return null;
    // CSRF token is derived from the random cookie, never saved in plaintext either.
    return {digest:hash,username:admin.username,csrf:digest('csrf:'+token)};
  }
  logout(session: Session){this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(session.digest);}
  async changeAdmin(session: Session,raw: any){
    if(!raw||typeof raw!=='object')throw new AppError(400,'invalid_credentials');validUsername(raw.username);validPassword(raw.newPassword);
    const admin=this.admin();if(!await passwordMatches(raw.currentPassword,admin.password_hash))throw new AppError(401,'invalid_credentials');const hash=await passwordHash(raw.newPassword);
    this.transaction(()=>{if(this.admin().revision!==admin.revision||!this.db.prepare('SELECT 1 FROM sessions WHERE token_hash=? AND expires>?').get(session.digest,this.now()))throw new AppError(401,'authentication_required');this.db.prepare('UPDATE admin SET username=?,password_hash=?,revision=revision+1 WHERE id=1').run(raw.username,hash);this.db.exec('DELETE FROM sessions; DELETE FROM login_limits');});
  }
  async resetAdmin(username: string,password: string){validUsername(username);const hash=await passwordHash(password);this.transaction(()=>{this.db.prepare('UPDATE admin SET username=?,password_hash=?,revision=revision+1 WHERE id=1').run(username,hash);this.db.exec('DELETE FROM sessions; DELETE FROM login_limits');});}
}
async function exists(path: string){try{await stat(path);return true;}catch(e:any){if(e.code==='ENOENT')return false;throw e;}}
export async function openStore(options: {dataDir?:string;env?:Record<string,string|undefined>;now?:()=>number;capabilities?:Capabilities}={}) {
  const env=options.env??process.env,dataDir=resolve(options.dataDir??env.APP_DATA_DIR??new URL('../data/',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
  await mkdir(dataDir,{recursive:true,mode:0o700});
  const dbPath=resolve(dataDir,'app.sqlite'),existing=await exists(dbPath);
  // Master key precedence: APP_MASTER_KEY_FILE (compose secrets mount) > APP_MASTER_KEY (inline env,
  // lets a compose file carry a placeholder without host-side key files) > dataDir/master.key
  // (auto-generated on first boot, lives with the data volume).
  let hex:string;
  if(env.APP_MASTER_KEY_FILE){
    const keyPath=resolve(env.APP_MASTER_KEY_FILE);
    if(!await exists(keyPath))throw new Error('master key file missing; restore the original key');
    hex=(await readFile(keyPath,'utf8')).trim();
  }else if(env.APP_MASTER_KEY){
    hex=env.APP_MASTER_KEY.trim();
  }else{
    const keyPath=resolve(dataDir,'master.key');
    if(!await exists(keyPath)){
      if(existing)throw new Error('master key file missing; restore the original key');
      await mkdir(dataDir,{recursive:true,mode:0o700});await writeFile(keyPath,randomBytes(32).toString('hex')+'\n',{flag:'wx',mode:0o600});
    }
    hex=(await readFile(keyPath,'utf8')).trim();
  }
  if(!/^[a-f0-9]{64}$/i.test(hex))throw new Error('master key must contain 64 hex characters');
  const db=new DatabaseSync(dbPath),seeds=await loadSeeds(),store=new AppStore(db,Buffer.from(hex,'hex'),dataDir,options.now,seeds.policyBook,options.capabilities??capabilitiesFromEnv(env));
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
    const version=(db.prepare('PRAGMA user_version').get() as any).user_version;if(version>7)throw new Error('database version is newer than this app');
    // Schema v5 replaces the task/resourceKind/delivery/role columns with the single forms tag layer plus a
    // general-discovery flag. There is no legacy data to keep: pre-v5 source tables are dropped and reseeded.
    // The dependent rating/audit/health tables go too so stale rows for removed ids cannot survive.
    // The rebuild happens before the CREATE block below, so both fresh and old databases end up with the new shape.
    if (version<5) db.exec('DROP TABLE IF EXISTS sources;DROP TABLE IF EXISTS source_ratings;DROP TABLE IF EXISTS source_audit;DROP TABLE IF EXISTS source_health;');
    db.exec(`CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS secrets(name TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta(name TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS admin(id INTEGER PRIMARY KEY CHECK(id=1),username TEXT NOT NULL,password_hash TEXT NOT NULL,revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,expires INTEGER NOT NULL,revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS login_limits(bucket TEXT PRIMARY KEY,since INTEGER NOT NULL,attempts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,name TEXT NOT NULL,hosts TEXT NOT NULL,urls TEXT NOT NULL,media_types TEXT NOT NULL,forms TEXT NOT NULL,general INTEGER NOT NULL,priority INTEGER NOT NULL,access TEXT NOT NULL,engine TEXT,allowed_hosts TEXT NOT NULL,recipe TEXT,recipe_version TEXT,verified_recipe_version TEXT,verified_on TEXT,verified_by TEXT,verified_evidence TEXT,desired_enabled INTEGER NOT NULL,profile_confirmed INTEGER NOT NULL,origin TEXT NOT NULL,note TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,proxy TEXT);
      CREATE TABLE IF NOT EXISTS source_ratings(source_id TEXT PRIMARY KEY,reviewed_on TEXT NOT NULL,reviewer TEXT NOT NULL,basis TEXT NOT NULL,evidence TEXT NOT NULL,note TEXT NOT NULL,dimension_values TEXT NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS source_audit(id INTEGER PRIMARY KEY,source_id TEXT NOT NULL,at INTEGER NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,before TEXT NOT NULL,after TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS source_audit_source ON source_audit(source_id,id);
      CREATE TABLE IF NOT EXISTS source_health(id INTEGER PRIMARY KEY,source_id TEXT NOT NULL,engine TEXT,recipe_version TEXT,outcome TEXT NOT NULL,at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS source_health_source ON source_health(source_id,id);
      CREATE TABLE IF NOT EXISTS rounds(id TEXT PRIMARY KEY,owner TEXT NOT NULL,round_id TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL,charge TEXT NOT NULL,price INTEGER NOT NULL,balance INTEGER,dedupe TEXT,settings_version INTEGER,attempts INTEGER NOT NULL,trace_id TEXT,sources TEXT,used TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS rounds_owner_time ON rounds(owner,created_at);`);
    // Schema v6 moves the recipe onto the source row (declarative JSON); a v5 table just gains the column.
    if (!(db.prepare('PRAGMA table_info(sources)').all() as any[]).some(c=>c.name==='recipe')) db.exec('ALTER TABLE sources ADD COLUMN recipe TEXT');
    // Schema v7 adds the CF Worker relay execution flag (docs/22); pure ALTER, no backfill.
    if (!(db.prepare('PRAGMA table_info(sources)').all() as any[]).some(c=>c.name==='proxy')) db.exec('ALTER TABLE sources ADD COLUMN proxy TEXT');
    // Seed recipes are known: a v5 binding is backfilled with its recipe and verification carries over
    // (same engine definitions, only the version scheme changed). Unknown engines stay recipe-less.
    if (version<6) {
      const seeds=await loadSeeds();
      const rows=db.prepare('SELECT id,engine FROM sources WHERE engine IS NOT NULL').all() as any[];
      for (const row of rows) {
        const recipe=seeds.recipeByName.get(row.engine);
        if (!recipe) continue;
        const recipeVersion=recipeVersionOf(recipe);
        db.prepare('UPDATE sources SET recipe=?,recipe_version=?,verified_recipe_version=CASE WHEN verified_recipe_version IS NOT NULL THEN ? ELSE NULL END WHERE id=?').run(JSON.stringify(recipe),recipeVersion,recipeVersion,row.id);
      }
    }
    db.exec('PRAGMA user_version=7;');
    const check=db.prepare("SELECT value FROM meta WHERE name='key_check'").get() as any;
    if(check){let plain: string;try {plain=store.unseal('key_check',check.value);}catch {throw new Error('invalid master key');}if(plain!=='resource-search-agent')throw new Error('invalid master key');}
    else db.prepare("INSERT INTO meta(name,value) VALUES('key_check',?)").run(store.seal('key_check','resource-search-agent'));
    // A stable instance id keeps spend dedupe keys stable across restarts.
    const instance=db.prepare("SELECT value FROM meta WHERE name='instance_id'").get() as any;
    if(instance&&/^[a-f0-9]{12}$/.test(instance.value))store.instanceId=instance.value;else db.prepare("INSERT INTO meta(name,value) VALUES('instance_id',?)").run(store.instanceId);
    if(!db.prepare('SELECT 1 FROM settings WHERE id=1').get()){
      const seed=initialSettings(env);store.transaction(()=>{db.prepare('INSERT INTO settings VALUES(1,1,?)').run(JSON.stringify(seed.settings));for(const name of SECRET_NAMES)if(seed.secrets[name])db.prepare('INSERT INTO secrets VALUES(?,?)').run(name,store.seal(name,seed.secrets[name]));});
    }
    if(!store.admin()){
      const username=env.ADMIN_INITIAL_USERNAME??'admin';validUsername(username);
      let password=env.ADMIN_INITIAL_PASSWORD_FILE?(await readFile(env.ADMIN_INITIAL_PASSWORD_FILE,'utf8')).trim():env.ADMIN_INITIAL_PASSWORD;
      if(!password){password=random();await writeFile(resolve(dataDir,'bootstrap-admin.txt'),password+'\n',{flag:'wx',mode:0o600});}
      const hash=await passwordHash(password);db.prepare('INSERT INTO admin VALUES(1,?,?,1)').run(username,hash);
    }
    // Seeds are read-only inputs: the catalog supplies candidates, the registry the current pilot,
    // the pack the pilot recipes and ratings.json the scoring policy. Never read at runtime after this.
    const seeds=await loadSeeds();
    store.sources.seed(seeds.catalog,seeds.registry,seeds.recipeByName,seeds.seedProfiles);
    // Rounds left running by a dead process are closed; their charge state is kept for the next submission.
    store.rounds.recover();
    await chmod(dbPath,0o600);store.snapshot();return store;
  }catch(e){db.close();throw e;}
}
