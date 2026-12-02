import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname, sep } from 'node:path';
import { createHash, createHmac } from 'node:crypto';
import { Budget } from './budget.ts';
import { createRuntime } from './runtime.ts';
import { validateRound } from './rounds.ts';
import type { RoundRequest } from './rounds.ts';
import type { EventSink, PilotSource } from './agent.ts';
import { openStore } from './storage.ts';
import type { AppStore, Session } from './storage.ts';
import type { Instance } from './source-store.ts';
import { AppError } from './settings.ts';

export type Readiness = {model: boolean;search: boolean;modelTemporarilyStopped?: boolean};
export type AppRuntime = {sources: PilotSource[] | (() => PilotSource[]);readiness?: () => Readiness;round: (request: RoundRequest,budget: Budget,emit: EventSink) => Promise<unknown>;verifyCursor?: (token: string) => boolean;probe?: (sourceId: string,query: unknown) => Promise<unknown>;refreshInstance?: () => Promise<unknown>;bundleVersion?: string;recipes?: unknown[]};
export type AppOptions = {store?: AppStore|null;staticDir?: string|null;publicOrigin?: string;secureCookies?: boolean;manifestPath?: string|null};

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const COOKIE = 'rsa_session';
const MAX_BODY = 60000;
const TYPES: Record<string,string> = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.txt':'text/plain; charset=utf-8'};
const STATIC_ROOT = fileURLToPath(new URL('../web/dist/', import.meta.url));
const MANIFEST_PATH = fileURLToPath(new URL('../docker/searxng/manifest.json', import.meta.url));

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
  json(res,e instanceof AppError?e.status:500,{error:e instanceof AppError?e.code:fallback});
}

