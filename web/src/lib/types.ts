// Browser-side mirrors of the API shapes in src/server.ts, src/settings.ts and src/agent.ts.
export type Bootstrap = {
  siteName: string;
  access: 'admin' | 'public';
  readiness: { model: boolean; search: boolean };
  sources: { id: string; name: string }[];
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
  search: { baseUrl: string; language: string; timeoutMs: number };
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

export type ChatMessage = { role: 'user' | 'assistant'; content: string };
export type Ranking = { titleMatch: 'exact' | 'contains' | 'other'; modelRelevant: boolean; sourceQuality: { status: string; score: number; coverage: number } };
export type Card = { sourceId: string; title: string; url: string; snippet?: string; ranking?: Ranking };
export type SearchResult = {
  status: string;
  reason?: string;
  execution?: string;
  results?: Card[];
  intent?: { subject?: string };
  tasks?: { sourceId: string }[];
  failures?: { sourceId: string }[];
  candidateCounts?: { retainedUnique: number; displayed: number; omittedByDisplayLimit: number };
};

export type ProgressEvent = { stage?: string; message?: string };
export type StreamEvent = { type: 'progress'; data: ProgressEvent } | { type: 'result'; data: SearchResult } | { type: 'error'; data: { error?: string } };

// Mirrors of src/source-store.ts and src/runtime.ts probe output.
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
