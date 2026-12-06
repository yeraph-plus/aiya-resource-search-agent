import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, extname, sep } from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { Budget } from './budget.ts';
import { createRuntime } from './runtime.ts';
import { ModelClient } from './model.ts';
import { HttpFailure } from './http.ts';
import { mergeSettings } from './searxng-settings.ts';
import { BUILTIN_ENGINES } from './source-validate.ts';
import { validateRound } from './rounds.ts';
import type { ChargeOutcome, RoundRequest } from './rounds.ts';
import type { EventSink, PilotSource } from './agent.ts';
import { openStore } from './storage.ts';
import type { AppStore, Session } from './storage.ts';
import type { BeginResult, Owner } from './ledger.ts';
import { RoundLedger } from './ledger.ts';
import type { Instance } from './source-store.ts';
import { AppError, serviceUrl } from './settings.ts';
import type { Access } from './settings.ts';
import { SiteClient, SiteFailure, readSiteToken } from './site.ts';
import type { SiteConfig, SiteIdentity } from './site.ts';

export type Readiness = {model: boolean;search: boolean;modelTemporarilyStopped?: boolean};
export type RoundHooks = {beforeSearch?: (plan: {traceId: string; sources: PilotSource[]}) => Promise<ChargeOutcome>};
export type AppRuntime = {sources: PilotSource[] | (() => PilotSource[]);readiness?: () => Readiness;round: (request: RoundRequest,budget: Budget,emit: EventSink,hooks?: RoundHooks) => Promise<unknown>;verifyCursor?: (token: string) => boolean;probe?: (sourceId: string,query: unknown) => Promise<unknown>;refreshInstance?: () => Promise<unknown>;recipesVersion?: string | null;recipes?: unknown[]};
export type AppOptions = {store?: AppStore|null;staticDir?: string|null;publicOrigin?: string;secureCookies?: boolean;manifestPath?: string|null;fetcher?: typeof fetch;siteTimeoutMs?: number};

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const COOKIE = 'rsa_session';
const MAX_BODY = 60000;
const TYPES: Record<string,string> = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.txt':'text/plain; charset=utf-8'};
const STATIC_ROOT = fileURLToPath(new URL('../web/dist/', import.meta.url));
const MANIFEST_PATH = fileURLToPath(new URL('../docker/searxng/manifest.json', import.meta.url));
const SEARXNG_TEMPLATE = fileURLToPath(new URL('../docker/searxng/settings.example.yml', import.meta.url));

type Body = {ok: true;value: any} | {ok: false;status: number;error: string};
type Handler = (req: IncomingMessage,res: ServerResponse) => Promise<void>;

