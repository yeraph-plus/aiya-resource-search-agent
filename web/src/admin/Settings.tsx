import { createContext, useContext, useEffect, useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select } from '@/components/ui/select';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { api, ApiError, messageFor } from '@/lib/api';
import { MODEL_PRESETS } from '@/lib/types';
import type { SecretEdit, SecretName, SecretView, Settings as SettingsData, SettingsView } from '@/lib/types';

type Model = SettingsData['model'];
type Search = SettingsData['search'];
const JSON_MODES = [{ value: 'prompt', label: '提示词 JSON 模式（通用）' }, { value: 'json_object', label: 'json_object（需提供方支持）' }];
const TOKEN_PARAMS = [{ value: 'max_tokens', label: 'max_tokens（大多数平台）' }, { value: 'max_completion_tokens', label: 'max_completion_tokens（较新的 OpenAI 风格）' }];
const EFFORTS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const BASE_ACCESS = [{ value: 'admin', label: '仅管理员可搜索' }, { value: 'public', label: '对访客开放' }];
const CORE_ACCESS = { value: 'core', label: '主站关联（凭主站登录，按轮扣积分）' };
const SITE_CHECKS: Record<string, string> = {
  service_key_accepted: '服务令牌已被主站接受。',
  site_not_configured: '主站拒绝了服务令牌（或尚未填写服务地址／令牌），请核对后重新填写。',
  site_unavailable: '连不上主站或应答异常，请检查服务地址与网络。',
  site_rate_limited: '主站限流中，请稍后再试。',
  unexpected_answer: '主站应答不符合约定，请确认地址指向主站而非其他站点。',
};
const MODEL_CHECKS: Record<string, string> = {
  model_accepted: '模型已应答，配置可用。',
  model_not_configured: '模型尚未配置完整（端点、模型 ID、API Key）。',
  model_unreachable: '连不上模型端点，请检查地址与网络。',
  model_rejected: '模型端点拒绝了 API Key，请核对后重新填写。',
  model_rate_limited: '模型平台限流中，请稍后再试。',
  model_unexpected_answer: '模型端点应答不符合约定，请确认地址与平台。',
};

