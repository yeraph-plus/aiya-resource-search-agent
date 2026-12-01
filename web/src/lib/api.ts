import type { Bootstrap, SettingsSave, SettingsView, SessionView } from './types';

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const MESSAGES: Record<string, string> = {
  settings_version_conflict: '设置已在其他页面被修改，请重新加载后再保存。',
  invalid_settings: '设置内容不符合要求，请检查各项取值。',
  invalid_secret_edit: '密钥字段填写不正确。',
  replace_key_for_provider_change: '更换提供方时必须同时填写新的 API Key。',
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
  invalid_search_request: '请求内容不符合要求，请调整后再试。',
};
export function messageFor(error: unknown, fallback = '请求失败，请稍后重试。') {
  if (error instanceof ApiError) return MESSAGES[error.code] ?? (error.status >= 500 ? '服务暂时不可用，请稍后重试。' : fallback);
  return fallback;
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
  if (!response.ok) throw new ApiError(response.status, (body as { error?: string } | null)?.error ?? 'http_error');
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
};
