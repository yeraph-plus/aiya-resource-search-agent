import { useEffect, useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { api, ApiError, messageFor } from '@/lib/api';
import type { SecretEdit, SecretName, SecretView, Settings as SettingsData, SettingsView } from '@/lib/types';

type Model = SettingsData['model'];
type Search = SettingsData['search'];
const PROVIDERS = [{ value: 'groq', label: 'Groq' }, { value: 'cloudflare', label: 'Cloudflare Workers AI' }];
const JSON_MODES = [{ value: 'prompt', label: '提示词 JSON 模式（通用）' }, { value: 'json_object', label: 'json_object（需提供方支持）' }];
const EFFORTS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const ACCESS = [{ value: 'admin', label: '仅管理员可搜索' }, { value: 'public', label: '对访客开放' }];

export function Settings() {
  const [view, setView] = useState<SettingsView | null>(null);
  const [draft, setDraft] = useState<SettingsData | null>(null);
  const [edits, setEdits] = useState<Partial<Record<SecretName, SecretEdit>>>({});
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [account, setAccount] = useState({ username: '', currentPassword: '', newPassword: '', confirm: '' });

  function load() {
    api.settings().then(v => { setView(v); setDraft(v.settings); setEdits({}); setError(null); setConflict(false); }).catch(e => setError(messageFor(e)));
  }
  useEffect(() => { load(); }, []);
  if (!view || !draft) return <p className="text-sm text-muted-foreground">{error ?? '正在读取设置…'}</p>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(view.settings) || Object.keys(edits).length > 0;
  function patchModel(patch: Partial<Model>) { setDraft(d => d ? { ...d, model: { ...d.model, ...patch } } : d); }
  function patchSearch(patch: Partial<Search>) { setDraft(d => d ? { ...d, search: { ...d.search, ...patch } } : d); }
  function setEdit(name: SecretName, edit: SecretEdit | null) {
    setEdits(all => { const next = { ...all }; if (edit) next[name] = edit; else delete next[name]; return next; });
  }
  const save = async () => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const next = await api.saveSettings({ expectedVersion: view.version, settings: draft, secrets: edits });
      setView(next); setDraft(next.settings); setEdits({}); setConflict(false); setNotice('设置已保存，下一轮搜索生效');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      setError(messageFor(e));
    } finally { setBusy(false); }
  }
  const changeAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (account.newPassword !== account.confirm) { setError('两次输入的新密码不一致。'); return; }
    if (!account.username.trim()) { setError('请填写新的用户名。'); return; }
    setBusy(true);
    try { await api.changeAccount({ username: account.username.trim(), currentPassword: account.currentPassword, newPassword: account.newPassword }); setAccount({ username: '', currentPassword: '', newPassword: '', confirm: '' }); setNotice('管理员账号已更新，当前登录已续期'); }
    catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-6">
      <Readiness view={view} />
      <Tabs defaultValue="model">
        <TabsList>
          <TabsTrigger value="model">模型</TabsTrigger>
          <TabsTrigger value="search">搜索</TabsTrigger>
          <TabsTrigger value="admin">管理</TabsTrigger>
        </TabsList>
        <TabsContent value="model" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>模型服务</CardTitle>
              <CardDescription>保存后生成新的配置版本，下一轮搜索使用；不会自动切换到收费渠道。Key 只能写入，不会回显。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <Field label="提供方" htmlFor="provider">
                <Select value={draft.model.provider} onValueChange={v => patchModel({ provider: v as Model['provider'] })}>
                  <SelectTrigger id="provider"><SelectValue /></SelectTrigger>
                  <SelectContent>{PROVIDERS.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field label="模型 ID" htmlFor="model" hint="填写提供方的准确模型名，例如 @cf/qwen/qwen3.8-27b。">
                <Input id="model" value={draft.model.model} onChange={e => patchModel({ model: e.target.value })} placeholder="模型 ID" maxLength={180} />
              </Field>
              <SecretField label="API Key" secret={view.secrets.modelKey} edit={edits.modelKey} onChange={e => setEdit('modelKey', e)} />
              {draft.model.provider === 'cloudflare' && <SecretField label="Cloudflare Account ID" secret={view.secrets.cloudflareAccount} edit={edits.cloudflareAccount} onChange={e => setEdit('cloudflareAccount', e)} />}
              <Field label="输出模式" htmlFor="jsonMode">
                <Select value={draft.model.jsonMode} onValueChange={v => patchModel({ jsonMode: v as Model['jsonMode'] })}>
                  <SelectTrigger id="jsonMode"><SelectValue /></SelectTrigger>
                  <SelectContent>{JSON_MODES.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field label="推理强度" htmlFor="reasoningEffort" hint="留空使用提供方默认值。">
                <Select value={draft.model.reasoningEffort || 'default'} onValueChange={v => patchModel({ reasoningEffort: v === 'default' ? '' : v })}>
                  <SelectTrigger id="reasoningEffort"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="default">提供方默认</SelectItem>
                    {EFFORTS.filter(Boolean).map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <NumberField label="单次模型超时（毫秒）" value={draft.model.timeoutMs} min={1000} max={45000} onChange={v => patchModel({ timeoutMs: v })} />
                <NumberField label="最大输出 token" value={draft.model.maxOutputTokens} min={200} max={1800} onChange={v => patchModel({ maxOutputTokens: v })} />
                <Field label="自定义端点" htmlFor="endpoint" hint="预留字段，当前运行时不读取。">
                  <Input id="endpoint" value={draft.model.endpoint} onChange={e => patchModel({ endpoint: e.target.value })} placeholder="https://" maxLength={500} />
                </Field>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="search" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>搜索服务（SearXNG）</CardTitle>
              <CardDescription>只接受 HTTP／HTTPS 地址，不带账号、查询串或片段。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <Field label="SearXNG 地址" htmlFor="baseUrl" hint="容器部署通常是 http://searxng:8080/，本机是 http://127.0.0.1:8797/。">
                <Input id="baseUrl" value={draft.search.baseUrl} onChange={e => patchSearch({ baseUrl: e.target.value })} placeholder="http://searxng:8080/" maxLength={500} />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="语言" htmlFor="language" hint="auto 或语言代码，如 zh-CN、en。">
                  <Input id="language" value={draft.search.language} onChange={e => patchSearch({ language: e.target.value })} maxLength={20} />
                </Field>
                <NumberField label="单源超时（毫秒）" value={draft.search.timeoutMs} min={1000} max={15000} onChange={v => patchSearch({ timeoutMs: v })} />
              </div>
              <SecretField label="访问凭据（可选）" hint="仅当 SearXNG 前面有需要 Bearer 的反向代理时填写。" secret={view.secrets.searchToken} edit={edits.searchToken} onChange={e => setEdit('searchToken', e)} />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="admin" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>站点与管理员</CardTitle>
              <CardDescription>站点名称与访问范围随设置保存；修改账号会立即让所有已登录会话失效。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="站点名称" htmlFor="siteName"><Input id="siteName" value={draft.siteName} onChange={e => setDraft(d => d ? { ...d, siteName: e.target.value } : d)} maxLength={80} /></Field>
                <Field label="访问范围" htmlFor="access">
                  <Select value={draft.access} onValueChange={v => setDraft(d => d ? { ...d, access: v as SettingsData['access'] } : d)}>
                    <SelectTrigger id="access"><SelectValue /></SelectTrigger>
                    <SelectContent>{ACCESS.map(a => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
              </div>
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
                <Button type="submit" variant="outline" disabled={busy || !account.currentPassword || !account.newPassword}>修改账号</Button>
              </form>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t bg-background/95 py-3">
        {notice && <Alert><AlertDescription>{notice}</AlertDescription></Alert>}
        {error && <Alert variant="destructive" className="w-full"><AlertDescription>{error}</AlertDescription></Alert>}
        <span className="text-sm text-muted-foreground">当前版本 {view.version}{dirty ? ' · 有未保存的修改' : ''}</span>
        {conflict && <Button variant="outline" onClick={load}>重新加载</Button>}
        <Button className="ml-auto" onClick={save} disabled={busy || !dirty || conflict}>{busy ? '保存中…' : '保存设置'}</Button>
      </div>
    </div>
  );
}

function Readiness({ view }: { view: SettingsView }) {
  const item = (ok: boolean, label: string) => (
    <span className="inline-flex items-center gap-1 text-sm">{ok ? <CheckCircle2 className="size-4 text-emerald-600" /> : <XCircle className="size-4 text-destructive" />}{label}{ok ? '已配置' : '未配置'}</span>
  );
  const ready = view.readiness.model && view.readiness.search;
  return (
    <Alert>
      <AlertTitle>{ready ? '服务已就绪' : '服务尚未就绪'}</AlertTitle>
      <AlertDescription className="flex flex-wrap gap-4">{item(view.readiness.model, '模型')}{item(view.readiness.search, '搜索')}{!ready && <span>未就绪时前台不能发起搜索，但后台始终可用。</span>}</AlertDescription>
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