type CheckState = { busy: boolean; ok: boolean; text: string } | null;
type SettingsCtxValue = {
  view: SettingsView;
  draft: SettingsData;
  edits: Partial<Record<SecretName, SecretEdit>>;
  busy: boolean; error: string | null; notice: string | null; conflict: boolean; dirty: boolean;
  patchModel: (patch: Partial<Model>) => void;
  patchSearch: (patch: Partial<Search>) => void;
  patchSite: (patch: Partial<SettingsData['site']>) => void;
  setDraft: (upd: (d: SettingsData) => SettingsData) => void;
  setEdit: (name: SecretName, edit: SecretEdit | null) => void;
  save: () => Promise<void>;
  reload: () => void;
  runModelCheck: () => Promise<void>;
  runSiteCheck: () => Promise<void>;
  modelCheck: CheckState;
  siteCheck: CheckState;
  setNotice: (text: string | null) => void;
};
const Ctx = createContext<SettingsCtxValue | null>(null);
// eslint-disable-next-line react-refresh/only-export-components
export function useSettings(): SettingsCtxValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSettings must be used inside SettingsProvider');
  return v;
}

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [view, setView] = useState<SettingsView | null>(null);
  const [draftState, setDraftState] = useState<SettingsData | null>(null);
  const [edits, setEdits] = useState<Partial<Record<SecretName, SecretEdit>>>({});
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [siteCheck, setSiteCheck] = useState<CheckState>(null);
  const [modelCheck, setModelCheck] = useState<CheckState>(null);

  function load() {
    api.settings().then(v => { setView(v); setDraftState(v.settings); setEdits({}); setError(null); setConflict(false); }).catch(e => setError(messageFor(e)));
  }
  useEffect(load, []);
  if (!view || !draftState) {
    return (
      <div className="space-y-3 py-6">
        <p className="text-sm text-muted-foreground">{error ?? '正在读取设置…'}</p>
        {error && <Button size="sm" variant="outline" onClick={load}>重试</Button>}
      </div>
    );
  }
  const draft = draftState;
  const setDraft: SettingsCtxValue['setDraft'] = upd => setDraftState(prev => upd(prev!));

  const dirty = JSON.stringify(draft) !== JSON.stringify(view.settings) || Object.keys(edits).length > 0;
  const patchModel = (patch: Partial<Model>) => setDraft(d => d ? { ...d, model: { ...d.model, ...patch } } : d);
  const patchSearch = (patch: Partial<Search>) => setDraft(d => d ? { ...d, search: { ...d.search, ...patch } } : d);
  const patchSite = (patch: Partial<SettingsData['site']>) => setDraft(d => d ? { ...d, site: { ...d.site, ...patch } } : d);
  function setEdit(name: SecretName, edit: SecretEdit | null) {
    setEdits(all => { const next = { ...all }; if (edit) next[name] = edit; else delete next[name]; return next; });
  }
  const save = async () => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const next = await api.saveSettings({ expectedVersion: view.version, settings: draft, secrets: edits });
      setView(next); setDraftState(next.settings); setEdits({}); setConflict(false); setNotice('设置已保存，下一轮搜索生效');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      setError(messageFor(e));
    } finally { setBusy(false); }
  };
  const runSiteCheck = async () => {
    setBusy(true);
    try {
      const r = await api.siteCheck();
      setSiteCheck({ busy: false, ok: r.ok, text: SITE_CHECKS[r.code] ?? (r.ok ? '检查通过。' : `检查未通过（${r.code}）。`) });
    } catch (e) { setSiteCheck({ busy: false, ok: false, text: messageFor(e) }); }
    finally { setBusy(false); }
  };
  const runModelCheck = async () => {
    setBusy(true);
    try {
      const r = await api.modelCheck();
      setModelCheck({ busy: false, ok: r.ok, text: (MODEL_CHECKS[r.code] ?? (r.ok ? '检查通过。' : `检查未通过（${r.code}）。`)) + (r.ok && r.model ? `（${r.model}）` : '') });
    } catch (e) { setModelCheck({ busy: false, ok: false, text: messageFor(e) }); }
    finally { setBusy(false); }
  };

  const value: SettingsCtxValue = {
    view, draft, edits, busy, error, notice, conflict, dirty,
    patchModel, patchSearch, patchSite, setDraft, setEdit, save, reload: load,
    runModelCheck, runSiteCheck, modelCheck, siteCheck, setNotice,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// Each panel owns one top-level nav entry; they all share the settings draft via context.
export function ModelPanel() {
  const s = useSettings();
  const { view, draft, edits, busy, dirty, modelCheck } = s;
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [modelsNote, setModelsNote] = useState<string | null>(null);
  const fetchModels = async () => {
    setModelsBusy(true); setModelsNote(null);
    try {
      const r = await api.modelList(draft.model.endpoint.trim() || undefined);
      if (r.ok && r.models?.length) { setRemoteModels(r.models); setModelsNote(`获取到 ${r.models.length} 个模型，输入框已可下拉选择。`); }
      else setModelsNote(r.code === 'account_required' ? '远程获取失败：该平台需要账号 ID，请先填写并保存 Cloudflare Account ID。' : '远程获取失败，请直接手填模型 ID。');
    } catch { setModelsNote('远程获取失败，请直接手填模型 ID。'); }
    finally { setModelsBusy(false); }
  };
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>模型服务</CardTitle>
          <CardDescription>预设是 OpenAI 兼容端点的默认值，可自由覆盖；标注“未实测”的模板尚无真实调用验证。Key 只能写入，不会回显。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <Field label="平台预设" htmlFor="preset" hint={MODEL_PRESETS.find(p => p.id === draft.model.preset)?.note}>
            <Select id="preset" value={draft.model.preset} onValueChange={v => { const p = MODEL_PRESETS.find(x => x.id === v); if (p) s.patchModel({ preset: p.id, endpoint: p.endpoint, jsonMode: p.jsonMode, tokenLimitParam: p.tokenLimitParam }); }} options={MODEL_PRESETS.map(p => ({ value: p.id, label: p.label }))} />
          </Field>
          <Field label="API 端点" htmlFor="endpoint" hint="填 /v1/chat/completions 的完整地址或其 base URL（自动补全路径）；含 {account} 的模板会用账号 ID 替换。仅 HTTPS，回环地址允许 HTTP。">
            <Input id="endpoint" value={draft.model.endpoint} onChange={e => s.patchModel({ endpoint: e.target.value })} placeholder="https://…/v1/chat/completions" maxLength={500} />
          </Field>
          <Field label="模型 ID" htmlFor="model" hint="预设不带内置模型列表：点「获取模型列表」从端点远程拉取（失败时直接手填准确模型名）。">
            <div className="flex gap-2">
              <Input id="model" value={draft.model.model} onChange={e => s.patchModel({ model: e.target.value })} placeholder="模型 ID（可先点右侧按钮远程获取）" maxLength={180} list="remote-models" />
              <Button type="button" size="sm" variant="outline" className="h-9 shrink-0" disabled={busy || modelsBusy} onClick={() => { void fetchModels(); }}>获取模型列表</Button>
            </div>
            <datalist id="remote-models">{remoteModels.map(m => <option key={m} value={m} />)}</datalist>
            {modelsNote && <p className="text-xs text-muted-foreground">{modelsNote}</p>}
          </Field>
          <SecretField label="API Key" secret={view.secrets.modelKey} edit={edits.modelKey} onChange={e => s.setEdit('modelKey', e)} />
          {draft.model.preset === 'cloudflare' && view.secrets.cloudflareAccount && <SecretField label="Cloudflare Account ID" secret={view.secrets.cloudflareAccount} edit={edits.cloudflareAccount} onChange={e => s.setEdit('cloudflareAccount', e)} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="输出模式" htmlFor="jsonMode">
              <Select id="jsonMode" value={draft.model.jsonMode} onValueChange={v => s.patchModel({ jsonMode: v as Model['jsonMode'] })} options={JSON_MODES} />
            </Field>
            <Field label="token 上限字段" htmlFor="tokenLimitParam">
              <Select id="tokenLimitParam" value={draft.model.tokenLimitParam} onValueChange={v => s.patchModel({ tokenLimitParam: v as Model['tokenLimitParam'] })} options={TOKEN_PARAMS} />
            </Field>
          </div>
          <Field label="推理强度" htmlFor="reasoningEffort" hint="留空使用提供方默认值。">
            <Select id="reasoningEffort" value={draft.model.reasoningEffort || 'default'} onValueChange={v => s.patchModel({ reasoningEffort: v === 'default' ? '' : v })} options={[{ value: 'default', label: '提供方默认' }, ...EFFORTS.filter(Boolean).map(v => ({ value: v, label: v }))]} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField label="单次模型超时（毫秒）" value={draft.model.timeoutMs} min={1000} max={45000} onChange={v => s.patchModel({ timeoutMs: v })} />
            <NumberField label="最大输出 token" value={draft.model.maxOutputTokens} min={200} max={1800} onChange={v => s.patchModel({ maxOutputTokens: v })} />
          </div>
          <div className="space-y-2">
            <Button type="button" variant="outline" disabled={busy || dirty} onClick={() => { void s.runModelCheck(); }}>{modelCheck?.busy ? '检查中…' : '检查模型连接'}</Button>
            {dirty && <p className="text-xs text-muted-foreground">有未保存的修改，请先保存再检查。</p>}
            {modelCheck && !modelCheck.busy && <Alert variant={modelCheck.ok ? 'default' : 'destructive'}><AlertDescription>{modelCheck.text}</AlertDescription></Alert>}
            <p className="text-xs text-muted-foreground">检查发送一次最小对话请求，消耗少量 token。</p>
          </div>
        </CardContent>
      </Card>
      <SaveBar />
    </div>
  );
}

export function SearchPanel() {
  const s = useSettings();
  const { view, draft, edits } = s;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>搜索服务（SearXNG）</CardTitle>
          <CardDescription>只接受 HTTP／HTTPS 地址，不带账号、查询串或片段。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <Field label="SearXNG 地址" htmlFor="baseUrl" hint="容器部署通常是 http://searxng:8080/，本机是 http://127.0.0.1:8797/。">
            <Input id="baseUrl" value={draft.search.baseUrl} onChange={e => s.patchSearch({ baseUrl: e.target.value })} placeholder="http://searxng:8080/" maxLength={500} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="语言" htmlFor="language" hint="auto 或语言代码，如 zh-CN、en。">
              <Input id="language" value={draft.search.language} onChange={e => s.patchSearch({ language: e.target.value })} maxLength={20} />
            </Field>
            <NumberField label="单源超时（毫秒）" value={draft.search.timeoutMs} min={1000} max={15000} onChange={v => s.patchSearch({ timeoutMs: v })} />
            <NumberField label="每轮查询站点数（1～5）" value={draft.search.sitesPerRound} min={1} max={5} onChange={v => s.patchSearch({ sitesPerRound: v })} />
          </div>
          <p className="text-xs text-muted-foreground">每轮只查询这个数量的未查来源，按人工评分排序；“继续”会推进下一批。最多同时执行 2 个源站请求。</p>
          <SecretField label="访问凭据（可选）" hint="仅当 SearXNG 前面有需要 Bearer 的反向代理时填写。" secret={view.secrets.searchToken} edit={edits.searchToken} onChange={e => s.setEdit('searchToken', e)} />
        </CardContent>
      </Card>
      <SaveBar />
    </div>
  );
}

