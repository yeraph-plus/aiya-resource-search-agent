// Browser-side mirrors of src/server.ts, src/settings.ts, src/source-store.ts, src/rounds.ts and src/site.ts.
export type Access = 'admin' | 'public' | 'core';
// Present only while core mode is live. identity comes from the main site's session cookie; balance is a read-only figure.
export type SiteBootstrap = { configured: boolean; available: boolean; loginUrl: string; pricePerRound: number; identity: { userId: number; displayName: string } | null; balance: number | null; disabled?: boolean };
export type Bootstrap = {
  siteName: string;
  access: Access;
  admin: boolean;
  readiness: { model: boolean; search: boolean };
  sitesPerRound: number;
  labels: { mediaTypes: string[]; forms: string[] };
  sources: { id: string; name: string; mediaTypes: string[]; forms: string[]; note: string }[];
  site?: SiteBootstrap | null;
};

export type SecretView = { configured: boolean; suffix: string };
export type SecretEdit = { value: string; clear: boolean };
export type Settings = {
  siteName: string;
  access: Access;
  model: {
    preset: string;
    model: string;
    endpoint: string;
    jsonMode: 'prompt' | 'json_object';
    tokenLimitParam: 'max_tokens' | 'max_completion_tokens';
    reasoningEffort: string;
    timeoutMs: number;
    maxOutputTokens: number;
  };
  search: { baseUrl: string; language: string; timeoutMs: number; sitesPerRound: number };
  site: { serviceUrl: string; loginUrl: string; pricePerRound: number };
};
export type ModelPreset = { id: string; label: string; endpoint: string; jsonMode: 'prompt' | 'json_object'; tokenLimitParam: 'max_tokens' | 'max_completion_tokens'; needsAccount?: boolean; local?: boolean; models: string[]; note: string };
// Mirrors MODEL_PRESETS in src/settings.ts.
export const MODEL_PRESETS: ModelPreset[] = [
  { id: 'custom', label: '自定义（OpenAI 兼容）', endpoint: '', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', models: [], note: '填 /v1/chat/completions 的完整地址或其 base URL' },
  { id: 'groq', label: 'Groq', endpoint: 'https://api.groq.com/openai/v1/chat/completions', jsonMode: 'json_object', tokenLimitParam: 'max_tokens', models: ['llama-3.3-70b-versatile'], note: '模板未实测' },
  { id: 'cloudflare', label: 'Cloudflare Workers AI', endpoint: 'https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_completion_tokens', needsAccount: true, models: ['@cf/qwen/qwen3.8-27b'], note: '需要账号 ID；@cf/qwen/qwen3.8-27b 已实测' },
  { id: 'nvidia-nim', label: 'NVIDIA NIM（托管）', endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', models: ['z-ai/glm-5.3-flash', 'nvidia/nemotron-3.5-lightning-30b-a3b'], note: '模板未实测' },
  { id: 'openrouter', label: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', models: [], note: '模板未实测' },
  { id: 'deepseek', label: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1/chat/completions', jsonMode: 'json_object', tokenLimitParam: 'max_tokens', models: ['deepseek-chat'], note: '模板未实测' },
  { id: 'siliconflow', label: 'SiliconFlow 硅基流动', endpoint: 'https://api.siliconflow.cn/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', models: [], note: '模板未实测' },
  { id: 'moonshot', label: 'Moonshot Kimi', endpoint: 'https://api.moonshot.cn/v1/chat/completions', jsonMode: 'json_object', tokenLimitParam: 'max_tokens', models: ['kimi-k2'], note: '模板未实测' },
  { id: 'local-openai', label: '本地 vLLM／Ollama／NIM 容器', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', jsonMode: 'prompt', tokenLimitParam: 'max_tokens', local: true, models: [], note: '仅回环或容器内网地址；模板未实测' },
];
export type SecretName = 'modelKey' | 'cloudflareAccount' | 'searchToken' | 'siteServiceKey';
export type SettingsView = {
  version: number;
  settings: Settings;
  secrets: Record<SecretName, SecretView>;
  readiness: { model: boolean; search: boolean; site: boolean };
  capabilities: { siteIntegration: boolean };
};
export type SettingsSave = { expectedVersion: number; settings: Settings; secrets: Partial<Record<SecretName, SecretEdit>> };
export type SessionView = { username: string; csrfToken: string };

// Labels are optional explicit conditions next to the input; unset means the model decides.
export type Labels = { mediaTypes: string[]; forms: string[] };
export type ChatMessage = { role: 'user' | 'assistant'; content: string };
export type RoundBody = { roundId: string; messages: ChatMessage[]; mediaTypes?: string[]; forms?: string[]; cursor?: string };
export type Attempt = { sourceId: string; status: 'succeeded' | 'empty' | 'failed' | 'attempted' };
export type Progress = { state: 'first' | 'continued' | 'adjusted' | 'reset'; queried: Attempt[]; total: number; remaining: number; exhausted: boolean; resetReason: string | null };
export type Ranking = { titleMatch: 'exact' | 'contains' | 'other'; modelRelevant: boolean; sourceQuality: { status: string; score: number; coverage: number } };
export type Card = { sourceId: string; title: string; url: string; snippet?: string; ranking?: Ranking };
// charge is null outside core mode. free: nothing was charged; charged/duplicate: the round was paid;
// refused/unknown: nothing was searched (see reason).
export type Charge = { status: 'free' | 'charged' | 'duplicate' | 'refused' | 'unknown'; price: number; balance: number | null; reason?: string };
export type RoundResult = {
  roundId: string;
  traceId: string;
  status: string;
  reason?: string;
  execution?: string;
  results?: Card[];
  intent?: { subject?: string; mediaTypes?: string[]; forms?: string[] };
  reviewStatus?: string;
  tasks?: { sourceId: string; query: string; status: string }[];
  failures?: { sourceId: string; kind: string }[];
  attempted?: Attempt[];
  progress?: Progress;
  cursor?: string | null;
  sitesPerRound?: number;
  candidateCounts?: { retainedUnique: number; displayed: number; omittedByDisplayLimit: number };
  charge?: Charge | null;
};

export type ProgressEvent = { stage?: string; message?: string; sourceId?: string };
export type StreamEvent = { type: 'progress'; data: ProgressEvent } | { type: 'result'; data: RoundResult } | { type: 'error'; data: { error?: string } };

export type SourceState = 'catalog_only' | 'recipe_pending' | 'engine_missing' | 'verification_pending' | 'ready' | 'cooling_down' | 'disabled';
export type SourceAssessment = { state: SourceState; detail: string | null; executable: boolean; coolingUntil: number };
export type Quality = { sourceId: string; status: string; score: number; measuredScore: number | null; coverage: number; reviewedOn: string | null; expiresOn: string | null; basis: string };
export type SourceView = {
  id: string; name: string; hosts: string[]; urls: string[];
  mediaTypes: string[]; forms: string[]; general: boolean;
  priority: number; access: string;
  engine: string | null; allowedHosts: string[]; recipeVersion: string | null; proxy: 'cf' | null;
  verifiedRecipeVersion: string | null; verifiedOn: string | null; verifiedBy: string | null; verifiedEvidence: string | null;
  desiredEnabled: boolean; profileConfirmed: boolean; origin: string; note: string; createdAt: number; updatedAt: number;
  assessment: SourceAssessment; recipe: SourceRecipe | null; quality: Quality;
};
export type XpathDefinition = { searchUrl: string; resultsXpath: string; urlXpath: string; titleXpath: string; contentXpath: string; shortcut: string };
export type SourceRecipe = { kind: 'builtin' | 'xpath'; engineName: string; definition?: XpathDefinition };
export type RatingProfile = { reviewedOn: string | null; reviewer: string | null; basis: string; evidence: string[]; note: string; values: Record<string, number | null> };
export type AuditEntry = { id: number; sourceId: string; at: number; actor: string; action: string; before: unknown; after: unknown };
export type HealthEntry = { outcome: string; engine: string | null; recipeVersion: string | null; at: number };
export type SourceDetail = SourceView & { rating: RatingProfile | null; audit: AuditEntry[]; health: HealthEntry[] };
export type InstanceView = { registered: string[]; version: string | null; checkedAt: number; url: string };
export type SourcesView = { policy: { dimensions: Record<string, { label: string; weight: number; anchors: string[] }>; neutralValue: number; expiresAfterDays: number }; sourcesVersion: string; builtinEngines: string[]; instance: InstanceView | null; sources: SourceView[] };
export type CheckReport = { ok: boolean; fatal: number; sourcesVersion: string; manifestVersion: string | null; instance: InstanceView | null; issues: { code: string; sourceId?: string; detail: string }[] };
export type ProbeResult = { sourceId: string; engine: string; query: string; status: 'verified' | 'failed'; reason: string | null; observedCount: number; rejected: number; engineFailures: number; results: { title: string; url: string }[]; instanceVersion: string | null };
export type SourceProfileSave = { name: string; mediaTypes: string[]; forms: string[]; general: boolean; priority: number; note: string };
export type SourceBindingSave = { engine: string | null; allowedHosts: string[]; definition?: XpathDefinition; proxy?: 'cf' | null };
export type SourceCreateSave = { id: string; name: string; hosts: string[]; urls?: string[]; note?: string };
export type SearxngConfigView = { available: boolean; fileExists?: boolean; matches?: boolean; recipeVersion?: string };

export const MEDIA_LABELS: Record<string, string> = { anime: '动漫', film: '电影', series: '剧集', game: '游戏', comic: '漫画', book: '图书', audio: '音频', gallery: '图集', software: '软件' };
// One flat tag layer (R3-H): the same vocabulary the backend uses for source profiles, hits and intents.
export const FORM_LABELS: Record<string, string> = { info: '信息页', official: '官方入口', full_work: '完整作品', subtitle: '字幕', patch: '补丁', mod: '模组', collection: '合集', play: '在线播放', magnet: '磁力下载', netdisk: '网盘下载', store: '商店页面' };
export const ALL_MEDIA = Object.keys(MEDIA_LABELS);
