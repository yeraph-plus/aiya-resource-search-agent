import { useEffect, useMemo, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api, messageFor } from '@/lib/api';
import type { CheckReport, ProbeResult, SearxngConfigView, SourceBindingSave, SourceCreateSave, SourceDetail, SourceProfileSave, SourceState, SourceView, SourcesView } from '@/lib/types';
import { FORM_LABELS } from '@/lib/types';

export const MEDIA: Record<string, string> = { anime: '动漫', film: '电影', series: '剧集', game: '游戏', comic: '漫画', book: '小说', audio: '音乐', gallery: '写真', software: '软件' };
const FORM: Record<string, string> = FORM_LABELS;
const STATE: Record<SourceState, string> = { catalog_only: '仅目录', recipe_pending: '待适配', engine_missing: '实例缺引擎', verification_pending: '待核验', ready: '可用', cooling_down: '冷却中', disabled: '已关闭' };
const STATE_BADGE: Record<SourceState, 'default' | 'secondary' | 'destructive' | 'outline'> = { catalog_only: 'outline', recipe_pending: 'outline', engine_missing: 'destructive', verification_pending: 'secondary', ready: 'default', cooling_down: 'destructive', disabled: 'outline' };
const DETAIL: Record<string, string> = { no_binding: '尚未配置执行配方', not_checked: '尚未检查实例注册情况', not_registered: '实例未注册该引擎', unverified: '尚未通过探针核验', recent_failures: '近期连续失败，暂缓调度' };
const ACTION: Record<string, string> = { profile: '修改资料', enable: '启用', disable: '关闭', binding: '保存配方', import_binding: '导入配方', import_profile: '导入资料', create: '新建来源', rating: '保存评分', rating_clear: '清除评分', verify: '探针核验通过' };
const ISSUE: Record<string, string> = { recipe_corrupt: '配方内容与版本不一致', engine_missing: '实例未注册已绑定的引擎', verification_pending: '尚未核验或配方已变更', manifest_missing: '尚未生成 manifest（npm run sources:build）', manifest_outdated: 'manifest 落后于当前配方', instance_unchecked: '尚未读取实例注册情况', instance_unreachable: '实例无法连接（/config 请求失败）' };
const PROBE_REASON: Record<string, string> = { instance_unreachable: '搜索实例无法连接', engine_missing: '实例未注册该引擎', request_failed: '请求失败或超时', engine_reported_failure: '引擎报告失败', result_scope_rejected: '结果越出已核对域名或引擎来源不符', empty_or_partial: '返回为空或不完整，无法证明结果提取正确' };
const DIMENSIONS = ['cleanliness', 'directness', 'accessibility', 'titleClarity', 'linkIntegrity'];
const fmtTime = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false });
const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

function StateBadge({ state }: { state: SourceState}) { return <Badge variant={STATE_BADGE[state]}>{STATE[state]}</Badge>; }
function QualityCell({ source }: { source: SourceView }) {
  const q = source.quality;
  if (q.status === 'unrated') return <span className="text-muted-foreground">未评分</span>;
  const label = q.status === 'stale' ? '已过期' : q.status === 'partial' ? `部分 ${Math.round(q.coverage * 100)}%` : q.status === 'future' ? '日期异常' : '完整';
  return <span>{q.score} <span className="text-xs text-muted-foreground">{label}</span></span>;
}