export function SitePanel() {
  const s = useSettings();
  const { view, draft, edits, busy, dirty, siteCheck } = s;
  if (!view.capabilities.siteIntegration) {
    return <Alert><AlertTitle>主站集成未启用</AlertTitle><AlertDescription>当前部署未开启 SITE_INTEGRATION_ENABLED，主站关联不可用。</AlertDescription></Alert>;
  }
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>主站关联</CardTitle>
          <CardDescription>选择“主站关联”访问范围后，访客凭主站登录使用搜索，每轮在检索前扣积分。主站不可用时不会降级为免费搜索。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <Field label="主站服务地址" htmlFor="serviceUrl" hint="主站集成接口的根地址，不带 /wp-json，例如 https://example.com（服务端会补上 /wp-json/aiya/integrations/v1）。">
            <Input id="serviceUrl" value={draft.site.serviceUrl} onChange={e => s.patchSite({ serviceUrl: e.target.value })} placeholder="https://" maxLength={500} />
          </Field>
          <Field label="主站登录页" htmlFor="loginUrl" hint="未登录的访客会被引导到这个地址登录；登录后回到本站即可。">
            <Input id="loginUrl" value={draft.site.loginUrl} onChange={e => s.patchSite({ loginUrl: e.target.value })} placeholder="https://example.com/login" maxLength={500} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField label="每轮积分（0～100000）" value={draft.site.pricePerRound} min={0} max={100000} onChange={v => s.patchSite({ pricePerRound: v })} />
            <div className="flex items-end pb-6"><p className="text-xs text-muted-foreground">0 表示免费。管理员自己的搜索不扣积分。</p></div>
          </div>
          <SecretField label="主站服务令牌" secret={view.secrets.siteServiceKey} edit={edits.siteServiceKey} onChange={e => s.setEdit('siteServiceKey', e)} hint="由主站签发，用于兑换登录票据和扣费；只写不读。" />
          <div className="space-y-2">
            <Button type="button" variant="outline" disabled={busy || dirty} onClick={() => { void s.runSiteCheck(); }}>{siteCheck?.busy ? '检查中…' : '检查主站连接'}</Button>
            {dirty && <p className="text-xs text-muted-foreground">有未保存的修改，请先保存再检查。</p>}
            {siteCheck && !siteCheck.busy && <Alert variant={siteCheck.ok ? 'default' : 'destructive'}><AlertDescription>{siteCheck.text}</AlertDescription></Alert>}
            <p className="text-xs text-muted-foreground">检查只做一次票据兑换探测，不会扣积分。</p>
          </div>
        </CardContent>
      </Card>
      <SaveBar />
    </div>
  );
}

