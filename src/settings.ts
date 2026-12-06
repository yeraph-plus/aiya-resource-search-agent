import type { ModelConfig } from './config.ts';
export type Access = 'admin' | 'public' | 'core';
export type SiteSettings = {serviceUrl: string; loginUrl: string; pricePerRound: number};
export type JsonMode = 'prompt' | 'json_object';
export type TokenLimitParam = 'max_tokens' | 'max_completion_tokens';
export type ModelSettings = {preset: string; endpoint: string; model: string; jsonMode: JsonMode; tokenLimitParam: TokenLimitParam; reasoningEffort: string; timeoutMs: number; maxOutputTokens: number};
export type Settings = {
  siteName: string; access: Access;
  model: ModelSettings;
  search: {baseUrl: string; language: string; timeoutMs: number; sitesPerRound: number};
  // Main-site association (core mode): the WordPress origin serving aiya/integrations/v1, the front-site page
  // where visitors sign in, and the price of one round that actually queries sources.
  site: SiteSettings;
};
// OpenAI-compatible provider templates. Values are defaults the admin can override; none of the
// unverified presets is presented as tested. {account} in an endpoint is substituted with the
// account secret at request time (Cloudflare's per-account gateway path). No preset ships a model
// list: the admin UI fetches the platform's GET /models remotely and falls back to manual entry.
export type ModelPreset = {id: string; label: string; endpoint: string; jsonMode: JsonMode; tokenLimitParam: TokenLimitParam; needsAccount?: boolean; local?: boolean; note: string};
export const MODEL_PRESETS: ModelPreset[] = [
  {id: 'custom', label: '自定义（OpenAI 兼容）', endpoint: '', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', note: '填 /v1/chat/completions 的完整地址或其 base URL'},
  {id: 'groq', label: 'Groq', endpoint: 'https://api.groq.com/openai/v1/chat/completions', jsonMode: 'json_object', tokenLimitParam: 'max_tokens', note: '模板未实测'},
  {id: 'cloudflare', label: 'Cloudflare Workers AI', endpoint: 'https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_completion_tokens', needsAccount: true, note: '需要账号 ID；@cf/qwen/qwen3.8-27b 已实测'},
  {id: 'nvidia-nim', label: 'NVIDIA NIM（托管）', endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', note: '模板未实测'},
  {id: 'openrouter', label: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', note: '模板未实测'},
  {id: 'deepseek', label: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1/chat/completions', jsonMode: 'json_object', tokenLimitParam: 'max_tokens', note: '模板未实测'},
  {id: 'siliconflow', label: 'SiliconFlow 硅基流动', endpoint: 'https://api.siliconflow.cn/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', note: '模板未实测'},
  {id: 'moonshot', label: 'Moonshot Kimi', endpoint: 'https://api.moonshot.cn/v1/chat/completions', jsonMode: 'json_object', tokenLimitParam: 'max_tokens', note: '模板未实测'},
  {id: 'local-openai', label: '本地 vLLM／Ollama／NIM 容器', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', local: true, note: '仅回环或容器内网地址；模板未实测'},
];
export const PRESET_IDS = MODEL_PRESETS.map(p => p.id);
export type SecretName = 'modelKey' | 'cloudflareAccount' | 'searchToken' | 'siteServiceKey';
export const SECRET_NAMES: SecretName[] = ['modelKey','cloudflareAccount','searchToken','siteServiceKey'];
export type Secrets = Record<SecretName,string>;
// Deployment-level switches. The main-site association is hidden unless the deployer enables it; the session
// cookie name matches the main site's front end (aiya_session, scoped to the registrable root).
export type Capabilities = {siteIntegration: boolean; sessionCookie: string};
export const DEFAULT_CAPABILITIES: Capabilities = {siteIntegration: false, sessionCookie: 'aiya_session'};
export class AppError extends Error {
  status: number; code: string; details: Record<string, unknown>;
  constructor(status: number, code: string, details: Record<string, unknown> = {}) {super(code);this.status=status;this.code=code;this.details=details;}
}
// core without the deployment switch never falls back to free visitors: it closes like admin.
export function effectiveAccess(access: Access, capabilities: Capabilities): Access {return access === 'core' && !capabilities.siteIntegration ? 'admin' : access;}
export const DEFAULT_SITE: SiteSettings = {serviceUrl: '', loginUrl: '', pricePerRound: 1};
export const MAX_PRICE_PER_ROUND = 100000;
export function siteComplete(settings: Settings, secrets: Secrets): boolean {return Boolean(settings.site.serviceUrl && settings.site.loginUrl && secrets.siteServiceKey);}
function invalid(): never {throw new AppError(400,'invalid_settings');}
function text(value: unknown, max: number, empty = true): string {
  if (typeof value!=='string' || value.length>max || /[\x00-\x1f\x7f]/.test(value) || (!empty&&!value.trim())) invalid();
  return value.trim();
}
function integer(value: unknown,min: number,max: number) {
  if (typeof value!=='number'||!Number.isInteger(value)||value<min||value>max) invalid();return value;
}
function keys(value: any, names: string[]) {
  if (!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!names.includes(k))||names.some(k=>!Object.hasOwn(value,k))) invalid();
}
export function serviceUrl(value: string, localHttp = true) {
  let url: URL;try {url=new URL(value);}catch {invalid();}
  if (url!.username||url!.password||url!.hash||url!.search||!['http:','https:'].includes(url!.protocol)) invalid();
  if (!localHttp&&url!.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(url!.hostname)) invalid();
  return url!;
}
export function validateSettings(raw: any): Settings {
  keys(raw,['siteName','access','model','search','site']);
  // Rows written before R3-G carry a provider enum instead of preset/endpoint; they are not migrated
  // (no compatibility), the model section simply reads as unconfigured via the storage load path.
  keys(raw.model,['preset','endpoint','model','jsonMode','tokenLimitParam','reasoningEffort','timeoutMs','maxOutputTokens']);
  // Rows written before R3-C carry no sitesPerRound; they read as the default instead of failing validation.
  const searchRaw={...raw.search,sitesPerRound:raw.search?.sitesPerRound===undefined?DEFAULT_SITES_PER_ROUND:raw.search.sitesPerRound};
  keys(searchRaw,['baseUrl','language','timeoutMs','sitesPerRound']);
  // Rows written before R3-D carry no site block.
  const siteRaw={...DEFAULT_SITE,...raw.site};
  keys(siteRaw,['serviceUrl','loginUrl','pricePerRound']);
  const siteName=text(raw.siteName,80,false);
  if (!['admin','public','core'].includes(raw.access)||!PRESET_IDS.includes(raw.model.preset)||!['prompt','json_object'].includes(raw.model.jsonMode)||!['max_tokens','max_completion_tokens'].includes(raw.model.tokenLimitParam)) invalid();
  const model=text(raw.model.model,180), reasoningEffort=text(raw.model.reasoningEffort,20);
  const endpoint=text(raw.model.endpoint,500);
  if (endpoint) {
    // The Cloudflare template carries an {account} placeholder inside the path; validate the shape with a stand-in.
    serviceUrl(endpoint.replace('{account}','account'),false);
  }
  if (reasoningEffort&&!['none','minimal','low','medium','high','xhigh','max'].includes(reasoningEffort)) invalid();
  if (endpoint) serviceUrl(endpoint,false);
  let baseUrl=text(raw.search.baseUrl,500);if(baseUrl){const u=serviceUrl(baseUrl);if(!u.pathname.endsWith('/'))u.pathname+='/';baseUrl=u.href;}
  const language=text(searchRaw.language,20,false);if(!/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/.test(language)) invalid();
  // The service URL receives the service key, so plain HTTP is accepted on loopback only, like the model endpoint.
  // The service URL is an origin (paths are appended), the login URL is kept whole.
  const httpsUrl=(value: unknown)=>{const raw=text(value,500);return raw?serviceUrl(raw,false).href:'';};
  return {siteName,access:raw.access,model:{preset:raw.model.preset,model,endpoint,jsonMode:raw.model.jsonMode,tokenLimitParam:raw.model.tokenLimitParam,reasoningEffort,timeoutMs:integer(raw.model.timeoutMs,1000,45000),maxOutputTokens:integer(raw.model.maxOutputTokens,200,1800)},search:{baseUrl,language,timeoutMs:integer(searchRaw.timeoutMs,1000,15000),sitesPerRound:integer(searchRaw.sitesPerRound,1,MAX_SITES_PER_ROUND)},site:{serviceUrl:httpsUrl(siteRaw.serviceUrl).replace(/\/$/,''),loginUrl:httpsUrl(siteRaw.loginUrl),pricePerRound:integer(siteRaw.pricePerRound,0,MAX_PRICE_PER_ROUND)}};
}
export const DEFAULT_MODEL: ModelSettings = {preset: 'custom', endpoint: '', model: '', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', reasoningEffort: '', timeoutMs: 45000, maxOutputTokens: 1800};
export const DEFAULT_SITES_PER_ROUND=3,MAX_SITES_PER_ROUND=5;
export function initialSettings(env: Record<string,string|undefined>) {
  const settings: Settings={siteName:'资源搜索',access:'admin',model:{...DEFAULT_MODEL},search:{baseUrl:'',language:'auto',timeoutMs:6000,sitesPerRound:DEFAULT_SITES_PER_ROUND},site:{...DEFAULT_SITE}};
  const secrets: Secrets={modelKey:'',cloudflareAccount:'',searchToken:'',siteServiceKey:''};
  settings.model.preset=PRESET_IDS.includes((env.MODEL_PRESET??'').trim())?(env.MODEL_PRESET as string).trim():'custom';
  settings.model.endpoint=(env.MODEL_ENDPOINT??'').trim();
  settings.model.model=(env.MODEL_NAME??'').trim();
  secrets.modelKey=(env.MODEL_API_KEY??'').trim();
  secrets.cloudflareAccount=(env.MODEL_ACCOUNT_ID??'').trim();
  settings.model.jsonMode=env.MODEL_JSON_MODE==='json_object'?'json_object':'prompt';
  settings.model.reasoningEffort=(env.MODEL_REASONING_EFFORT??'').trim();
  settings.search.baseUrl=(env.SEARXNG_BASE_URL??'').trim();settings.search.language=(env.SEARXNG_LANGUAGE??'auto').trim();
  secrets.searchToken=(env.SEARXNG_ACCESS_TOKEN??'').trim();
  // Main-site association deployment constants (AIYA_CORE_*): first-boot seed only, editable in /admin/ afterwards.
  settings.site.serviceUrl=(env.AIYA_CORE_BASE_URL??'').trim();
  secrets.siteServiceKey=(env.AIYA_CORE_SERVICE_KEY??'').trim();
  // Invalid legacy env must not prevent opening the setup page. Never echo values.
  try {return {settings:validateSettings(settings),secrets:validateSecrets(secrets)};}catch {return {settings:validateSettings({...settings,model:{...settings.model,model:'',reasoningEffort:''},search:{baseUrl:'',language:'auto',timeoutMs:6000,sitesPerRound:DEFAULT_SITES_PER_ROUND}}),secrets:{modelKey:'',cloudflareAccount:'',searchToken:'',siteServiceKey:''} as Secrets};}
}
export function validateSecrets(raw: Secrets): Secrets {
  const out={} as Secrets;
  for(const name of SECRET_NAMES){out[name]=text(raw[name],4096);if(name==='cloudflareAccount'&&out[name]&&!/^[a-fA-F0-9]{32}$/.test(out[name]))invalid();
    // The service key travels in an Authorization header: no whitespace inside it.
    if(name==='siteServiceKey'&&/\s/.test(out[name]))invalid();}
  return out;
}
export function runtimeConfig(settings: Settings,secrets: Secrets,capabilities: Capabilities = DEFAULT_CAPABILITIES) {
  let model: ModelConfig|null=null;
  if(settings.model.model&&secrets.modelKey&&settings.model.endpoint&&(settings.model.preset!=='cloudflare'||secrets.cloudflareAccount)) {
    model={preset:settings.model.preset,endpoint:settings.model.endpoint,key:secrets.modelKey,model:settings.model.model,tokenLimitParam:settings.model.tokenLimitParam,jsonMode:settings.model.jsonMode,reasoningEffort:settings.model.reasoningEffort||undefined,account:secrets.cloudflareAccount||undefined,maxOutputTokens:settings.model.maxOutputTokens};
  }
  const search=settings.search.baseUrl?{base:new URL(settings.search.baseUrl),engines:[] as string[],language:settings.search.language,timeoutMs:settings.search.timeoutMs,token:secrets.searchToken}:null;
  const access=effectiveAccess(settings.access,capabilities);
  // Only a live core mode yields a site configuration; an incomplete one stays null so charged search fails closed.
  const site=access==='core'&&settings.site.serviceUrl&&secrets.siteServiceKey?{serviceUrl:settings.site.serviceUrl,serviceKey:secrets.siteServiceKey,loginUrl:settings.site.loginUrl,pricePerRound:settings.site.pricePerRound}:null;
  return {model,search,modelTimeoutMs:settings.model.timeoutMs,sitesPerRound:settings.search.sitesPerRound,access,site};
}
