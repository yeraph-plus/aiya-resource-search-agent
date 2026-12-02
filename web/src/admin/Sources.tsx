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
import type { CheckReport, ProbeResult, SearxngConfigView, SourceDetail, SourceProfileSave, SourceState, SourceView, SourcesView } from '@/lib/types';

export const MEDIA: Record<string, string> = { anime: '动漫', film: '电影', series: '剧集', game: '游戏', comic: '漫画', book: '小说', audio: '音乐', gallery: '写真', software: '软件' };
const TASK: Record<string, string> = { identity: '识别', resource: '资源', official: '官方入口', profile: '资料', discussion: '讨论' };
const KIND: Record<string, string> = { full_work: '完整作品', subtitle: '字幕', patch: '补丁', mod: '模组', collection: '合集' };
const DELIVERY: Record<string, string> = { page: '网页', play: '在线播放', magnet: '磁力', torrent: '种子', netdisk: '网盘', purchase: '购买', official_download: '官方下载', store: '商店' };
const ROLES = ['resource_candidates', 'official_store', 'web_discovery', 'database', 'community'];
const STATE: Record<SourceState, string> = { catalog_only: '仅目录', recipe_pending: '待适配', engine_missing: '实例缺引擎', verification_pending: '待核验', ready: '可用', cooling_down: '冷却中', disabled: '已关闭' };
const STATE_BADGE: Record<SourceState, 'default' | 'secondary' | 'destructive' | 'outline'> = { catalog_only: 'outline', recipe_pending: 'outline', engine_missing: 'destructive', verification_pending: 'secondary', ready: 'default', cooling_down: 'destructive', disabled: 'outline' };
const DETAIL: Record<string, string> = { no_binding: '尚未绑定引擎配方', not_in_pack: '配方包中没有该引擎', recipe_changed: '配方已更新，需要重新核验', not_checked: '尚未检查实例注册情况', not_registered: '实例未注册该引擎', unverified: '尚未通过探针核验', recent_failures: '近期连续失败，暂缓调度' };
const ACTION: Record<string, string> = { profile: '修改资料', enable: '启用', disable: '关闭', binding: '修改绑定', import_binding: '导入绑定', import_profile: '导入资料', rating: '保存评分', rating_clear: '清除评分', verify: '探针核验通过' };
const ISSUE: Record<string, string> = { recipe_not_in_pack: '绑定指向配方包外的引擎', recipe_changed: '配方版本与绑定不一致', engine_missing: '实例未注册已绑定的引擎', verification_pending: '尚未核验或配方已变更', manifest_missing: '尚未生成 manifest（npm run sources:build）', manifest_outdated: 'manifest 落后于配方包', instance_unchecked: '尚未读取实例注册情况', instance_unreachable: '实例无法连接（/config 请求失败）' };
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

  const load = async () => {
    try { const v = await api.sources(); setView(v); setDays(String(v.policy.expiresAfterDays)); setError(null); }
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

  if (!view) return <p className="text-sm text-muted-foreground">{error ?? '正在读取来源表…'}</p>;
  const instance = view.instance;
  const ready = view.sources.filter(s => s.assessment.state === 'ready').length;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">来源表</CardTitle>
          <CardDescription>
            可用 {ready} · 已登记 {view.sources.length} · 配方包 {view.bundleVersion}
            {instance ? ` · 实例 ${instance.url}（${instance.version ?? '版本未知'}，${fmtTime(instance.checkedAt)} 检查，已注册 ${instance.registered.length} 个引擎）` : ' · 尚未检查实例'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Alert>
            <AlertTitle>三种判断分开维护</AlertTitle>
            <AlertDescription>开关与引擎绑定决定能否查询；人工评分只决定合格来源之间的先后；请求记录只用于故障冷却。关闭来源立即生效，不需要重启 SearXNG。</AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => { void check(); }} disabled={busy}>检查实例与配置漂移</Button>
            <div className="flex items-center gap-2 text-sm"><Label htmlFor="policy-days">评分有效期（天）</Label><Input id="policy-days" className="h-7 w-20" value={days} onChange={e => setDays(e.target.value)} /><Button size="sm" variant="outline" onClick={() => { void savePolicy(); }} disabled={busy}>保存</Button></div>
            {searxng?.available && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">settings.yml{searxng.fileExists ? (searxng.matches ? ' 与配方包一致' : ' 落后于配方包') : ' 尚未生成'}{searxng.recipeVersion ? ` · 配方包 ${searxng.recipeVersion}` : ''}</span>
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
              <TableHead>来源</TableHead><TableHead>媒体</TableHead><TableHead>状态</TableHead><TableHead>有效分</TableHead><TableHead>引擎</TableHead><TableHead>备注</TableHead><TableHead className="text-right">启用</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(s => (
              <TableRow key={s.id} data-state={s.id === selected ? 'selected' : undefined} className="cursor-pointer" onClick={() => setSelected(s.id === selected ? null : s.id)}>
                <TableCell>
                  <div className="font-medium">{s.name}</div>
                  <div className="text-xs text-muted-foreground">{s.id} · {s.hosts.join(', ') || '无固定域名'}</div>
                </TableCell>
                <TableCell className="text-sm">{s.mediaTypes.map(m => MEDIA[m] ?? m).join('、') || <span className="text-muted-foreground">未定</span>}</TableCell>
                <TableCell><StateBadge state={s.assessment.state} />{s.assessment.detail && <div className="mt-1 text-xs text-muted-foreground">{DETAIL[s.assessment.detail] ?? s.assessment.detail}</div>}</TableCell>
                <TableCell><QualityCell source={s} /></TableCell>
                <TableCell className="text-sm">{s.engine ?? '—'}</TableCell>
                <TableCell className="max-w-40 text-sm"><span className="text-muted-foreground">{s.note ? <Badge variant="secondary" className="font-normal">{s.note}</Badge> : '—'}</span></TableCell>
                <TableCell className="text-right">
                  <Switch checked={s.desiredEnabled} disabled={busy || (!s.desiredEnabled && !s.assessment.executable)} onCheckedChange={v => { void toggle(s, v); }} onClick={e => e.stopPropagation()} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {current && <SourceEditor key={current.id} source={current} policy={view.policy} recipes={view.recipes} instance={instance} onSaved={d => { replace(d); setNotice('已保存'); }} onError={setError} />}
    </div>
  );
}

function CheckPanel({ report }: { report: CheckReport }) {
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={report.ok ? 'default' : 'destructive'}>{report.ok ? '配置一致' : `发现 ${report.fatal} 项问题`}</Badge>
        <span className="text-muted-foreground">配方包 {report.bundleVersion} · manifest {report.manifestVersion ?? '缺失'}</span>
      </div>
      {report.issues.length === 0 ? <p className="text-muted-foreground">绑定、配方版本、manifest 与实例注册全部一致。</p> : (
        <ul className="list-disc space-y-1 pl-5">
          {[...new Map(report.issues.map(i => [i.code + (i.sourceId ?? ''), i])).values()].map(i => <li key={i.code + (i.sourceId ?? '')}><span className="font-medium">{ISSUE[i.code] ?? i.code}</span>{i.sourceId ? ` · ${i.sourceId}` : ''}<span className="text-muted-foreground">（{i.detail}）</span></li>)}
        </ul>
      )}
    </div>
  );
}

type EditorProps = { source: SourceView; policy: SourcesView['policy']; recipes: SourcesView['recipes']; instance: SourcesView['instance']; onSaved: (d: SourceDetail) => void; onError: (m: string) => void };
type RatingDraft = Record<string, number | null>;

function SourceEditor({ source, policy, recipes, instance, onSaved, onError }: EditorProps) {
  const [tab, setTab] = useState<'profile' | 'binding' | 'rating' | 'history'>('profile');
  const [detail, setDetail] = useState<SourceDetail | null>(null);
  const [profile, setProfile] = useState<SourceProfileSave>(profileOf(source));
  const [engine, setEngine] = useState(source.engine ?? 'none');
  const [hosts, setHosts] = useState(source.allowedHosts.join(', '));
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
  useEffect(() => { setProfile(profileOf(source)); setEngine(source.engine ?? 'none'); setHosts(source.allowedHosts.join(', ')); }, [source]);

  const run = async (fn: () => Promise<void>) => { setBusy(true); setMessage(null); onError(''); try { await fn(); } catch (e) { onError(messageFor(e)); } finally { setBusy(false); } };
  const saveProfile = () => run(async () => { const d = await api.updateSource(source.id, { ...profile, priority: Number(profile.priority) }); setDetail(d); onSaved(d); });
  const saveBinding = () => run(async () => {
    const list = hosts.split(/[\s,，]+/).filter(Boolean);
    const { record, changed } = await api.bindSource(source.id, { engine: engine === 'none' ? null : engine, allowedHosts: list });
    setDetail(record); onSaved(record); setMessage(changed ? '绑定已更新；此前的核验已作废，需重新探针核验。' : '绑定未变化。');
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

  const recipe = recipes.find(r => r.engineName === source.engine);
  const tabClass = (active: boolean) => `rounded-md px-3 py-1 text-sm ${active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`;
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
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-4">
              <div className="space-y-2"><Label>展示名</Label><Input value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} /></div>
              <div className="space-y-2"><Label>角色</Label><Select value={profile.role} onValueChange={v => setProfile({ ...profile, role: v })} options={[...new Set([...ROLES, profile.role])].map(r => ({ value: r, label: r }))} /></div>
              <div className="space-y-2"><Label>排序优先级（0～9999，小者在前；R3-C 起只按人工分排序）</Label><Input className="w-32" value={String(profile.priority)} onChange={e => setProfile({ ...profile, priority: Number(e.target.value) })} /></div>
              <div className="space-y-2"><Label>用户备注</Label><Input value={profile.note} maxLength={120} onChange={e => setProfile({ ...profile, note: e.target.value })} placeholder="例如：注册登录后可免费下载" /><p className="text-xs text-muted-foreground">展示在用户结果卡片上的提示标签；留空不显示。</p></div>
            </div>
            <div className="space-y-3">
              <CheckGroup title="媒体类型" options={MEDIA} value={profile.mediaTypes} onChange={v => setProfile({ ...profile, mediaTypes: v })} />
              <CheckGroup title="任务" options={TASK} value={profile.tasks} onChange={v => setProfile({ ...profile, tasks: v })} />
              <CheckGroup title="资源种类" options={KIND} value={profile.resourceKinds} onChange={v => setProfile({ ...profile, resourceKinds: v })} />
              <CheckGroup title="交付形式" options={DELIVERY} value={profile.deliveries} onChange={v => setProfile({ ...profile, deliveries: v })} />
            </div>
            <div className="md:col-span-2"><Button size="sm" disabled={busy} onClick={() => { void saveProfile(); }}>保存站点资料</Button><span className="ml-3 text-xs text-muted-foreground">保存后该来源标记为“待适配”，直到有可用配方并完成核验。</span></div>
          </div>
        )}

        {tab === 'binding' && (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">只能绑定配方包里的引擎；域名用于核对返回结果是否属于该站点。绑定变化后需重新探针核验。</p>
              <div className="space-y-2"><Label>引擎</Label><Select value={engine} onValueChange={setEngine} options={[{ value: 'none', label: '未绑定' }, ...recipes.map(r => ({ value: r.engineName, label: `${r.engineName}（${r.kind === 'builtin' ? '内置' : 'XPath'}${r.sourceHosts.length ? `，${r.sourceHosts.join(' ')}` : '，通用发现'}）` }))]} /></div>
              <div className="space-y-2"><Label>已核对域名（逗号分隔）</Label><Input value={hosts} onChange={e => setHosts(e.target.value)} /></div>
              <Button size="sm" disabled={busy} onClick={() => { void saveBinding(); }}>保存绑定</Button>
              {source.engine && <p className="text-xs text-muted-foreground">当前绑定配方版本 {source.recipeVersion}{recipe && recipe.recipeVersion !== source.recipeVersion ? `，配方包现为 ${recipe.recipeVersion}` : ''}{instance ? `；实例${instance.registered.includes(source.engine) ? '已' : '未'}注册该引擎` : '；尚未检查实例'}。</p>}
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
          <div className="grid gap-4 md:grid-cols-2">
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
          <div className="grid gap-4 md:grid-cols-2">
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

function profileOf(s: SourceView): SourceProfileSave { return { name: s.name, mediaTypes: [...s.mediaTypes], tasks: [...s.tasks], resourceKinds: [...s.resourceKinds], deliveries: [...s.deliveries], role: s.role, priority: s.priority, note: s.note }; }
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