export function AdminPanel() {
  const s = useSettings();
  const { view, draft, busy, error } = s;
  const coreAllowed = view.capabilities.siteIntegration;
  const ACCESS = coreAllowed ? [...BASE_ACCESS, CORE_ACCESS] : BASE_ACCESS;
  const accessValue = coreAllowed ? draft.access : draft.access === 'core' ? 'admin' : draft.access;
  const [account, setAccount] = useState({ username: '', currentPassword: '', newPassword: '', confirm: '' });
  const [acctBusy, setAcctBusy] = useState(false);
  const changeAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (account.newPassword !== account.confirm) { s.setNotice('两次输入的新密码不一致。'); return; }
    if (!account.username.trim()) { s.setNotice('请填写新的用户名。'); return; }
    setAcctBusy(true);
    try { await api.changeAccount({ username: account.username.trim(), currentPassword: account.currentPassword, newPassword: account.newPassword }); setAccount({ username: '', currentPassword: '', newPassword: '', confirm: '' }); s.setNotice('管理员账号已更新，当前登录已续期'); }
    catch (e) { s.setNotice(messageFor(e)); }
    finally { setAcctBusy(false); }
  };
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>站点与管理员</CardTitle>
          <CardDescription>站点名称与访问范围随设置保存；修改账号会立即让所有已登录会话失效。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="站点名称" htmlFor="siteName"><Input id="siteName" value={draft.siteName} onChange={e => s.setDraft(d => d ? { ...d, siteName: e.target.value } : d)} maxLength={80} /></Field>
            <Field label="访问范围" htmlFor="access">
              <Select id="access" value={accessValue} disabled={!coreAllowed && draft.access === 'core'} onValueChange={v => s.setDraft(d => d ? { ...d, access: v as SettingsData['access'] } : d)} options={ACCESS} />
            </Field>
          </div>
          {draft.access === 'core' && !view.readiness.site && (
            <Alert><AlertDescription>主站关联尚未配置完整（服务地址、登录页、服务令牌），保存前需要补全。</AlertDescription></Alert>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>修改管理员账号</CardTitle>
          <CardDescription>用户名 3～40 个字母、数字、下划线、点或短横线；密码至少 12 个字符。修改后需要重新登录。</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={changeAccount} className="space-y-4">
            <Field label="用户名" htmlFor="acct-user"><Input id="acct-user" value={account.username} onChange={e => setAccount(a => ({ ...a, username: e.target.value }))} autoComplete="username" maxLength={40} /></Field>
            <Field label="当前密码" htmlFor="acct-current"><Input id="acct-current" type="password" value={account.currentPassword} onChange={e => setAccount(a => ({ ...a, currentPassword: e.target.value }))} autoComplete="current-password" /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="新密码" htmlFor="acct-new"><Input id="acct-new" type="password" value={account.newPassword} onChange={e => setAccount(a => ({ ...a, newPassword: e.target.value }))} autoComplete="new-password" /></Field>
              <Field label="再次输入新密码" htmlFor="acct-confirm"><Input id="acct-confirm" type="password" value={account.confirm} onChange={e => setAccount(a => ({ ...a, confirm: e.target.value }))} autoComplete="new-password" /></Field>
            </div>
            <Button type="submit" variant="outline" disabled={acctBusy || !account.currentPassword || !account.newPassword}>修改账号</Button>
          </form>
        </CardContent>
      </Card>
      <SaveBar />
    </div>
  );
}

