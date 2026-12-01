import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { Budget } from './budget.ts';
import { createRuntime } from './runtime.ts';
import { validateRequest } from './agent.ts';
import type { AgentRequest, EventSink, PilotSource } from './agent.ts';
import { openStore } from './storage.ts';
import type { AppStore, Session } from './storage.ts';
import { AppError } from './settings.ts';

export type Readiness = {model: boolean;search: boolean;modelTemporarilyStopped?: boolean};
export type AppRuntime = {sources: PilotSource[];status: () => unknown;readiness?: () => Readiness;run: (request: AgentRequest,budget: Budget,emit: EventSink) => Promise<unknown>};
export type AppOptions = {store?: AppStore|null;staticDir?: string|null;publicOrigin?: string;secureCookies?: boolean};

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const COOKIE = 'rsa_session';
const MAX_BODY = 60000;
const TYPES: Record<string,string> = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.txt':'text/plain; charset=utf-8'};
const STATIC_ROOT = fileURLToPath(new URL('../web/dist/', import.meta.url));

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
  let active=false;

  const readiness=(): Readiness => (runtime.readiness?.() ?? {model:true,search:true}) as Readiness;
  const bootstrap=() => {
    const ready=readiness();
    const settings=store?store.view().settings:null;
    return {siteName:settings?.siteName??'资源搜索',access:settings?.access??'public',readiness:{model:Boolean(ready.model),search:Boolean(ready.search)},sources:runtime.sources.filter(s=>s.enabled).map(s=>({id:s.id,name:s.name}))};
  };
  const session=(req: IncomingMessage): Session|null => store?store.session(parseCookies(req.headers.cookie)[COOKIE]):null;
  const csrf=(req: IncomingMessage,s: Session) => req.headers['x-csrf-token']===s.csrf;
  const clientKey=(req: IncomingMessage) => createHash('sha256').update(req.socket.remoteAddress??'unknown').digest('hex');

  const search: Handler = async (req,res) => {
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
      let request: AgentRequest;
      try {request=validateRequest(body.value,runtime.sources);}catch {json(res,400,{error:'invalid_search_request'});return;}
      res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','x-accel-buffering':'no'});res.flushHeaders();
      const caller=new AbortController();res.on('close',()=>caller.abort());budget=new Budget({totalMs:60000},caller.signal);
      const send=(event: string,data: unknown) => {if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);};
      const result=await runtime.run(request,budget,event => send('progress',event));
      send('result',result);res.end();
    } catch {
      if (!res.headersSent) json(res,500,{error:'search_failed'});
      else if (!res.destroyed) {res.write('event: error\ndata: {"error":"search_failed"}\n\n');res.end();}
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
    json(res,404,{error:'not_found'});
  };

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
      else if (method==='GET' && path==='/api/status') {json(res,200,runtime.status());}
      else if (method==='POST' && path==='/api/search') {await search(req,res);}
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
  const runtime=await createRuntime({snapshot:()=>store.snapshot()});
  const app=createApp({sources:runtime.sources,status:runtime.status,readiness:runtime.readiness,run:runtime.run},{store,publicOrigin:process.env.PUBLIC_ORIGIN,secureCookies:process.env.APP_SECURE_COOKIES==='1'?true:undefined});
  const host=process.env.APP_HOST??'127.0.0.1';
  app.listen(port,host,()=>console.log(`Resource Search Agent: http://${host}:${port}`));
}