export function createApp(runtime: AppRuntime,options: AppOptions = {}) {
  const store=options.store??null;
  const publicOrigin=options.publicOrigin&&/^https?:\/\//.test(options.publicOrigin)?options.publicOrigin.replace(/\/$/,''):null;
  const secureCookies=options.secureCookies??Boolean(publicOrigin?.startsWith('https://'));
  const staticDir=options.staticDir===undefined?STATIC_ROOT:options.staticDir;
  const manifestPath=options.manifestPath===undefined?MANIFEST_PATH:options.manifestPath;
  // With a store the effective source list is read from SQLite on every call; the test runtime passes a fixed array.
  const activeSources=(): PilotSource[] => typeof runtime.sources==='function'?runtime.sources():runtime.sources;
  const readManifest=async()=>{if (!manifestPath) return null;try {return JSON.parse(await readFile(manifestPath,'utf8')) as {sourceBundleVersion: string};} catch {return null;}};
  let active=false;

  const readiness=(): Readiness => (runtime.readiness?.() ?? {model:true,search:true}) as Readiness;
  const bootstrap=() => {
    const ready=readiness();
    const settings=store?store.view().settings:null;
    const sources=activeSources().filter(s=>s.enabled);
    // Labels offered to the user are only those some enabled source can serve; the rest is reported as a coverage gap.
    const mediaTypes=[...new Set(sources.flatMap(s=>s.mediaTypes))].sort(),tasks=[...new Set(sources.flatMap(s=>s.tasks))].sort();
    return {siteName:settings?.siteName??'资源搜索',access:settings?.access??'public',readiness:{model:Boolean(ready.model),search:Boolean(ready.search)},sitesPerRound:settings?.search.sitesPerRound??3,labels:{mediaTypes,tasks},sources:sources.map(s=>({id:s.id,name:s.name,mediaTypes:s.mediaTypes,tasks:s.tasks}))};
  };
  const session=(req: IncomingMessage): Session|null => store?store.session(parseCookies(req.headers.cookie)[COOKIE]):null;
  const csrf=(req: IncomingMessage,s: Session) => req.headers['x-csrf-token']===s.csrf;
  const clientKey=(req: IncomingMessage) => createHash('sha256').update(req.socket.remoteAddress??'unknown').digest('hex');
  // A round submitted twice with the same roundId and the same content (double click, reconnect) replays the stored
  // outcome instead of running upstream queries again. Bounded and short-lived; a different body under the same id is refused.
  const REPLAY_MS=10*60*1000,replays=new Map<string,{fingerprint: string;at: number;result: unknown}>();
  const remember=(roundId: string,fingerprint: string,result: unknown) => {
    replays.set(roundId,{fingerprint,at:Date.now(),result});
    while (replays.size>50) replays.delete(replays.keys().next().value!);
  };

  const round: Handler = async (req,res) => {
    if (req.headers['content-type']?.split(';')[0].trim()!=='application/json') {json(res,415,{error:'json_required'});return;}
    if (store && store.view().settings.access==='admin' && !session(req)) {json(res,403,{error:'admin_only'});return;}
    const ready=readiness();
    if (!ready.model||!ready.search) {json(res,503,{error:!ready.model?'model_not_configured':'search_not_configured'});return;}
    if (active) {json(res,409,{error:'search_in_progress'});return;}
    active=true;
    let budget: Budget|null=null;
    try {
      const body=await readJson(req);
      if (!body.ok) {json(res,body.status,{error:body.error});return;}
      let request: RoundRequest;
      try {request=validateRound(body.value,activeSources(),token=>runtime.verifyCursor?runtime.verifyCursor(token):true);}catch (e) {json(res,e instanceof AppError?e.status:400,{error:e instanceof AppError?e.code:'invalid_round_request'});return;}
      const {roundId,...content}=request,fingerprint=createHash('sha256').update(JSON.stringify(content)).digest('hex');
      const prior=replays.get(roundId);
      if (prior) {
        if (prior.fingerprint!==fingerprint) {json(res,409,{error:'round_id_reused'});return;}
        if (Date.now()-prior.at<REPLAY_MS) {
          res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','x-accel-buffering':'no'});res.flushHeaders();
          res.write(`event: progress\ndata: ${JSON.stringify({stage:'replay',message:'返回本次轮次已有的结果，未重新查询'})}\n\n`);
          res.write(`event: result\ndata: ${JSON.stringify(prior.result)}\n\n`);res.end();return;
        }
        replays.delete(roundId);
      }
      res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','x-accel-buffering':'no'});res.flushHeaders();
      const caller=new AbortController();res.on('close',()=>caller.abort());budget=new Budget({totalMs:60000},caller.signal);
      const send=(event: string,data: unknown) => {if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);};
      const result=await runtime.round(request,budget,event => send('progress',event));
      if (result && typeof result==='object' && (result as {execution?: string}).execution!=='cancelled') remember(roundId,fingerprint,result);
      send('result',result);res.end();
    } catch (e) {
      if (!res.headersSent) json(res,e instanceof AppError?e.status:500,{error:e instanceof AppError?e.code:'search_failed'});
      else if (!res.destroyed) {res.write(`event: error\ndata: ${JSON.stringify({error:e instanceof AppError?e.code:'search_failed'})}\n\n`);res.end();}
    } finally {budget?.close();active=false;}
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
    const view=()=>({policy:sources.policy(),bundleVersion:runtime.bundleVersion??sources.bundle.version,recipes:runtime.recipes??sources.bundle.recipes,instance:instance(),sources:sources.list(instance())});
    try {
      if (path==='/api/admin/sources' && method==='GET') {json(res,200,view());return;}
      if (path==='/api/admin/sources/policy' && method==='PUT') {const b=await body();if (b===null)return;sources.setExpiresAfterDays(b);json(res,200,sources.policy());return;}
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
      else if (store && method==='GET' && path==='/api/bootstrap') {json(res,200,bootstrap());}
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
  const app=createApp({sources:runtime.sources,readiness:runtime.readiness,round:runtime.round,verifyCursor:runtime.verifyCursor,probe:runtime.probe,refreshInstance:runtime.refreshInstance,bundleVersion:runtime.bundleVersion,recipes:runtime.recipes},{store,publicOrigin:process.env.PUBLIC_ORIGIN,secureCookies:process.env.APP_SECURE_COOKIES==='1'?true:undefined,manifestPath:process.env.SEARXNG_MANIFEST_PATH});
  const host=process.env.APP_HOST??'127.0.0.1';
  app.listen(port,host,()=>console.log(`Resource Search Agent: http://${host}:${port}`));
}
