import type { Bootstrap, Charge, CheckReport, HealthLogEntry, ProbeResult, RatingProfile, SessionView, SettingsSave, SettingsView, SearxngConfigView, SourceBindingSave, SourceCreateSave, SourceDetail, SourceProfileSave, SourcesView } from './types';

export class ApiError extends Error {
  status: number;
  code: string;
  data: Record<string, unknown>;
  constructor(status: number, code: string, data: Record<string, unknown> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

const MESSAGES: Record<string, string> = {
  settings_version_conflict: '设置已在其他页面被修改，请重新加载后再保存。',
  invalid_settings: '设置内容不符合要求，请检查各项取值。',
  invalid_secret_edit: '密钥字段填写不正确。',
  replace_key_for_model_change: '更换模型端点或平台时必须同时填写新的 API Key。',
  site_integration_disabled: '主站关联需要在部署配置里打开能力开关后才能选择。',
  site_incomplete: '主站关联需要完整填写服务地址、登录页地址和服务令牌。',
  invalid_credentials: '用户名或密码不正确。',
  invalid_username: '用户名只能使用字母、数字、下划线、点和短横线，长度 3～40。',
  password_length: '密码长度须为 12～256 个字符。',
  login_rate_limited: '登录尝试过多，请稍后再试。',
  authentication_required: '登录已失效，请重新登录。',
  csrf_rejected: '页面令牌校验失败，请刷新后重试。',
  admin_only: '当前仅管理员可以使用搜索。',
  model_not_configured: '模型尚未配置，请管理员到后台填写。',
  search_not_configured: '搜索服务尚未配置，请管理员到后台填写。',
  search_in_progress: '已有搜索正在运行，请稍后再试。',
  request_too_large: '请求内容过长。',
  invalid_round_request: '请求内容不符合要求，请调整后再试。',
  invalid_cursor: '上一轮的进度凭证已失效，进度已重置。请重新说明目标后再发送。',
  round_id_reused: '同一轮次不能更换内容，请重新发送。',
  round_in_progress: '这一轮仍在处理中，请等待它完成。',
  round_already_completed: '这一轮已经完成并扣费，不会再次执行；请发起新的一轮。',
  round_interrupted: '这一轮已扣费但上次没有完成，不会再次扣费或自动重跑；请发起新的一轮。',
  round_charge_unknown: '上一笔扣费的结果仍未确认，暂不能用这一轮重试；请稍后再试或联系管理员核对。',
  round_refused: '这一轮已被主站多次拒绝，请发起新的一轮。',
  site_signin_required: '请先登录主站，再回到这里搜索。',
  site_account_disabled: '该主站账号已被停用。',
  site_insufficient_credits: '主站积分不足。',
  site_unavailable: '主站服务暂时不可用，稍后再试；在主站恢复前不会提供免费搜索。',
  site_rate_limited: '请求主站过于频繁，请稍等片刻再试。',
  site_throttled: '主站请求暂时受限，稍后再试。',
  site_not_configured: '主站关联配置不完整或服务令牌无效，请管理员检查。',
  site_charge_unknown: '扣费请求没有得到主站的明确答复，本轮没有搜索，也没有再次扣费。请稍后用同一轮重试或联系管理员核对。',
  source_not_ready: '该来源尚不可执行：需要已打包的配方、实例已注册该引擎，并通过探针核验。',
  invalid_source: '来源资料不符合要求，请检查名称、标签和域名。',
  invalid_rating: '评分不符合要求：有分值的维度必须填写证据链接；全部未观察时证据须留空。',
  recipe_not_in_pack: '配方包里没有这个引擎，不能绑定。',
  hosts_outside_recipe: '已核对域名必须包含配方声明的站点域名。',
  unknown_source: '来源不存在。',
  invalid_import: '导入文件格式不正确。',
  probe_unavailable: '探针需要已配置的搜索服务。',
  invalid_probe_query: '探针查询须为 1～120 个字符的单行文本。',
};
export function messageFor(error: unknown, fallback = '请求失败，请稍后重试。') {
  if (error instanceof ApiError) {
    if (error.code === 'site_insufficient_credits' && typeof error.data.balance === 'number') return `主站积分不足，当前余额 ${error.data.balance}。`;
    return MESSAGES[error.code] ?? (error.status >= 500 ? '服务暂时不可用，请稍后重试。' : fallback);
  }
  return fallback;
}
// Shared by the chat page and the result view, so a refusal reads the same wherever it appears.
export function chargeNote(charge: Charge) {
  if (charge.status === 'charged') return `本轮已扣 ${charge.price} 积分${charge.balance !== null ? `，余额 ${charge.balance}` : ''}。`;
  if (charge.status === 'duplicate') return `本轮按之前的扣费记录执行，没有重复扣积分${charge.balance !== null ? `，余额 ${charge.balance}` : ''}。`;
  if (charge.status === 'free') return '本轮未扣积分。';
  if (charge.status === 'unknown') return MESSAGES.site_charge_unknown;
  return messageFor(charge.reason ? new ApiError(0, charge.reason, charge.balance !== null ? { balance: charge.balance } : {}) : new Error(), MESSAGES.site_unavailable);
}

let csrfToken = '';
export function setCsrf(token: string) { csrfToken = token; }

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('content-type', 'application/json');
  if (init.method && init.method !== 'GET' && csrfToken) headers.set('x-csrf-token', csrfToken);
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* non-JSON error bodies are reported by status */ }
  if (!response.ok) {
    const { error, ...data } = (body && typeof body === 'object' ? body : {}) as { error?: string } & Record<string, unknown>;
    throw new ApiError(response.status, error ?? 'http_error', data);
  }
  return body as T;
}