export function Sources() {
  const [view, setView] = useState<SourcesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [scope, setScope] = useState('connected');
  const [media, setMedia] = useState('all');
  const [state, setState] = useState('all');
  const [text, setText] = useState('');
  const [report, setReport] = useState<CheckReport | null>(null);
  const [searxng, setSearxng] = useState<SearxngConfigView | null>(null);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState('');
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxyHost, setProxyHost] = useState('');
  const [proxyKey, setProxyKey] = useState('');
  const [creating, setCreating] = useState(false);

  const load = async () => {
    try { const v = await api.sources(); setView(v); setDays(String(v.policy.expiresAfterDays)); setProxyHost(v.proxyConfig?.host ?? ''); setError(null); }
    catch (e) { setError(messageFor(e)); }
    try { setSearxng(await api.searxngConfig()); } catch { setSearxng({ available: false }); }
  };
  useEffect(() => { void load(); }, []);
  const replace = (detail: SourceDetail) => setView(v => v ? { ...v, sources: v.sources.map(s => s.id === detail.id ? detail : s) } : v);

  const rows = useMemo(() => (view?.sources ?? []).filter(s =>
    (scope === 'all' || (scope === 'connected' ? s.origin !== 'catalog' : s.origin === 'catalog')) &&
    (media === 'all' || s.mediaTypes.includes(media)) && (state === 'all' || s.assessment.state === state) &&
    (!text || s.name.toLowerCase().includes(text.toLowerCase()) || s.id.includes(text) || s.hosts.some(h => h.includes(text)))), [view, scope, media, state, text]);
  const current = view?.sources.find(s => s.id === selected) ?? null;

  const toggle = async (source: SourceView, enabled: boolean) => {
    setBusy(true); setError(null); setNotice(null);
    try { replace(await api.setSourceEnabled(source.id, enabled)); setNotice(enabled ? `已启用 ${source.name}，下一轮搜索生效` : `已关闭 ${source.name}，不会再有新的查询`); }
    catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  };
  const check = async () => {
    setBusy(true); setError(null);
    try { setReport(await api.checkSources()); await load(); }
    catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  };
  const savePolicy = async () => {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 7 || n > 365) { setError('评分有效期须为 7～365 天。'); return; }
    setBusy(true); setError(null);
    try { await api.setSourcesPolicy(n); setNotice(`评分有效期已设为 ${n} 天`); await load(); }
    catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  };
  const writeSearxng = async () => {
    setBusy(true); setError(null);
    try { const r = await api.writeSearxngConfig(); setSearxng(r); setNotice(`settings.yml 已写入（配方包 ${r.recipeVersion ?? ''}）。到部署目录执行 docker compose restart searxng 后生效。`); }
    catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  };

  const create = async (body: SourceCreateSave) => {
    setBusy(true); setError(null);
    try { const d = await api.createSource(body); setCreating(false); await load(); setSelected(d.id); setNotice(`已创建来源 ${d.name}，接着在右侧“执行配方”里配置并探针核验。`); }
    catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  };

  if (!view) return <p className="text-sm text-muted-foreground">{error ?? '正在读取来源表…'}</p>;
  const instance = view.instance;
  const ready = view.sources.filter(s => s.assessment.state === 'ready').length;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">来源表</CardTitle>
          <CardDescription>
            可用 {ready} · 已登记 {view.sources.length} · 配方 {view.sourcesVersion}
            {instance ? ` · 实例 ${instance.url}（${instance.version ?? '版本未知'}，${fmtTime(instance.checkedAt)} 检查，已注册 ${instance.registered.length} 个引擎）` : ' · 尚未检查实例'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Alert>
            <AlertTitle>三种判断分开维护</AlertTitle>
            <AlertDescription>配方与开关决定能否查询；人工评分只决定合格来源之间的先后；请求记录只用于故障冷却。关闭来源立即生效，不需要重启 SearXNG；改配方后写入 settings.yml 并重启 searxng 生效。</AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => { void check(); }} disabled={busy}>检查实例与配置漂移</Button>
            <Button size="sm" variant="outline" onClick={() => setCreating(true)}>新建来源</Button>
            <div className="flex items-center gap-2 text-sm"><Label htmlFor="policy-days">评分有效期（天）</Label><Input id="policy-days" className="h-7 w-20" value={days} onChange={e => setDays(e.target.value)} /><Button size="sm" variant="outline" onClick={() => { void savePolicy(); }} disabled={busy}>保存</Button></div>
            <div className="flex items-center gap-2 text-sm">
              <Label htmlFor="proxy-policy">Worker 代理</Label>
              <Select
                id="proxy-policy"
                value={view?.proxyPolicy ?? 'per-source'}
                disabled={proxyBusy || !view}
                options={[{ value: 'per-source', label: '按站点逐个设置' }, { value: 'all', label: '全部站点经 Worker' }, { value: 'off', label: '全部直连（停用）' }]}
                onValueChange={async v => {
                  setProxyBusy(true);
                  try { const r = await api.setProxyPolicy(v as 'off' | 'per-source' | 'all'); setView(prev => prev ? { ...prev, proxyPolicy: r.mode as 'off' | 'per-source' | 'all', sourcesVersion: r.sourcesVersion } : prev); setNotice(r.mode === 'all' ? '已全局启用 Worker 代理：写入 settings.yml 并重启 searxng 后生效（需先在下方配置 Worker 中继地址与密钥）。' : 'Worker 代理模式已更新，写入 settings.yml 并重启 searxng 后生效。'); }
                  catch (e) { setError(messageFor(e)); }
                  finally { setProxyBusy(false); }
                }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Label htmlFor="proxy-host">Worker 中继地址</Label>
              <Input id="proxy-host" className="h-7 w-56" placeholder="rsa-edge.example.com" value={proxyHost} onChange={e => setProxyHost(e.target.value)} maxLength={253} />
              <Label htmlFor="proxy-key">PROXY_KEY</Label>
              <Input id="proxy-key" className="h-7 w-56" type="password" placeholder={view?.proxyConfig?.keySet ? '已配置，留空保持不变' : 'worker 的 PROXY_KEY'} value={proxyKey} onChange={e => setProxyKey(e.target.value)} maxLength={128} />
              <Button size="sm" variant="outline" disabled={proxyBusy} onClick={async () => {
                setProxyBusy(true); setError(null); setNotice(null);
                try { const r = await api.setProxyConfig(proxyHost.trim(), proxyKey.trim()); setView(prev => prev ? { ...prev, proxyConfig: { host: r.host, keySet: r.keySet }, sourcesVersion: r.sourcesVersion } : prev); setProxyKey(''); setNotice(r.host ? 'Worker 中继已保存，写入 settings.yml 并重启 searxng 后生效。' : 'Worker 中继配置已清空。'); }
                catch (e) { setError(messageFor(e)); }
                finally { setProxyBusy(false); }
              }}>保存中继</Button>
            </div>
            {searxng?.available && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">settings.yml{searxng.fileExists ? (searxng.matches ? ' 与当前配方一致' : ' 落后于当前配方') : ' 尚未生成'}{searxng.recipeVersion ? ` · 配方 ${searxng.recipeVersion}` : ''}</span>
                <Button size="sm" variant="outline" disabled={busy || (searxng.fileExists === true && searxng.matches === true)} onClick={() => { void writeSearxng(); }}>写入 settings.yml</Button>
                <span className="text-xs text-muted-foreground">写入部署目录后需重启 searxng 容器（无热重载）。</span>
              </div>
            )}
          </div>
          {report && <CheckPanel report={report} />}
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
        </CardContent>
      </Card>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-3">
          {creating && <CreateSourceCard busy={busy} onCancel={() => setCreating(false)} onCreate={body => { void create(body); }} />}
          <div className="flex flex-wrap items-center gap-2">
            <Select className="w-36" value={scope} onValueChange={setScope} options={[{ value: 'connected', label: '已登记来源' }, { value: 'catalog', label: '目录候选' }, { value: 'all', label: '全部' }]} />
            <Select className="w-28" value={media} onValueChange={setMedia} options={[{ value: 'all', label: '全部媒体' }, ...Object.entries(MEDIA).map(([k, v]) => ({ value: k, label: v }))]} />
            <Select className="w-36" value={state} onValueChange={setState} options={[{ value: 'all', label: '全部状态' }, ...(Object.keys(STATE) as SourceState[]).map(k => ({ value: k, label: STATE[k] }))]} />
            <Input className="h-8 w-56" placeholder="名称、域名或 ID" value={text} onChange={e => setText(e.target.value)} />
            <span className="ml-auto text-sm text-muted-foreground">{rows.length} 条</span>
          </div>

          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>来源</TableHead><TableHead>媒体</TableHead><TableHead>状态</TableHead><TableHead>有效分</TableHead><TableHead>引擎</TableHead><TableHead className="text-right">启用</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(s => (
                  <TableRow key={s.id} data-state={s.id === selected ? 'selected' : undefined} className="cursor-pointer" onClick={() => setSelected(s.id === selected ? null : s.id)}>
                    <TableCell>
                      <div className="font-medium">{s.name}</div>
                      <div className="text-xs text-muted-foreground">{s.id} · {s.hosts.join(', ') || '无固定域名'}</div>
                      {s.note && <div className="mt-1"><Badge variant="secondary" className="font-normal">{s.note}</Badge></div>}
                    </TableCell>
                    <TableCell className="text-sm">{s.mediaTypes.map(m => MEDIA[m] ?? m).join('、') || <span className="text-muted-foreground">未定</span>}</TableCell>
                    <TableCell><StateBadge state={s.assessment.state} />{s.assessment.detail && <div className="mt-1 text-xs text-muted-foreground">{DETAIL[s.assessment.detail] ?? s.assessment.detail}</div>}</TableCell>
                    <TableCell><QualityCell source={s} /></TableCell>
                    <TableCell className="text-sm">{s.engine ?? '—'}</TableCell>
                    <TableCell className="text-right">
                      <Switch checked={s.desiredEnabled} disabled={busy || (!s.desiredEnabled && !s.assessment.executable)} onCheckedChange={v => { void toggle(s, v); }} onClick={e => e.stopPropagation()} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>

        <div className="min-w-0">
          {current
            ? <SourceEditor key={current.id} source={current} policy={view.policy} builtinEngines={view.builtinEngines} instance={instance} onSaved={d => { replace(d); setNotice('已保存'); }} onError={setError} />
            : <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">点击左侧任一来源，在这里查看与编辑它的资料、执行配方、评分和记录。</div>}
        </div>
      </div>
    </div>
  );
}

function CheckPanel({ report }: { report: CheckReport }) {
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={report.ok ? 'default' : 'destructive'}>{report.ok ? '配置一致' : `发现 ${report.fatal} 项问题`}</Badge>
        <span className="text-muted-foreground">配方 {report.sourcesVersion} · manifest {report.manifestVersion ?? '缺失'}</span>
      </div>
      {report.issues.length === 0 ? <p className="text-muted-foreground">绑定、配方版本、manifest 与实例注册全部一致。</p> : (
        <ul className="list-disc space-y-1 pl-5">
          {[...new Map(report.issues.map(i => [i.code + (i.sourceId ?? ''), i])).values()].map(i => <li key={i.code + (i.sourceId ?? '')}><span className="font-medium">{ISSUE[i.code] ?? i.code}</span>{i.sourceId ? ` · ${i.sourceId}` : ''}<span className="text-muted-foreground">（{i.detail}）</span></li>)}
        </ul>
      )}
    </div>
  );
}