function json(res: ServerResponse,status: number,body: unknown) {
  if (res.headersSent) {res.end();return;}
  res.writeHead(status,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify(body));
}
function parseCookies(header: string | undefined): Record<string,string> {
  const out: Record<string,string> = {};
  for (const part of (header ?? '').split(';')) {const i=part.indexOf('=');if(i>0)out[part.slice(0,i).trim()]=part.slice(i+1).trim();}
  return out;
}
async function readJson(req: IncomingMessage): Promise<Body> {
  const chunks: Buffer[]=[];let size=0;
  for await (const chunk of req) {size+=chunk.length;if (size>MAX_BODY) {return {ok:false,status:413,error:'request_too_large'};}chunks.push(chunk);}
  if (req.headers['content-type']?.split(';')[0].trim()!=='application/json') return {ok:false,status:415,error:'json_required'};
  try {return {ok:true,value:JSON.parse(Buffer.concat(chunks).toString('utf8'))};}
  catch {return {ok:false,status:400,error:'invalid_json'};}
}
async function serveStatic(res: ServerResponse,dir: string,pathname: string,headOnly = false) {
  if (pathname==='/admin') {res.writeHead(308,{location:'/admin/'});res.end();return;}
  let rel: string;
  try {rel=pathname==='/'?'index.html':pathname==='/admin/'?'admin/index.html':decodeURIComponent(pathname).replace(/^\/+/,'');}
  catch {json(res,404,{error:'not_found'});return;}
  const root=resolve(dir),file=resolve(root,rel);
  if (!file.startsWith(root+sep) || rel.includes('\0') || rel.includes('\\')) {json(res,404,{error:'not_found'});return;}
  try {
    if (!(await stat(file)).isFile()) {json(res,404,{error:'not_found'});return;}
    const body=await readFile(file),ext=extname(file);
    const cache=ext==='.html'?'no-store':pathname.startsWith('/assets/')?'public, max-age=31536000, immutable':'public, max-age=3600';
    res.writeHead(200,{'content-type':TYPES[ext]??'application/octet-stream','cache-control':cache,'content-length':String(body.length)});res.end(headOnly?undefined:body);
  } catch {json(res,404,{error:'not_found'});}
}
function cookie(token: string,secure: boolean,maxAge = 28800) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure?'; Secure':''}`;
}
function fail(res: ServerResponse,e: unknown,fallback: string) {
  json(res,e instanceof AppError?e.status:500,e instanceof AppError?{error:e.code,...e.details}:{error:fallback});
}

export function createApp(runtime: AppRuntime,options: AppOptions = {}) {
  const store=options.store??null;
  const publicOrigin=options.publicOrigin&&/^https?:\/\//.test(options.publicOrigin)?options.publicOrigin.replace(/\/$/,''):null;
  const secureCookies=options.secureCookies??Boolean(publicOrigin?.startsWith('https://'));
  const staticDir=options.staticDir===undefined?STATIC_ROOT:options.staticDir;
  const manifestPath=options.manifestPath===undefined?MANIFEST_PATH:options.manifestPath;
  // The app owns the searxng settings.yml: point SEARXNG_CONFIG_FILE at a location mounted into the searxng container.
  const searxngConfigFile=process.env.SEARXNG_CONFIG_FILE?.trim()?resolve(process.env.SEARXNG_CONFIG_FILE.trim()):null;
  // With a store the effective source list is read from SQLite on every call; the test runtime passes a fixed array.
  const activeSources=(): PilotSource[] => typeof runtime.sources==='function'?runtime.sources():runtime.sources;
  const readManifest=async()=>{if (!manifestPath) return null;try {return JSON.parse(await readFile(manifestPath,'utf8')) as {sourceBundleVersion: string};} catch {return null;}};
  let active=false;

  const readiness=(): Readiness => (runtime.readiness?.() ?? {model:true,search:true}) as Readiness;
  // The main-site client reads its configuration from the store on every call; only core mode yields one.
  const site=new SiteClient(()=>store?store.snapshot().site:null,options.fetcher,Date.now,options.siteTimeoutMs);
  const siteToken=(req: IncomingMessage)=>readSiteToken(req.headers.cookie,store?.capabilities.sessionCookie??'aiya_session');
  const readSearxngFile=async(): Promise<string|null> => {
    if (!searxngConfigFile) return null;
    try {return await readFile(searxngConfigFile,'utf8');} catch (e) {if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;return null;}
  };
  const searxngManaged=()=>store!.sources.managedBlock();
  const searxngMatches=(current: string)=>{const managed=searxngManaged(),lines=managed.split('\n'),a=current.indexOf(lines[0]!),b=current.indexOf(lines.at(-1)!);return a>=0&&b>=0&&current.slice(a,b+lines.at(-1)!.length)===managed;};
  const searxngConfigStatus=async()=>{if (!store||!searxngConfigFile) return {available:false as const};const current=await readSearxngFile();return {available:true as const,fileExists:current!==null,matches:current!==null&&searxngMatches(current),recipeVersion:store.sources.sourcesVersion()};};
  const writeSearxngConfig=async()=>{
    if (!store||!searxngConfigFile) return {available:false as const};
    const managed=searxngManaged();
    let current=await readSearxngFile();
    if (current===null) {
      // A fresh file needs a secret; it is generated once and sealed in the meta table for stable rewrites.
      let secret=store.metaValue('searxng_secret');
      if (!secret) {secret=randomBytes(32).toString('hex');store.setMeta('searxng_secret',secret);}
      current=(await readFile(SEARXNG_TEMPLATE,'utf8')).replace('REPLACE_WITH_RANDOM_SECRET',secret);
    }
    const merged=mergeSettings(current,managed);
    await mkdir(dirname(searxngConfigFile),{recursive:true});
    await writeFile(searxngConfigFile,merged);
    return {available:true as const,fileExists:true,matches:true,recipeVersion:store.sources.sourcesVersion()};
  };
  // Bootstrap carries main-site fields only while core mode is live; otherwise nothing about the site is exposed.
  const bootstrap=async (req: IncomingMessage) => {
    const ready=readiness(),snapshot=store?store.snapshot():null;
    const settings=snapshot?.settings??null,access: Access=snapshot?.access??'public';
    const sources=activeSources().filter(s=>s.enabled);
    // Labels offered to the user are only those some enabled source can serve; the rest is reported as a coverage gap.
    const mediaTypes=[...new Set(sources.flatMap(s=>s.mediaTypes))].sort(),forms=[...new Set(sources.flatMap(s=>s.forms))].sort();
    let siteInfo: {configured: boolean;available: boolean;loginUrl: string;pricePerRound: number;identity: {userId: number;displayName: string}|null;balance: number|null;disabled: boolean}|null=null;
    if (access==='core') {
      const config=snapshot?.site??null;
      const state=config?await site.identify(siteToken(req)):{state:'fail' as const,code:'site_not_configured'};
      const identity=state.state==='ok'?state.identity:null;
      siteInfo={configured:Boolean(config),available:state.state!=='fail',loginUrl:settings?.site.loginUrl??'',pricePerRound:settings?.site.pricePerRound??0,
        identity:identity?{userId:identity.userId,displayName:identity.displayName}:null,balance:identity?await site.balance(identity.userId):null,
        disabled:state.state==='none'&&state.reason==='banned'};
    }
    return {siteName:settings?.siteName??'资源搜索',access,admin:Boolean(session(req)),readiness:{model:Boolean(ready.model),search:Boolean(ready.search)},sitesPerRound:settings?.search.sitesPerRound??3,labels:{mediaTypes,forms},sources:sources.map(s=>({id:s.id,name:s.name,mediaTypes:s.mediaTypes,forms:s.forms,note:s.note??''})),...(siteInfo?{site:siteInfo}:{})};
  };
  const session=(req: IncomingMessage): Session|null => store?store.session(parseCookies(req.headers.cookie)[COOKIE]):null;
  const csrf=(req: IncomingMessage,s: Session) => req.headers['x-csrf-token']===s.csrf;
  const clientKey=(req: IncomingMessage) => createHash('sha256').update(req.socket.remoteAddress??'unknown').digest('hex');
  // A round submitted twice with the same owner, roundId and content (double click, reconnect) replays the stored
  // outcome instead of running upstream queries again. Bounded and short-lived; a different body under the same id is refused.
  const REPLAY_MS=10*60*1000,replays=new Map<string,{fingerprint: string;at: number;result: unknown}>();
  const remember=(key: string,fingerprint: string,result: unknown) => {
    replays.set(key,{fingerprint,at:Date.now(),result});
    while (replays.size>50) replays.delete(replays.keys().next().value!);
  };

  const round: Handler = async (req,res) => {
    if (req.headers['content-type']?.split(';')[0].trim()!=='application/json') {json(res,415,{error:'json_required'});return;}
    const snapshot=store?store.snapshot():null;
    const access: Access=snapshot?.access??'public',isAdmin=Boolean(session(req));
    if (access==='admin'&&!isAdmin) {json(res,403,{error:'admin_only'});return;}
    // Who is asking. In core mode the visitor's identity comes from the main site's session cookie; the administrator
    // keeps using the app's own session and never pays credits. No free fallback exists when the site cannot vouch.
    let owner: Owner|'anonymous'='anonymous',identity: SiteIdentity|null=null;
    if (access==='core') {
      if (!snapshot?.site) {json(res,503,{error:'site_not_configured'});return;}
      if (isAdmin) owner='admin';
      else {
        const state=await site.identify(siteToken(req));
        if (state.state==='none') {json(res,state.reason==='banned'?403:401,{error:state.reason==='banned'?'site_account_disabled':'site_signin_required'});return;}
        if (state.state==='fail') {json(res,503,{error:state.code});return;}
        identity=state.identity;owner=`site:${identity.userId}`;
      }
    }
    const ready=readiness();
    if (!ready.model||!ready.search) {json(res,503,{error:!ready.model?'model_not_configured':'search_not_configured'});return;}
    if (active) {json(res,409,{error:'search_in_progress'});return;}
    active=true;
    let budget: Budget|null=null,claimed: BeginResult|null=null,ownerId: Owner|'anonymous'='anonymous',roundId='',settled=false;
    try {
      const body=await readJson(req);
      if (!body.ok) {json(res,body.status,{error:body.error});return;}
      let request: RoundRequest;
      try {request=validateRound(body.value,activeSources(),token=>runtime.verifyCursor?runtime.verifyCursor(token):true);}catch (e) {json(res,e instanceof AppError?e.status:400,{error:e instanceof AppError?e.code:'invalid_round_request'});return;}
      roundId=request.roundId;ownerId=owner;
      const {roundId:id,...content}=request,fingerprint=createHash('sha256').update(JSON.stringify(content)).digest('hex'),key=`${owner}:${id}`;
      const prior=replays.get(key);
      if (prior) {
        if (prior.fingerprint!==fingerprint) {json(res,409,{error:'round_id_reused'});return;}
        if (Date.now()-prior.at<REPLAY_MS) {
          res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','x-accel-buffering':'no'});res.flushHeaders();
          res.write(`event: progress\ndata: ${JSON.stringify({stage:'replay',message:'返回本次轮次已有的结果，未重新查询'})}\n\n`);
          res.write(`event: result\ndata: ${JSON.stringify(prior.result)}\n\n`);res.end();return;
        }
        replays.delete(key);
      }
      // The durable claim decides whether this roundId may run and whether a charge is due.
      const price=identity&&snapshot?.site?snapshot.site.pricePerRound:0;
      if (store) claimed=store.rounds.begin(owner as Owner,id,fingerprint,price,snapshot!.version);
      res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','x-accel-buffering':'no'});res.flushHeaders();
      const caller=new AbortController();res.on('close',()=>caller.abort());budget=new Budget({totalMs:60000},caller.signal);
      const send=(event: string,data: unknown) => {if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);};
      const hooks: RoundHooks={};
      if (claimed&&access==='core'&&!(claimed.action==='charge'&&identity)) hooks.beforeSearch=async () => ({status: 'free', price: 0, balance: null});
      if (claimed?.action==='charge'&&identity) hooks.beforeSearch=async () => {
        const c=claimed as Extract<BeginResult,{action:'charge'}>;
        try {
          const reply=await site.spend(identity.userId,c.price,RoundLedger.ref(id),c.dedupe);
          const status=reply.duplicate?'duplicate':'charged';
          store!.rounds.setCharge(owner,id,status,reply.balance);
          return {status,price:c.price,balance:reply.balance};
        } catch (e) {
          // A definitive refusal books nothing; anything else leaves the outcome unknown and nothing is served.
          const refused=e instanceof SiteFailure&&e.kind==='rejected';
          const balance=refused&&typeof e.details.balance==='number'?e.details.balance:null;
          store!.rounds.setCharge(owner,id,refused?'refused':'unknown',balance);
          return {status:refused?'refused':'unknown',price:c.price,balance,reason:refused?(e as SiteFailure).code:'site_charge_unknown'};
        }
      };
      const result=await runtime.round(request,budget,event => send('progress',event),hooks) as {execution?: string;traceId?: string;attempted?: {sourceId: string;status: string}[];used?: Record<string,unknown>;charge?: ChargeOutcome}|null;
      if (store&&claimed) {
        const charge=result?.charge?.status??'free';
        // A round that never reached the charge point owes nothing.
        if (charge==='free') store.rounds.setCharge(owner,id,'free');
        store.rounds.finish(owner,id,result?.execution==='cancelled'||charge==='refused'||charge==='unknown'?'failed':'completed',{traceId:result?.traceId??null,sources:result?.attempted??[],used:result?.used??{}});
        settled=true;
      }
      // Only a round whose charge settled (paid, duplicate or free) is replayed; a refused or unknown charge must be
      // retried through the ledger with the same key, never answered from a cached failure.
      const chargeStatus=result?.charge?.status??'free';
      if (result&&result.execution!=='cancelled'&&chargeStatus!=='refused'&&chargeStatus!=='unknown') remember(key,fingerprint,result);
      send('result',result);res.end();
    } catch (e) {
      if (!res.headersSent) json(res,e instanceof AppError?e.status:500,e instanceof AppError?{error:e.code,...e.details}:{error:'search_failed'});
      else if (!res.destroyed) {res.write(`event: error\ndata: ${JSON.stringify({error:e instanceof AppError?e.code:'search_failed'})}\n\n`);res.end();}
    } finally {if (store&&claimed&&!settled) store.rounds.interrupt(ownerId,roundId);budget?.close();active=false;}
  };

  const admin: Handler = async (req,res) => {
    if (!store) {json(res,404,{error:'not_found'});return;}
    const path=new URL(req.url??'/','http://x').pathname,method=req.method;
    if (path==='/api/admin/session' && method==='POST') {
      const body=await readJson(req);
      if (!body.ok) {json(res,body.status,{error:body.error});return;}
      try {
        const {token,session:s}=await store.login(body.value?.username,body.value?.password,clientKey(req));
        res.setHeader('set-cookie',cookie(token,secureCookies));json(res,200,{username:s.username,csrfToken:s.csrf});
      } catch (e) {fail(res,e,'login_failed');}
      return;
    }
    const current=session(req);
    if (path==='/api/admin/session' && method==='GET') {json(res,current?200:401,current?{username:current.username,csrfToken:current.csrf}:{error:'authentication_required'});return;}
    if (!current) {json(res,401,{error:'authentication_required'});return;}
    if (method!=='GET' && !csrf(req,current)) {json(res,403,{error:'csrf_rejected'});return;}
    if (path==='/api/admin/session' && method==='DELETE') {store.logout(current);res.setHeader('set-cookie',cookie('',secureCookies,0));json(res,204,{});return;}
    if (path==='/api/admin/settings' && method==='GET') {json(res,200,store.view());return;}
    if (path==='/api/admin/settings' && method==='PUT') {
      const body=await readJson(req);
      if (!body.ok) {json(res,body.status,{error:body.error});return;}
      try {json(res,200,store.save(body.value));} catch (e) {fail(res,e,'invalid_settings');}
      return;
    }
    // One redeem round trip with an unknown ticket: proves the service key without moving credits.
    // Hidden entirely (404) when the deployment switch is off — the main site leaves no trace.
    if (path==='/api/admin/settings/site-check' && method==='POST') {
      if (!store.capabilities.siteIntegration) {json(res,404,{error:'not_found'});return;}
      json(res,200,await site.probe());return;
    }
    // One minimal chat call with the stored configuration; costs a few tokens by design (like the site probe).
    if (path==='/api/admin/settings/model-check' && method==='POST') {
      const config=store.snapshot().model;
      if (!config) {json(res,200,{ok:false,code:'model_not_configured'});return;}
      const client=new ModelClient(config,options.fetcher??fetch,8000),budget=new Budget();
      try {
        await client.chat([{role:'user',content:'reply with the single word ok'}],budget);
        const call=client.calls.at(-1)!;
        json(res,200,call.responseShapeOk?{ok:true,model:call.returnedModel}:{ok:false,code:'model_unexpected_answer'});
      } catch (e) {
        if (e instanceof HttpFailure) json(res,200,{ok:false,code:e.status===401||e.status===403?'model_rejected':e.status===429?'model_rate_limited':'model_unexpected_answer'});
        else json(res,200,{ok:false,code:'model_unreachable'});
      } finally {budget.close();}
      return;
    }
    // Remote model discovery (GET /models on the configured OpenAI-compatible endpoint, stored key).
    // Read-only; any failure returns a reason code and the admin types the model ID by hand. Reads the
    // saved settings + secrets directly so it works before a model ID has ever been entered.
    if (path==='/api/admin/settings/model-list' && method==='POST') {
      const parsed=await readJson(req);if (!parsed.ok) {json(res,parsed.status,{error:parsed.error});return;}
      const b=parsed.value;
      const saved=store.snapshot().settings.model;
      const override=typeof b?.endpoint==='string'&&b.endpoint.trim()?b.endpoint.trim():'',account=typeof b?.accountId==='string'&&b.accountId.trim()?b.accountId.trim():'';
      let endpoint=override||saved.endpoint;
      const accountId=account||store.secret('cloudflareAccount');
      if (endpoint.includes('{account}')) {
        if (!accountId) {json(res,200,{ok:false,code:'account_required'});return;}
        endpoint=endpoint.replace('{account}',accountId);
      }
      const key=store.secret('modelKey');
      if (!endpoint||!key) {json(res,200,{ok:false,code:'model_not_configured'});return;}
      let base:string;try {base=serviceUrl(endpoint).toString().replace(/\/chat\/completions\/?$/,'').replace(/\/+$/,'');}catch {json(res,200,{ok:false,code:'model_invalid_endpoint'});return;}
      try {
        const r=await fetch(base+'/models',{headers:{authorization:'Bearer '+key},signal:AbortSignal.timeout(10000)});
        if (!r.ok) {json(res,200,{ok:false,code:'remote_list_failed',status:r.status});return;}
        const data=await r.json() as any;
        const models=(Array.isArray(data?.data)?data.data:[]).map((m:any)=>typeof m?.id==='string'&&m.id.length<=180?m.id:null).filter((m:any):m is string=>Boolean(m)).sort();
        json(res,200,{ok:true,models});
      } catch {json(res,200,{ok:false,code:'remote_list_unreachable'});}
      return;
    }
    // SearXNG settings.yml owned by the app: the deployment mounts the same config directory here and
    // into the searxng container. Writing keeps everything outside the managed block (secret included);
    // a restart of the searxng container applies it — SearXNG has no hot reload.
    if (path==='/api/admin/searxng-config' && method==='GET') {json(res,200,await searxngConfigStatus());return;}
    if (path==='/api/admin/searxng-config' && method==='POST') {json(res,200,await writeSearxngConfig());return;}
    if (path==='/api/admin/account' && method==='PUT') {
      const body=await readJson(req);
      if (!body.ok) {json(res,body.status,{error:body.error});return;}
      try {
        await store.changeAdmin(current,body.value);
        // changeAdmin revoked every session; issue a fresh one so the admin is not logged out mid-page.
        const fresh=await store.login(body.value.username,body.value.newPassword,clientKey(req));
        res.setHeader('set-cookie',cookie(fresh.token,secureCookies));json(res,200,{username:fresh.session.username,csrfToken:fresh.session.csrf});
      } catch (e) {fail(res,e,'invalid_credentials');}
      return;
    }
    if (path.startsWith('/api/admin/sources')) {await sourceAdmin(req,res,path,method,current);return;}
    json(res,404,{error:'not_found'});
  };

  // Source administration: the running table lives in SQLite; every write is audited with the session user.
  async function sourceAdmin(req: IncomingMessage,res: ServerResponse,path: string,method: string|undefined,current: Session) {
    const sources=store!.sources,instance=()=>sources.instance();
    const body=async()=>{const b=await readJson(req);if (!b.ok) {json(res,b.status,{error:b.error});return null;}return b.value;};
    const view=()=>({policy:sources.policy(),sourcesVersion:sources.sourcesVersion(),proxyPolicy:sources.proxyMode(),proxyConfig:sources.proxyView(),builtinEngines:BUILTIN_ENGINES,instance:instance(),sources:sources.list(instance())});
    try {
      if (path==='/api/admin/sources' && method==='GET') {json(res,200,view());return;}
      // A brand-new draft: catalog candidates already exist as rows; this is for genuinely new sites.
      if (path==='/api/admin/sources' && method==='POST') {const b=await body();if (b===null)return;json(res,200,sources.create(b,current.username));return;}
      if (path==='/api/admin/sources/policy' && method==='PUT') {const b=await body();if (b===null)return;sources.setExpiresAfterDays(b);json(res,200,sources.policy());return;}
      if (path==='/api/admin/sources/proxy-policy' && method==='PUT') {const b=await body();if (b===null)return;json(res,200,sources.setProxyMode(b));return;}
      // Worker relay endpoint (rsa-edge): host + PROXY_KEY, stored in the DB instead of deployment env.
      if (path==='/api/admin/sources/proxy-config' && method==='PUT') {const b=await body();if (b===null)return;json(res,200,sources.setProxyConfig(b));return;}
      if (path==='/api/admin/sources/check' && method==='POST') {
        // One read-only GET /config against the configured instance; no search, no model call. An unreachable instance is reported, not hidden.
        let live: unknown=null, unreachable=false;
        try {live=await runtime.refreshInstance?.();} catch {unreachable=true;}
        const report=sources.check(await readManifest(),(live ?? instance()) as Instance|null);
        if (unreachable) {report.issues.push({code:'instance_unreachable',detail:'SearXNG /config request failed'});report.ok=false;report.fatal++;}
        json(res,200,report);return;
      }
      if (path==='/api/admin/sources/export' && method==='GET') {res.setHeader('content-disposition','attachment; filename="sources-export.json"');json(res,200,sources.exportFile());return;}
      if (path==='/api/admin/sources/import' && method==='POST') {const b=await body();if (b===null)return;const report=sources.importFile(b,current.username);json(res,200,{report,sources:sources.list(instance())});return;}
      // Cross-source call log; must come before the per-source id match below ('health' is a valid id shape).
      if (path==='/api/admin/sources/health' && method==='GET') {const q=new URL(req.url??'/','http://localhost').searchParams;json(res,200,{entries:sources.healthAll({sourceId:q.get('sourceId')??undefined,outcome:q.get('outcome')??undefined,limit:q.get('limit')?Number(q.get('limit')):undefined})});return;}
      const match=path.match(/^\/api\/admin\/sources\/([A-Za-z0-9-]{1,41})(?:\/(profile|enabled|binding|rating|probe))?$/);
      if (!match) {json(res,404,{error:'not_found'});return;}
      const id=match[1]!,sub=match[2];
      if (!sub && method==='GET') {json(res,200,sources.get(id,instance()));return;}
      if (sub==='profile' && method==='PUT') {const b=await body();if (b===null)return;json(res,200,sources.update(id,b,current.username));return;}
      if (sub==='enabled' && method==='PUT') {const b=await body();if (b===null)return;json(res,200,sources.setEnabled(id,b,current.username));return;}
      if (sub==='binding' && method==='PUT') {const b=await body();if (b===null)return;json(res,200,sources.bind(id,b,current.username));return;}
      if (sub==='rating' && method==='PUT') {const b=await body();if (b===null)return;json(res,200,sources.rate(id,b,current.username));return;}
      if (sub==='probe' && method==='POST') {
        const b=await body();if (b===null)return;
        if (!runtime.probe) {json(res,503,{error:'probe_unavailable'});return;}
        if (active) {json(res,409,{error:'search_in_progress'});return;}
        active=true;
        try {
          const probe=await runtime.probe(id,b?.query) as {status: string;observedCount: number;query: string};
          // Only an observed, in-scope reply verifies a recipe; the admin decides whether to switch the source on afterwards.
          if (probe.status==='verified') sources.recordVerification(id,`受控探针：查询“${probe.query}”返回 ${probe.observedCount} 条，均来自已核对域名`,current.username);
          json(res,200,{probe,source:sources.get(id,instance())});
        } catch (e) {fail(res,e,'probe_failed');} finally {active=false;}
        return;
      }
      json(res,404,{error:'not_found'});
    } catch (e) {fail(res,e,'source_update_failed');}
  }

  const server=createServer(async (req: IncomingMessage,res: ServerResponse) => {
    res.setHeader('x-content-type-options','nosniff');
    res.setHeader('cache-control','no-store');
    res.setHeader('content-security-policy',CSP);
    res.setHeader('referrer-policy','same-origin');
    const address=server.address();const port=address && typeof address==='object'?address.port:0;
    const localHosts=[`127.0.0.1:${port}`,`localhost:${port}`],localOrigins=localHosts.map(h=>`http://${h}`);
    const publicHost=publicOrigin?new URL(publicOrigin).host:null;
    const hosts=publicHost?[...localHosts,publicHost]:localHosts,origins=publicOrigin?[...localOrigins,publicOrigin]:localOrigins;
    if (!hosts.includes(req.headers.host??'')) {json(res,403,{error:'host_not_allowed'});return;}
    if (req.headers.origin && !origins.includes(req.headers.origin)) {json(res,403,{error:'origin_not_allowed'});return;}
    const path=new URL(req.url??'/','http://x').pathname,method=req.method;
    try {
      if (method==='GET' && path==='/health/live') {json(res,200,{status:'live'});}
      else if (method==='GET' && path==='/health/ready') {const r=readiness(),ok=Boolean(r.model&&r.search);json(res,ok?200:503,{status:ok?'ready':'needs_config',model:Boolean(r.model),search:Boolean(r.search)});}
      else if (store && method==='GET' && path==='/api/bootstrap') {json(res,200,await bootstrap(req));}
      else if (method==='POST' && path==='/api/chat/rounds') {await round(req,res);}
      else if (store && path.startsWith('/api/admin/')) {await admin(req,res);}
      else if (method==='GET'||method==='HEAD') {if (staticDir) await serveStatic(res,staticDir,path,method==='HEAD');else json(res,404,{error:'not_found'});}
      else json(res,404,{error:'not_found'});
    } catch {if (!res.headersSent) json(res,500,{error:'server_error'});else res.end();}
  });
  server.requestTimeout=15000;server.headersTimeout=10000;
  return server;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const port=Number(process.env.SEARCH_AGENT_PORT??8798);
  if (!Number.isInteger(port) || port<1024 || port>65535) throw new Error('invalid SEARCH_AGENT_PORT');
  const store=await openStore();
  const runtime=await createRuntime({snapshot:()=>store.snapshot(),sources:store.sources,cursorSecret:createHmac('sha256',store.key).update('resource-search-agent:cursor').digest()});
  const sc=process.env.SECURE_COOKIES,secureCookiesOpt=sc===undefined||sc===''?undefined:sc==='1'||sc==='true';
  const app=createApp({sources:runtime.sources,readiness:runtime.readiness,round:runtime.round,verifyCursor:runtime.verifyCursor,probe:runtime.probe,refreshInstance:runtime.refreshInstance,recipesVersion:runtime.recipesVersion,recipes:runtime.recipes},{store,publicOrigin:process.env.PUBLIC_ORIGIN,secureCookies:secureCookiesOpt,manifestPath:process.env.SEARXNG_MANIFEST_PATH});
  const host=process.env.APP_HOST??'127.0.0.1';
  app.listen(port,host,()=>console.log(`Resource Search Agent: http://${host}:${port}`));
}