export const api = {
  bootstrap: () => request<Bootstrap>('/api/bootstrap'),
  session: () => request<SessionView>('/api/admin/session'),
  login: (username: string, password: string) => request<SessionView>('/api/admin/session', { method: 'POST', body: JSON.stringify({ username, password }) }).then(s => { setCsrf(s.csrfToken); return s; }),
  logout: () => request<void>('/api/admin/session', { method: 'DELETE' }).finally(() => setCsrf('')),
  settings: () => request<SettingsView>('/api/admin/settings'),
  saveSettings: (body: SettingsSave) => request<SettingsView>('/api/admin/settings', { method: 'PUT', body: JSON.stringify(body) }),
  changeAccount: (body: { username: string; currentPassword: string; newPassword: string }) =>
    request<SessionView>('/api/admin/account', { method: 'PUT', body: JSON.stringify(body) }).then(s => { setCsrf(s.csrfToken); return s; }),
  sources: () => request<SourcesView>('/api/admin/sources'),
  createSource: (body: SourceCreateSave) => request<SourceDetail>('/api/admin/sources', { method: 'POST', body: JSON.stringify(body) }),
  source: (id: string) => request<SourceDetail>(`/api/admin/sources/${encodeURIComponent(id)}`),
  updateSource: (id: string, body: SourceProfileSave) => request<SourceDetail>(`/api/admin/sources/${encodeURIComponent(id)}/profile`, { method: 'PUT', body: JSON.stringify(body) }),
  setSourceEnabled: (id: string, enabled: boolean) => request<SourceDetail>(`/api/admin/sources/${encodeURIComponent(id)}/enabled`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
  bindSource: (id: string, body: SourceBindingSave) =>
    request<{ record: SourceDetail; changed: boolean }>(`/api/admin/sources/${encodeURIComponent(id)}/binding`, { method: 'PUT', body: JSON.stringify(body) }),
  rateSource: (id: string, body: { values: Record<string, number | null>; evidence: string[]; note: string; reviewedOn?: string }) =>
    request<RatingProfile>(`/api/admin/sources/${encodeURIComponent(id)}/rating`, { method: 'PUT', body: JSON.stringify(body) }),
  probeSource: (id: string, query: string) => request<{ probe: ProbeResult; source: SourceDetail }>(`/api/admin/sources/${encodeURIComponent(id)}/probe`, { method: 'POST', body: JSON.stringify({ query }) }),
  checkSources: () => request<CheckReport>('/api/admin/sources/check', { method: 'POST' }),
  healthLog: (filter: { sourceId?: string; outcome?: string; limit?: number } = {}) =>
    request<{ entries: HealthLogEntry[] }>(`/api/admin/sources/health?${new URLSearchParams(Object.entries(filter).filter(([, v]) => v !== undefined && v !== '' && v !== null) as [string, string][])}`, { method: 'GET' }),
  setSourcesPolicy: (expiresAfterDays: number) => request<SourcesView['policy']>('/api/admin/sources/policy', { method: 'PUT', body: JSON.stringify({ expiresAfterDays }) }),
  siteCheck: () => request<{ ok: boolean; code: string }>('/api/admin/settings/site-check', { method: 'POST' }),
  modelCheck: () => request<{ ok: boolean; code: string; model?: string | null }>('/api/admin/settings/model-check', { method: 'POST' }),
  modelList: (endpoint?: string, accountId?: string) =>
    request<{ ok: boolean; models?: string[]; code?: string; status?: number }>('/api/admin/settings/model-list', { method: 'POST', body: JSON.stringify({ endpoint, accountId }) }),
  setProxyPolicy: (mode: 'off' | 'per-source' | 'all') =>
    request<{ mode: string; sourcesVersion: string }>('/api/admin/sources/proxy-policy', { method: 'PUT', body: JSON.stringify({ mode }) }),
  setProxyConfig: (host: string, key: string) =>
    request<{ host: string; keySet: boolean; sourcesVersion: string }>('/api/admin/sources/proxy-config', { method: 'PUT', body: JSON.stringify({ host, key }) }),
  searxngConfig: () => request<SearxngConfigView>('/api/admin/searxng-config'),
  writeSearxngConfig: () => request<SearxngConfigView & { written?: true }>('/api/admin/searxng-config', { method: 'POST' }),
};