type EditorProps = { source: SourceView; policy: SourcesView['policy']; builtinEngines: string[]; instance: SourcesView['instance']; onSaved: (d: SourceDetail) => void; onError: (m: string) => void };
type RatingDraft = Record<string, number | null>;
type XpathDraft = { engineName: string; shortcut: string; searchUrl: string; resultsXpath: string; urlXpath: string; titleXpath: string; contentXpath: string };

function SourceEditor({ source, policy, builtinEngines, instance, onSaved, onError }: EditorProps) {
  const [tab, setTab] = useState<'profile' | 'binding' | 'rating' | 'history'>('profile');
  const [detail, setDetail] = useState<SourceDetail | null>(null);
  const [profile, setProfile] = useState<SourceProfileSave>(profileOf(source));
  const [mode, setMode] = useState(source.recipe ? (source.recipe.kind === 'builtin' ? source.recipe.engineName : '__xpath__') : 'none');
  const [xpath, setXpath] = useState<XpathDraft>(xpathOf(source.recipe));
  const [hosts, setHosts] = useState(source.allowedHosts.join(', '));
  const [proxy, setProxy] = useState<'cf' | null>(source.proxy ?? null);
  const [rating, setRating] = useState<RatingDraft>(fromRating(null));
  const [evidence, setEvidence] = useState('');
  const [note, setNote] = useState('');
  const [reviewedOn, setReviewedOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [query, setQuery] = useState('');
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.source(source.id).then(d => { if (!alive) return; setDetail(d); setRating(fromRating(d.rating)); setEvidence(d.rating?.evidence.join('\n') ?? ''); setNote(d.rating?.note ?? ''); if (d.rating?.reviewedOn) setReviewedOn(d.rating.reviewedOn); }).catch(e => onError(messageFor(e)));
    return () => { alive = false; };
  }, [source.id]);
  useEffect(() => { setProfile(profileOf(source)); setMode(source.recipe ? (source.recipe.kind === 'builtin' ? source.recipe.engineName : '__xpath__') : 'none'); setXpath(xpathOf(source.recipe)); setHosts(source.allowedHosts.join(', ')); setProxy(source.proxy ?? null); }, [source]);

  const run = async (fn: () => Promise<void>) => { setBusy(true); setMessage(null); onError(''); try { await fn(); } catch (e) { onError(messageFor(e)); } finally { setBusy(false); } };
  const saveProfile = () => run(async () => { const d = await api.updateSource(source.id, { ...profile, priority: Number(profile.priority) }); setDetail(d); onSaved(d); });
  const saveBinding = () => run(async () => {
    const list = hosts.split(/[\s,，]+/).filter(Boolean);
    const body: SourceBindingSave = mode === 'none'
      ? { engine: null, allowedHosts: list }
      : mode === '__xpath__'
        ? { engine: xpath.engineName.trim(), allowedHosts: list, definition: { searchUrl: xpath.searchUrl.trim(), resultsXpath: xpath.resultsXpath.trim(), urlXpath: xpath.urlXpath.trim(), titleXpath: xpath.titleXpath.trim(), contentXpath: xpath.contentXpath.trim(), shortcut: xpath.shortcut.trim() }, proxy }
        : { engine: mode, allowedHosts: list };
    const { record, changed } = await api.bindSource(source.id, body);
    setDetail(record); onSaved(record); setMessage(changed ? '配方已保存；此前的核验已作废，需重新探针核验，并写入 settings.yml、重启 searxng 后引擎才注册。' : '配方未变化。');
  });
  const saveRating = () => run(async () => {
    const values = Object.fromEntries(DIMENSIONS.map(d => [d, rating[d] ?? null]));
    const next = await api.rateSource(source.id, { values, evidence: evidence.split('\n').map(s => s.trim()).filter(Boolean), note, reviewedOn });
    const d = await api.source(source.id); setDetail(d); onSaved(d); setRating(fromRating(next));
    setMessage(next.values && DIMENSIONS.every(k => next.values[k] === null) ? '评分已清除。' : `评分已保存，有效分由服务端计算。`);
  });
  const doProbe = () => run(async () => {
    const r = await api.probeSource(source.id, query.trim()); setProbe(r.probe); setDetail(r.source); onSaved(r.source);
    setMessage(r.probe.status === 'verified' ? '探针通过，已记录核验。确认无误后可打开启用开关。' : '探针未通过，未记录核验。');
  });
  const toggleFrom = (enabled: boolean) => run(async () => { const d = await api.setSourceEnabled(source.id, enabled); setDetail(d); onSaved(d); });

  const tabClass = (active: boolean) => `rounded-md px-2 py-1 text-xs whitespace-nowrap ${active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`;
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3">
          <CardTitle className="text-base">{source.name}</CardTitle>
          <StateBadge state={source.assessment.state} />
          <span className="text-xs text-muted-foreground">{source.id} · {source.hosts.join(', ') || '无固定域名'}</span>
          <div className="ml-auto flex items-center gap-2 text-sm">
            <span>启用</span>
            <Switch checked={source.desiredEnabled} disabled={busy || (!source.desiredEnabled && !source.assessment.executable)} onCheckedChange={v => { void toggleFrom(v); }} />
          </div>
        </div>
        <CardDescription>
          有效分 {source.quality.status === 'unrated' ? '未评分' : source.quality.score}
          {source.quality.expiresOn ? ` · ${source.quality.reviewedOn} 评审，${source.quality.expiresOn} 过期` : ''}
          {source.verifiedOn ? ` · 核验 ${source.verifiedOn}（${source.verifiedBy}，配方 ${source.verifiedRecipeVersion}）` : ' · 尚未核验'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex gap-1">
          {([['profile', '站点资料'], ['binding', '引擎绑定与探针'], ['rating', '人工评分'], ['history', '审计与请求记录']] as const).map(([k, label]) => <button key={k} type="button" className={tabClass(tab === k)} onClick={() => setTab(k)}>{label}</button>)}
        </div>
        {message && <p className="text-sm text-muted-foreground">{message}</p>}

        {tab === 'profile' && (
          <div className="grid gap-4">
            <div className="space-y-4">
              <div className="space-y-2"><Label>展示名</Label><Input value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} /></div>
              <div className="space-y-2">
                <Label>通用发现源</Label>
                <label className="flex items-center gap-1.5 text-sm"><Checkbox checked={profile.general} onCheckedChange={c => setProfile({ ...profile, general: c === true })} />未选类型时参与搜索的通用网页来源</label>
                <p className="text-xs text-muted-foreground">用户没有选择类型标签时，只有勾选此项的来源会被查询。</p>
              </div>
              <div className="space-y-2"><Label>排序优先级（0～9999，小者在前；R3-C 起只按人工分排序）</Label><Input className="w-32" value={String(profile.priority)} onChange={e => setProfile({ ...profile, priority: Number(e.target.value) })} /></div>
              <div className="space-y-2"><Label>用户备注</Label><Input value={profile.note} maxLength={120} onChange={e => setProfile({ ...profile, note: e.target.value })} placeholder="例如：注册登录后可免费下载" /><p className="text-xs text-muted-foreground">展示在用户结果卡片上的提示标签；留空不显示。</p></div>
            </div>
            <div className="space-y-3">
              <CheckGroup title="媒体类型" options={MEDIA} value={profile.mediaTypes} onChange={v => setProfile({ ...profile, mediaTypes: v })} />
              <CheckGroup title="资源形态" options={FORM} value={profile.forms} onChange={v => setProfile({ ...profile, forms: v })} />
              <p className="text-xs text-muted-foreground">原任务、资源种类、交付形式三层判定已合并为这一层标签；用户勾选次要标签时，只查询提供所选形态的来源。</p>
            </div>
            <div><Button size="sm" disabled={busy} onClick={() => { void saveProfile(); }}>保存站点资料</Button><span className="ml-3 text-xs text-muted-foreground">保存后该来源标记为“待适配”，直到有可用配方并完成核验。</span></div>
          </div>
        )}

        {tab === 'binding' && (
          <div className="grid gap-4">
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">内置引擎从列表选择；自定义来源填写声明式 XPath 配方（纯数据，不含任何可执行代码）。保存后需重新探针核验；写入 settings.yml 并重启 searxng 后引擎才会注册。</p>
              <div className="space-y-2"><Label>引擎</Label><Select value={mode} onValueChange={setMode} options={[{ value: 'none', label: '未配置' }, { value: '__xpath__', label: '自定义 XPath 配方' }, ...builtinEngines.map(e => ({ value: e, label: `${e}（内置）` }))]} /></div>
              {mode === '__xpath__' && (
                <div className="space-y-2 rounded-md border p-3">
                  <Input placeholder="引擎名（全局唯一，如 mysite）" value={xpath.engineName} onChange={e => setXpath({ ...xpath, engineName: e.target.value })} />
                  <Input placeholder="shortcut（全局唯一，如 rsamysite）" value={xpath.shortcut} onChange={e => setXpath({ ...xpath, shortcut: e.target.value })} />
                  <Input placeholder="搜索 URL（含一个 {query}，必须 https）" value={xpath.searchUrl} onChange={e => setXpath({ ...xpath, searchUrl: e.target.value })} />
                  <Input placeholder="结果块 XPath" value={xpath.resultsXpath} onChange={e => setXpath({ ...xpath, resultsXpath: e.target.value })} />
                  <Input placeholder="链接 XPath" value={xpath.urlXpath} onChange={e => setXpath({ ...xpath, urlXpath: e.target.value })} />
                  <Input placeholder="标题 XPath" value={xpath.titleXpath} onChange={e => setXpath({ ...xpath, titleXpath: e.target.value })} />
                  <Input placeholder="摘要 XPath" value={xpath.contentXpath} onChange={e => setXpath({ ...xpath, contentXpath: e.target.value })} />
                </div>
              )}
              <div className="space-y-2"><Label>已核对域名（逗号分隔）</Label><Input value={hosts} placeholder="例如 example.com, www.example.com" onChange={e => setHosts(e.target.value)} /></div>
              {mode === '__xpath__' && (
                <label className="flex items-center gap-1.5 text-sm"><Checkbox checked={proxy === 'cf'} onCheckedChange={c => setProxy(c === true ? 'cf' : null)} />经 CF Worker 代理搜索请求（WAF 站点绕过通道，需顶部已保存 Worker 中继地址与 PROXY_KEY；顶部"Worker 代理"为按站点模式时生效）</label>
              )}
              <Button size="sm" disabled={busy} onClick={() => { void saveBinding(); }}>保存配方</Button>
              {source.engine && <p className="text-xs text-muted-foreground">当前配方版本 {source.recipeVersion}{instance ? `；实例${instance.registered.includes(source.engine) ? '已' : '未'}注册该引擎` : '；尚未检查实例'}。</p>}
            </div>
            <div className="space-y-3">
              <Label>受控探针（真实请求一个来源，不调用模型）</Label>
              <div className="flex gap-2"><Input placeholder="已知有结果的样本关键词，例如软件名" value={query} onChange={e => setQuery(e.target.value)} /><Button size="sm" variant="outline" disabled={busy || source.engine === null || !query.trim()} onClick={() => { void doProbe(); }}>执行探针</Button></div>
              <p className="text-xs text-muted-foreground">只有返回结果全部来自已核对域名、且引擎来源一致时才记为核验通过；正常空结果不算通过。</p>
              {probe && (
                <div className="space-y-1 rounded-md border p-3 text-sm">
                  <div><Badge variant={probe.status === 'verified' ? 'default' : 'destructive'}>{probe.status === 'verified' ? '通过' : '未通过'}</Badge><span className="ml-2 text-muted-foreground">{probe.status === 'verified' ? `返回 ${probe.observedCount} 条在范围内` : PROBE_REASON[probe.reason ?? ''] ?? probe.reason}</span></div>
                  {probe.rejected > 0 && <p>越界结果 {probe.rejected} 条已剔除。</p>}
                  {probe.results.slice(0, 5).map(r => <p key={r.url} className="truncate text-muted-foreground">{r.title} · {new URL(r.url).hostname}</p>)}
                </div>
              )}
              {source.verifiedEvidence && <p className="text-xs text-muted-foreground">最近核验：{source.verifiedEvidence}</p>}
            </div>
          </div>
        )}

        {tab === 'rating' && (
          <div className="grid gap-4">
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">只对实际观察到的维度打分；未观察保持“未观察”。有分值的维度必须附证据链接（每行一个）。</p>
              {DIMENSIONS.map(d => (
                <div key={d} className="space-y-1">
                  <div className="text-sm font-medium">{policy.dimensions[d]?.label ?? d}<span className="ml-2 text-xs font-normal text-muted-foreground">权重 {Math.round((policy.dimensions[d]?.weight ?? 0) * 100)}%</span></div>
                  <div className="flex flex-wrap gap-1">
                    <Seg active={rating[d] === null} onClick={() => setRating({ ...rating, [d]: null })}>未观察</Seg>
                    {[0, 1, 2].map(n => <Seg key={n} active={rating[d] === n} onClick={() => setRating({ ...rating, [d]: n })} title={policy.dimensions[d]?.anchors[n]}>{n} 分</Seg>)}
                  </div>
                  {rating[d] !== null && <p className="text-xs text-muted-foreground">{policy.dimensions[d]?.anchors[rating[d] as number]}</p>}
                </div>
              ))}
            </div>
            <div className="space-y-3">
              <div className="space-y-2"><Label>证据（页面地址，每行一个）</Label><Textarea rows={5} value={evidence} onChange={e => setEvidence(e.target.value)} /></div>
              <div className="space-y-2"><Label>样本说明与局限</Label><Textarea rows={3} value={note} onChange={e => setNote(e.target.value)} /></div>
              <div className="space-y-2"><Label>评审日期（UTC）</Label><Input type="date" className="w-44" value={reviewedOn} onChange={e => setReviewedOn(e.target.value)} /></div>
              <Button size="sm" disabled={busy} onClick={() => { void saveRating(); }}>保存评分</Button>
              <p className="text-xs text-muted-foreground">修改评分不会自动启用来源，也不会改动历史审计记录。</p>
            </div>
          </div>
        )}

        {tab === 'history' && (
          <div className="grid gap-4">
            <div>
              <h4 className="mb-2 text-sm font-medium">审计记录</h4>
              {!detail ? <p className="text-sm text-muted-foreground">读取中…</p> : detail.audit.length === 0 ? <p className="text-sm text-muted-foreground">暂无记录</p> : (
                <ul className="space-y-2 text-sm">{detail.audit.map(a => <li key={a.id}><span className="text-muted-foreground">{fmtTime(a.at)}</span> · {a.actor} {ACTION[a.action] ?? a.action}<details className="text-xs text-muted-foreground"><summary className="cursor-pointer">变更前后</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(a.before, null, 1)} → {JSON.stringify(a.after, null, 1)}</pre></details></li>)}</ul>
              )}
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">最近请求记录</h4>
              {!detail ? <p className="text-sm text-muted-foreground">读取中…</p> : detail.health.length === 0 ? <p className="text-sm text-muted-foreground">暂无请求</p> : (
                <ul className="space-y-1 text-sm">{detail.health.map((h, i) => <li key={i}><span className="text-muted-foreground">{fmtTime(h.at)}</span> · {h.outcome}{h.engine ? `（${h.engine}）` : ''}</li>)}</ul>
              )}
              {source.assessment.state === 'cooling_down' && <p className="mt-2 text-xs text-muted-foreground">冷却至 {fmtTime(source.assessment.coolingUntil)}；到期后自动恢复，不扣体验分。</p>}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function profileOf(s: SourceView): SourceProfileSave { return { name: s.name, mediaTypes: [...s.mediaTypes], forms: [...s.forms], general: s.general, priority: s.priority, note: s.note }; }
function xpathOf(recipe: SourceView['recipe']): XpathDraft {
  return { engineName: recipe?.engineName ?? '', shortcut: '', searchUrl: '', resultsXpath: '', urlXpath: '', titleXpath: '', contentXpath: '', ...(recipe?.definition ?? {}) };
}
function CreateSourceCard({ busy, onCancel, onCreate }: { busy: boolean; onCancel: () => void; onCreate: (body: SourceCreateSave) => void }) {
  const [draft, setDraft] = useState<SourceCreateSave>({ id: '', name: '', hosts: [] });
  const hostsText = draft.hosts.join(', ');
  const valid = /^[a-z0-9][a-z0-9-]{0,40}$/.test(draft.id) && draft.name.trim() && hostsText.split(/[\s,，]+/).filter(Boolean).length > 0;
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center justify-between"><span className="text-sm font-medium">新建来源草稿</span><Button size="sm" variant="ghost" onClick={onCancel}>取消</Button></div>
      <div className="grid gap-2 sm:grid-cols-3">
        <Input placeholder="来源 ID（小写字母/数字/连字符）" value={draft.id} onChange={e => setDraft({ ...draft, id: e.target.value })} />
        <Input placeholder="展示名" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
        <Input placeholder="域名（逗号分隔，如 example.com）" value={hostsText} onChange={e => setDraft({ ...draft, hosts: e.target.value.split(/[\s,，]+/).filter(Boolean) })} />
      </div>
      <Button size="sm" disabled={busy || !valid} onClick={() => onCreate(draft)}>创建</Button>
      <p className="text-xs text-muted-foreground">创建后是“仅目录”状态：先在站点资料里填写能力标签，再配置执行配方、探针核验，最后打开启用开关。</p>
    </div>
  );
}
function fromRating(r: { values: Record<string, number | null> } | null): RatingDraft { return Object.fromEntries(DIMENSIONS.map(d => [d, r?.values[d] ?? null])); }
function CheckGroup({ title, options, value, onChange }: { title: string; options: Record<string, string>; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div>
      <Label>{title}</Label>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {Object.entries(options).map(([k, label]) => (
          <label key={k} className="flex items-center gap-1.5 text-sm"><Checkbox checked={value.includes(k)} onCheckedChange={c => onChange(c === true ? [...value, k] : value.filter(v => v !== k))} />{label}</label>
        ))}
      </div>
    </div>
  );
}
function Seg({ active, onClick, title, children }: { active: boolean; onClick: () => void; title?: string; children: React.ReactNode }) {
  return <button type="button" title={title} aria-pressed={active} onClick={onClick} className={`rounded-md border px-2 py-1 text-xs ${active ? 'border-primary bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-muted'}`}>{children}</button>;
}
