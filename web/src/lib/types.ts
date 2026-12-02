// Browser-side mirrors of src/server.ts, src/settings.ts, src/source-store.ts and src/rounds.ts.
export type Bootstrap = {
  siteName: string;
  access: 'admin' | 'public';
  readiness: { model: boolean; search: boolean };
  sitesPerRound: number;
  labels: { mediaTypes: string[]; tasks: string[] };
  sources: { id: string; name: string; mediaTypes: string[]; tasks: string[] }[];
};

export type SecretView = { configured: boolean; suffix: string };
export type SecretEdit = { value: string; clear: boolean };
export type Settings = {
  siteName: string;
  access: 'admin' | 'public';
  model: {
    provider: 'groq' | 'cloudflare';
    model: string;
    endpoint: string;
    jsonMode: 'prompt' | 'json_object';
    reasoningEffort: string;
    timeoutMs: number;
    maxOutputTokens: number;
  };
  search: { baseUrl: string; language: string; timeoutMs: number; sitesPerRound: number };
};
export type SecretName = 'modelKey' | 'cloudflareAccount' | 'searchToken';
export type SettingsView = {
  version: number;
  settings: Settings;
  secrets: Record<SecretName, SecretView>;
  readiness: { model: boolean; search: boolean };
};
export type SettingsSave = { expectedVersion: number; settings: Settings; secrets: Partial<Record<SecretName, SecretEdit>> };
export type SessionView = { username: string; csrfToken: string };

// Labels are optional explicit conditions next to the input; unset means the model decides.
export type Labels = { mediaType: string | null; task: string | null };
export type ChatMessage = { role: 'user' | 'assistant'; content: string };
export type RoundBody = { roundId: string; messages: ChatMessage[]; mediaType?: string; task?: string; cursor?: string };
export type Attempt = { sourceId: string; status: 'succeeded' | 'empty' | 'failed' | 'attempted' };
export type Progress = { state: 'first' | 'continued' | 'adjusted' | 'reset'; queried: Attempt[]; total: number; remaining: number; exhausted: boolean; resetReason: string | null };
export type Ranking = { titleMatch: 'exact' | 'contains' | 'other'; modelRelevant: boolean; sourceQuality: { status: string; score: number; coverage: number } };
export type Card = { sourceId: string; title: string; url: string; snippet?: string; ranking?: Ranking };
export type RoundResult = {
  roundId: string;
  traceId: string;
  status: string;
  reason?: string;
  execution?: string;
  results?: Card[];
  intent?: { subject?: string; mediaTypes?: string[]; task?: string; resourceKind?: string };
  reviewStatus?: string;
  tasks?: { sourceId: string; query: string; status: string }[];
  failures?: { sourceId: string; kind: string }[];
  attempted?: Attempt[];
  progress?: Progress;
  cursor?: string | null;
  sitesPerRound?: number;
  candidateCounts?: { retainedUnique: number; displayed: number; omittedByDisplayLimit: number };
};

export type ProgressEvent = { stage?: string; message?: string; sourceId?: string };
export type StreamEvent = { type: 'progress'; data: ProgressEvent } | { type: 'result'; data: RoundResult } | { type: 'error'; data: { error?: string } };

export type SourceState = 'catalog_only' | 'recipe_pending' | 'engine_missing' | 'verification_pending' | 'ready' | 'cooling_down' | 'disabled';
export type SourceAssessment = { state: SourceState; detail: string | null; executable: boolean; coolingUntil: number };
export type Quality = { sourceId: string; status: string; score: number; measuredScore: number | null; coverage: number; reviewedOn: string | null; expiresOn: string | null; basis: string };
export type SourceView = {
  id: string; name: string; hosts: string[]; urls: string[];
  mediaTypes: string[]; tasks: string[]; resourceKinds: string[]; deliveries: string[];
  role: string; priority: number; access: string;
  engine: string | null; allowedHosts: string[]; recipeVersion: string | null;
  verifiedRecipeVersion: string | null; verifiedOn: string | null; verifiedBy: string | null; verifiedEvidence: string | null;
  desiredEnabled: boolean; profileConfirmed: boolean; origin: string; createdAt: number; updatedAt: number;
  assessment: SourceAssessment; recipeInPack: boolean; quality: Quality;
};
export type RatingProfile = { reviewedOn: string | null; reviewer: string | null; basis: string; evidence: string[]; note: string; values: Record<string, number | null> };
export type AuditEntry = { id: number; sourceId: string; at: number; actor: string; action: string; before: unknown; after: unknown };
export type HealthEntry = { outcome: string; engine: string | null; recipeVersion: string | null; at: number };
export type SourceDetail = SourceView & { rating: RatingProfile | null; audit: AuditEntry[]; health: HealthEntry[] };
export type RecipeView = { engineName: string; kind: 'builtin' | 'xpath'; recipeVersion: string; sourceHosts: string[] };
export type InstanceView = { registered: string[]; version: string | null; checkedAt: number; url: string };
export type SourcesView = { policy: { dimensions: Record<string, { label: string; weight: number; anchors: string[] }>; neutralValue: number; expiresAfterDays: number }; bundleVersion: string; recipes: RecipeView[]; instance: InstanceView | null; sources: SourceView[] };
export type CheckReport = { ok: boolean; fatal: number; bundleVersion: string; manifestVersion: string | null; instance: InstanceView | null; issues: { code: string; sourceId?: string; detail: string }[] };
export type ProbeResult = { sourceId: string; engine: string; query: string; status: 'verified' | 'failed'; reason: string | null; observedCount: number; rejected: number; engineFailures: number; results: { title: string; url: string }[]; instanceVersion: string | null };
export type SourceProfileSave = { name: string; mediaTypes: string[]; tasks: string[]; resourceKinds: string[]; deliveries: string[]; role: string; priority: number };

export const MEDIA_LABELS: Record<string, string> = { anime: '动漫', film: '电影', series: '剧集', game: '游戏', comic: '漫画', book: '图书', audio: '音频', gallery: '图集', software: '软件' };
export const TASK_LABELS: Record<string, string> = { identity: '作品信息', resource: '资源候选', official: '官方入口', profile: '资料简介', discussion: '讨论评价' };
export const ALL_MEDIA = Object.keys(MEDIA_LABELS);