function SaveBar() {
  const s = useSettings();
  return (
    <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t bg-background/95 py-3">
      {s.notice && <Alert><AlertDescription>{s.notice}</AlertDescription></Alert>}
      {s.error && <Alert variant="destructive" className="w-full"><AlertDescription>{s.error}</AlertDescription></Alert>}
      <span className="text-sm text-muted-foreground">当前版本 {s.view.version}{s.dirty ? ' · 有未保存的修改' : ''}</span>
      {s.conflict && <Button variant="outline" onClick={s.reload}>重新加载</Button>}
      <Button className="ml-auto" onClick={() => { void s.save(); }} disabled={s.busy || !s.dirty || s.conflict}>{s.busy ? '保存中…' : '保存设置'}</Button>
    </div>
  );
}

export function Readiness({ view }: { view: SettingsView }) {
  const item = (ok: boolean, label: string) => (
    <span className="inline-flex items-center gap-1 text-sm">{ok ? <CheckCircle2 className="size-4 text-emerald-600" /> : <XCircle className="size-4 text-destructive" />}{label}{ok ? '已配置' : '未配置'}</span>
  );
  const ready = view.readiness.model && view.readiness.search;
  const siteNeeded = view.settings.access === 'core' && view.capabilities.siteIntegration;
  return (
    <Alert variant={ready && (!siteNeeded || view.readiness.site) ? 'default' : 'destructive'}>
      <AlertTitle>{ready ? '服务已就绪' : '服务尚未就绪'}</AlertTitle>
      <AlertDescription className="flex flex-wrap gap-4">
        {item(view.readiness.model, '模型')}{item(view.readiness.search, '搜索')}
        {siteNeeded && item(view.readiness.site, '主站')}
        {!ready && <span>未就绪时前台不能发起搜索，但后台始终可用。</span>}
      </AlertDescription>
    </Alert>
  );
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function NumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <Field label={label} hint={`${min}～${max}`}>
      <Input type="number" value={Number.isFinite(value) ? value : ''} min={min} max={max} step={100} onChange={e => { const n = Number(e.target.value); if (Number.isFinite(n)) onChange(n); }} />
    </Field>
  );
}

function SecretField({ label, secret, edit, onChange, hint }: { label: string; secret: SecretView; edit: SecretEdit | undefined; onChange: (edit: SecretEdit | null) => void; hint?: string }) {
  const value = edit?.value ?? '';
  const clear = edit?.clear ?? false;
  function update(next: Partial<SecretEdit>) {
    const merged = { value, clear, ...next };
    onChange(merged.value.trim() || merged.clear ? merged : null);
  }
  return (
    <div className="space-y-2">
      <Label htmlFor={`secret-${label}`}>{label}</Label>
      <Input
        id={`secret-${label}`}
        type="password"
        autoComplete="new-password"
        value={value}
        disabled={clear}
        onChange={e => update({ value: e.target.value })}
        placeholder={secret.configured ? `已配置 ····${secret.suffix}（留空保持不变）` : '尚未配置'}
        maxLength={4096}
      />
      <div className="flex flex-wrap items-center gap-4">
        {secret.configured && (
          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <Checkbox checked={clear} disabled={Boolean(value.trim())} onCheckedChange={v => update({ clear: v === true, value: '' })} />
            清除已保存的{label}
          </label>
        )}
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
    </div>
  );
}
