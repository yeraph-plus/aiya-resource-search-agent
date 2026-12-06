import { useEffect, useMemo, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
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
import type { CheckReport, SearxngConfigView, SourceDetail, SourceProfileSave, SourceState, SourceView, SourcesView } from '@/lib/types';
import { FORM_LABELS } from '@/lib/types';

export const MEDIA: Record<string, string> = { anime: '动漫', film: '电影', series: '剧集', game: '游戏', comic: '漫画', book: '小说', audio: '音乐', gallery: '写真', software: '软件' };
const FORM: Record<string, string> = FORM_LABELS;
const STATE: Record<SourceState, string> = { catalog_only: '仅目录', recipe_pending: '待适配', engine_missing: '实例缺引擎', verification_pending: '待核验', ready: '可用', cooling_down: '冷却中', disabled: '已关闭' };
const STATE_BADGE: Record<SourceState, 'default' | 'secondary' | 'destructive' | 'outline'> = { catalog_only: 'outline', recipe_pending: 'outline', engine_missing: 'destructive', verification_pending: 'secondary', ready: 'default', cooling_down: 'destructive', disabled: 'outline' };
const DETAIL: Record<string, string> = { no_binding: '尚未配置执行配方', not_checked: '尚未检查实例注册情况', not_registered: '实例未注册该引擎', unverified: '尚未通过探针核验', recent_failures: '近期连续失败，暂缓调度' };
const ACTION: Record<string, string> = { profile: '修改资料', enable: '启用', disable: '关闭', binding: '保存配方', import_binding: '导入配方', import_profile: '导入资料', rating: '保存评分', rating_clear: '清除评分', verify: '探针核验通过' };
const ISSUE: Record<string, string> = { recipe_corrupt: '配方内容与版本不一致', engine_missing: '实例未注册已绑定的引擎', verification_pending: '尚未核验或配方已变更', manifest_missing: '尚未生成 manifest', manifest_outdated: 'manifest 落后于当前配方', instance_unchecked: '尚未读取实例注册情况', instance_unreachable: '实例无法连接（/config 请求失败）' };
const DIMENSIONS = ['cleanliness', 'directness', 'accessibility', 'titleClarity', 'linkIntegrity'];
const fmtTime = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false });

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
  const [media, setMedia] = useState('all');
  const [state, setState] = useState('all');
  const [text, setText] = useState('');
  const [report, setReport] = useState<CheckReport | null>(null);
  const [searxng, setSearxng] = useState<SearxngConfigView | null>(null);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState('');
  const [proxyBusy, setProxyBusy] = useState(false);

  const load = async () => {
    try { const v = await api.sources(); setView(v); setDays(String(v.policy.expiresAfterDays)); setError(null); }
    catch (e) { setError(messageFor(e)); }
    try { setSearxng(await api.searxngConfig()); } catch { setSearxng({ available: false }); }
  };
  useEffect(() => { void load(); }, []);
  const replace = (detail: SourceDetail) => setView(v => v ? { ...v, sources: v.sources.map(s => s.id === detail.id ? detail : s) } : v);

  const rows = useMemo(() => (view?.sources ?? []).filter(s =>
    (media === 'all' || s.mediaTypes.includes(media)) && (state === 'all' || s.assessment.state === state) &&
    (!text || s.name.toLowerCase().includes(text.toLowerCase()) || s.id.includes(text) || s.hosts.some(h => h.includes(text)))), [view, media, state, text]);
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
  const searxngStatus = searxng?.available ? (searxng.fileExists ? (searxng.matches ? '配置一致' : '配置落后') : '未生成') : null;

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">来源表</CardTitle>
          <CardDescription>
            可用 {ready} · 已登记 {view.sources.length} · 配方 {view.sourcesVersion}
            {instance ? ` · 实例 ${instance.url}（${instance.version ?? '版本未知'}，已注册 ${instance.registered.length} 个引擎）` : ' · 尚未检查实例'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* 单行工具条：来源核验与筛选合并，换行只在窄屏发生 */}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" className="h-8" onClick={() => { void check(); }} disabled={busy}>检查漂移</Button>
            {searxng?.available && (
              <Button size="sm" variant="outline" className="h-8" disabled={busy || (searxng.fileExists === true && searxng.matches === true)} onClick={() => { void writeSearxng(); }} title="写入部署目录的 settings.yml，之后需重启 searxng 容器">写入 settings.yml{searxngStatus ? `（${searxngStatus}）` : ''}</Button>
            )}
            <span className="flex items-center gap-1 text-sm"><Label htmlFor="policy-days" className="whitespace-nowrap">评分有效期</Label><Input id="policy-days" className="h-8 w-16" value={days} onChange={e => setDays(e.target.value)} /><span className="text-muted-foreground">天</span></span>
            <Select className="w-40" value={view.proxyPolicy ?? 'per-source'} disabled={proxyBusy}
              options={[{ value: 'per-source', label: '代理：按站点' }, { value: 'all', label: '代理：全部经 Worker' }, { value: 'off', label: '代理：全部直连' }]}
              onValueChange={async v => {
                setProxyBusy(true);
                try { const r = await api.setProxyPolicy(v as 'off' | 'per-source' | 'all'); setView(prev => prev ? { ...prev, proxyPolicy: r.mode as 'off' | 'per-source' | 'all', sourcesVersion: r.sourcesVersion } : prev); setNotice(r.mode === 'all' ? '已全局启用 Worker 代理：写入 settings.yml 并重启 searxng 后生效（中继地址在“设置”页配置）。' : 'Worker 代理模式已更新，写入 settings.yml 并重启 searxng 后生效。'); }
                catch (e) { setError(messageFor(e)); }
                finally { setProxyBusy(false); }
              }}
            />
            <span className="mx-1 h-5 w-px bg-border" aria-hidden />
            <Select className="w-28" value={media} onValueChange={setMedia} options={[{ value: 'all', label: '全部媒体' }, ...Object.entries(MEDIA).map(([k, v]) => ({ value: k, label: v }))]} />
            <Select className="w-32" value={state} onValueChange={setState} options={[{ value: 'all', label: '全部状态' }, ...(Object.keys(STATE) as SourceState[]).map(k => ({ value: k, label: STATE[k] }))]} />
            <Input className="h-8 w-48" placeholder="名称、域名或 ID" value={text} onChange={e => setText(e.target.value)} />
            <span className="ml-auto text-sm text-muted-foreground">{rows.length} 条</span>
          </div>
          {report && <CheckPanel report={report} />}
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
        </CardContent>
      </Card>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
        {/* 左列表内部滚动，不横向扩展 */}
        <div className="max-h-[calc(100vh-14rem)] overflow-y-auto rounded-lg border">
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-background">
              <TableRow>
                <TableHead>来源</TableHead><TableHead className="w-28">状态</TableHead><TableHead className="w-20">有效分</TableHead><TableHead className="w-16 text-right">启用</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(s => (
                <TableRow key={s.id} data-state={s.id === selected ? 'selected' : undefined} className="cursor-pointer" onClick={() => setSelected(s.id === selected ? null : s.id)}>
                  <TableCell className="max-w-0">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate font-medium">{s.name}</span>
                      <span className="truncate text-xs text-muted-foreground">{s.hosts.join(', ') || s.id}</span>
                      {s.note && <Badge variant="secondary" className="shrink-0 font-normal">{s.note}</Badge>}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{s.mediaTypes.map(m => MEDIA[m] ?? m).join('、') || '未定类型'} · {s.id}</div>
                  </TableCell>
                  <TableCell><StateBadge state={s.assessment.state} />{s.assessment.detail && <div className="mt-1 text-xs text-muted-foreground">{DETAIL[s.assessment.detail] ?? s.assessment.detail}</div>}</TableCell>
                  <TableCell className="text-sm"><QualityCell source={s} /></TableCell>
                  <TableCell className="text-right">
                    <span title={s.desiredEnabled ? undefined : s.assessment.executable ? undefined : `不可启用：${DETAIL[s.assessment.detail ?? ''] ?? '来源未就绪（配方、实例或核验未通过）'}`}>
                      <Switch checked={s.desiredEnabled} disabled={busy || (!s.desiredEnabled && !s.assessment.executable)} onCheckedChange={v => { void toggle(s, v); }} onClick={e => e.stopPropagation()} />
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        <div className="min-w-0">
          {current
            ? <SourceEditor key={current.id} source={current} policy={view.policy} onSaved={d => { replace(d); setNotice('已保存'); }} onError={setError} />
            : <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">点击左侧任一来源，在这里调整资料、评分与开关。执行配方经导入接口维护，调用日志见“日志”页。</div>}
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

type EditorProps = { source: SourceView; policy: SourcesView['policy']; onSaved: (d: SourceDetail) => void; onError: (m: string) => void };
type RatingDraft = Record<string, number | null>;

function SourceEditor({ source, policy, onSaved, onError }: EditorProps) {
  const [tab, setTab] = useState<'profile' | 'rating' | 'audit'>('profile');
  const [detail, setDetail] = useState<SourceDetail | null>(null);
  const [profile, setProfile] = useState<SourceProfileSave>(profileOf(source));
  const [rating, setRating] = useState<RatingDraft>(fromRating(null));
  const [evidence, setEvidence] = useState('');
  const [note, setNote] = useState('');
  const [reviewedOn, setReviewedOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.source(source.id).then(d => { if (!alive) return; setDetail(d); setRating(fromRating(d.rating)); setEvidence(d.rating?.evidence.join('\n') ?? ''); setNote(d.rating?.note ?? ''); if (d.rating?.reviewedOn) setReviewedOn(d.rating.reviewedOn); }).catch(e => onError(messageFor(e)));
    return () => { alive = false; };
  }, [source.id]);
  useEffect(() => { setProfile(profileOf(source)); }, [source]);

  const run = async (fn: () => Promise<void>) => { setBusy(true); setMessage(null); onError(''); try { await fn(); } catch (e) { onError(messageFor(e)); } finally { setBusy(false); } };
  const saveProfile = () => run(async () => { const d = await api.updateSource(source.id, { ...profile, priority: Number(profile.priority) }); setDetail(d); onSaved(d); });
  const saveRating = () => run(async () => {
    const values = Object.fromEntries(DIMENSIONS.map(d => [d, rating[d] ?? null]));
    const next = await api.rateSource(source.id, { values, evidence: evidence.split('\n').map(s => s.trim()).filter(Boolean), note, reviewedOn });
    const d = await api.source(source.id); setDetail(d); onSaved(d); setRating(fromRating(next));
    setMessage(next.values && DIMENSIONS.every(k => next.values[k] === null) ? '评分已清除。' : '评分已保存，有效分由服务端计算。');
  });
  const toggleFrom = (enabled: boolean) => run(async () => { const d = await api.setSourceEnabled(source.id, enabled); setDetail(d); onSaved(d); });

  const tabClass = (active: boolean) => `rounded-md px-2 py-1 text-xs whitespace-nowrap ${active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`;
  const notReady = !source.desiredEnabled && !source.assessment.executable;
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3">
          <CardTitle className="text-base">{source.name}</CardTitle>
          <StateBadge state={source.assessment.state} />
          <span className="text-xs text-muted-foreground">{source.id} · {source.hosts.join(', ') || '无固定域名'}</span>
          <div className="ml-auto flex items-center gap-2 text-sm">
            <span>启用</span>
            <span title={notReady ? `不可启用：${DETAIL[source.assessment.detail ?? ''] ?? '来源未就绪（配方、实例或核验未通过）'}` : undefined}>
              <Switch checked={source.desiredEnabled} disabled={busy || notReady} onCheckedChange={v => { void toggleFrom(v); }} />
            </span>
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
          {([['profile', '站点配置'], ['rating', '人工评分'], ['audit', '操作审计']] as const).map(([k, label]) => <button key={k} type="button" className={tabClass(tab === k)} onClick={() => setTab(k)}>{label}</button>)}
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
              <div className="space-y-2"><Label>排序优先级（0～9999，小者在前；只按人工分排序）</Label><Input className="w-32" value={String(profile.priority)} onChange={e => setProfile({ ...profile, priority: Number(e.target.value) })} /></div>
              <div className="space-y-2"><Label>用户备注</Label><Input value={profile.note} maxLength={120} onChange={e => setProfile({ ...profile, note: e.target.value })} placeholder="例如：注册登录后可免费下载" /><p className="text-xs text-muted-foreground">展示在用户结果卡片上的提示标签；留空不显示。</p></div>
            </div>
            <div className="space-y-3">
              <CheckGroup title="媒体类型" options={MEDIA} value={profile.mediaTypes} onChange={v => setProfile({ ...profile, mediaTypes: v })} />
              <CheckGroup title="资源形态" options={FORM} value={profile.forms} onChange={v => setProfile({ ...profile, forms: v })} />
              <p className="text-xs text-muted-foreground">执行配方（引擎、XPath、已核对域名、Worker 代理）属于站点配置数据，经导入接口（sources:import / export）维护，不在页面编辑；调用记录见“日志”页。</p>
            </div>
            <div><Button size="sm" disabled={busy} onClick={() => { void saveProfile(); }}>保存站点配置</Button></div>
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

        {tab === 'audit' && (
          <div>
            {!detail ? <p className="text-sm text-muted-foreground">读取中…</p> : detail.audit.length === 0 ? <p className="text-sm text-muted-foreground">暂无记录</p> : (
              <ul className="space-y-2 text-sm">{detail.audit.map(a => <li key={a.id}><span className="text-muted-foreground">{fmtTime(a.at)}</span> · {a.actor} {ACTION[a.action] ?? a.action}<details className="text-xs text-muted-foreground"><summary className="cursor-pointer">变更前后</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(a.before, null, 1)} → {JSON.stringify(a.after, null, 1)}</pre></details></li>)}</ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function profileOf(s: SourceView): SourceProfileSave { return { name: s.name, mediaTypes: [...s.mediaTypes], forms: [...s.forms], general: s.general, priority: s.priority, note: s.note }; }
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
