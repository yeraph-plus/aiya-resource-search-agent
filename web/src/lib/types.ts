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
