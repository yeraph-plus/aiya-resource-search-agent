import type { ModelConfig } from './config.ts';
export type Settings = {
  siteName: string; access: 'admin' | 'public';
  model: {provider: 'groq' | 'cloudflare'; model: string; endpoint: string; jsonMode: 'prompt' | 'json_object'; reasoningEffort: string; timeoutMs: number; maxOutputTokens: number};
  search: {baseUrl: string; language: string; timeoutMs: number; sitesPerRound: number};
};
export type SecretName = 'modelKey' | 'cloudflareAccount' | 'searchToken';
export const SECRET_NAMES: SecretName[] = ['modelKey','cloudflareAccount','searchToken'];
export type Secrets = Record<SecretName,string>;
export class AppError extends Error {
  status: number; code: string;
  constructor(status: number, code: string) {super(code);this.status=status;this.code=code;}
}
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
  keys(raw,['siteName','access','model','search']);
  keys(raw.model,['provider','model','endpoint','jsonMode','reasoningEffort','timeoutMs','maxOutputTokens']);
  // Rows written before R3-C carry no sitesPerRound; they read as the default instead of failing validation.
  const searchRaw={...raw.search,sitesPerRound:raw.search?.sitesPerRound===undefined?DEFAULT_SITES_PER_ROUND:raw.search.sitesPerRound};
  keys(searchRaw,['baseUrl','language','timeoutMs','sitesPerRound']);
  const siteName=text(raw.siteName,80,false);
  if (!['admin','public'].includes(raw.access)||!['groq','cloudflare'].includes(raw.model.provider)||!['prompt','json_object'].includes(raw.model.jsonMode)) invalid();
  const model=text(raw.model.model,180), endpoint=text(raw.model.endpoint,500),reasoningEffort=text(raw.model.reasoningEffort,20);
  if (reasoningEffort&&!['none','minimal','low','medium','high','xhigh','max'].includes(reasoningEffort)) invalid();
  if (endpoint) serviceUrl(endpoint,false);
  let baseUrl=text(raw.search.baseUrl,500);if(baseUrl){const u=serviceUrl(baseUrl);if(!u.pathname.endsWith('/'))u.pathname+='/';baseUrl=u.href;}
  const language=text(searchRaw.language,20,false);if(!/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/.test(language)) invalid();
  return {siteName,access:raw.access,model:{provider:raw.model.provider,model,endpoint,jsonMode:raw.model.jsonMode,reasoningEffort,timeoutMs:integer(raw.model.timeoutMs,1000,45000),maxOutputTokens:integer(raw.model.maxOutputTokens,200,1800)},search:{baseUrl,language,timeoutMs:integer(searchRaw.timeoutMs,1000,15000),sitesPerRound:integer(searchRaw.sitesPerRound,1,MAX_SITES_PER_ROUND)}};
}
export const DEFAULT_SITES_PER_ROUND=3,MAX_SITES_PER_ROUND=5;
export function initialSettings(env: Record<string,string|undefined>) {
  const settings: Settings={siteName:'资源搜索',access:'admin',model:{provider:env.MODEL_PROVIDER==='cloudflare'?'cloudflare':'groq',model:'',endpoint:'',jsonMode:'prompt',reasoningEffort:'',timeoutMs:45000,maxOutputTokens:1800},search:{baseUrl:'',language:'auto',timeoutMs:6000,sitesPerRound:DEFAULT_SITES_PER_ROUND}};
  const secrets: Secrets={modelKey:'',cloudflareAccount:'',searchToken:''};
  const provider=settings.model.provider;
  settings.model.model=(env[provider==='groq'?'GROQ_MODEL':'CLOUDFLARE_MODEL']??'').trim();
  secrets.modelKey=(env[provider==='groq'?'GROQ_API_KEY':'CLOUDFLARE_API_TOKEN']??'').trim();
  secrets.cloudflareAccount=(env.CLOUDFLARE_ACCOUNT_ID??'').trim();
  settings.model.jsonMode=env.MODEL_JSON_MODE==='json_object'?'json_object':'prompt';
  settings.model.reasoningEffort=(env.MODEL_REASONING_EFFORT??'').trim();
  settings.search.baseUrl=(env.SEARXNG_BASE_URL??'').trim();settings.search.language=(env.SEARXNG_LANGUAGE??'auto').trim();
  secrets.searchToken=(env.SEARXNG_ACCESS_TOKEN??'').trim();
  // Invalid legacy env must not prevent opening the setup page. Never echo values.
  try {return {settings:validateSettings(settings),secrets:validateSecrets(secrets)};}catch {return {settings:validateSettings({...settings,model:{...settings.model,model:'',reasoningEffort:''},search:{baseUrl:'',language:'auto',timeoutMs:6000,sitesPerRound:DEFAULT_SITES_PER_ROUND}}),secrets:{modelKey:'',cloudflareAccount:'',searchToken:''} as Secrets};}
}
export function validateSecrets(raw: Secrets): Secrets {
  const out={} as Secrets;
  for(const name of SECRET_NAMES){out[name]=text(raw[name],4096);if(name==='cloudflareAccount'&&out[name]&&!/^[a-fA-F0-9]{32}$/.test(out[name]))invalid();}
  return out;
}
export function runtimeConfig(settings: Settings,secrets: Secrets) {
  let model: ModelConfig|null=null;
  if(settings.model.model&&secrets.modelKey&&(settings.model.provider!=='cloudflare'||secrets.cloudflareAccount)) {
    model={provider:settings.model.provider,key:secrets.modelKey,model:settings.model.model,jsonMode:settings.model.jsonMode,reasoningEffort:settings.model.reasoningEffort||undefined,account:secrets.cloudflareAccount||undefined,maxOutputTokens:settings.model.maxOutputTokens};
  }
  const search=settings.search.baseUrl?{base:new URL(settings.search.baseUrl),engines:[] as string[],language:settings.search.language,timeoutMs:settings.search.timeoutMs,token:secrets.searchToken}:null;
  return {model,search,modelTimeoutMs:settings.model.timeoutMs,sitesPerRound:settings.search.sitesPerRound};
}
