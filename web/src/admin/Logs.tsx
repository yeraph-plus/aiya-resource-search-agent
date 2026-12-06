import { useEffect, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api, messageFor } from '@/lib/api';
import type { HealthLogEntry, SourcesView } from '@/lib/types';

const OUTCOME: Record<string, string> = {
  observed: '有结果',
  empty: '空结果',
  failed: '失败',
  engine_missing: '实例缺引擎',
  gate_source_disabled: '调度拒绝（已关闭）',
};
const fmtTime = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false });

export function Logs() {
  const [view, setView] = useState<SourcesView | null>(null);
  const [entries, setEntries] = useState<HealthLogEntry[] | null>(null);
  const [sourceId, setSourceId] = useState('all');
  const [outcome, setOutcome] = useState('all');
  const [limit, setLimit] = useState('200');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setBusy(true); setError(null);
    try { setEntries((await api.healthLog({ sourceId: sourceId === 'all' ? undefined : sourceId, outcome: outcome === 'all' ? undefined : outcome, limit: Number(limit) || 200 })).entries); }
    catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); void api.sources().then(setView).catch(() => {}); }, []);
  useEffect(() => { void load(); }, [sourceId, outcome]);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">站点调用日志</CardTitle>
          <CardDescription>全部来源的请求记录（仅保留最近 24 小时），只用于故障冷却判断，不参与扣费。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-sm"><Label htmlFor="log-source">来源</Label>
              <Select id="log-source" className="w-44" value={sourceId} onValueChange={setSourceId} options={[{ value: 'all', label: '全部来源' }, ...(view?.sources ?? []).map(s => ({ value: s.id, label: s.name }))]} />
            </div>
            <div className="flex items-center gap-1.5 text-sm"><Label htmlFor="log-outcome">结果</Label>
              <Select id="log-outcome" className="w-36" value={outcome} onValueChange={setOutcome} options={[{ value: 'all', label: '全部结果' }, ...Object.entries(OUTCOME).map(([k, v]) => ({ value: k, label: v }))]} />
            </div>
            <div className="flex items-center gap-1.5 text-sm"><Label htmlFor="log-limit">条数</Label>
              <Input id="log-limit" className="h-8 w-20" value={limit} onChange={e => setLimit(e.target.value)} maxLength={4} />
            </div>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { void load(); }}>刷新</Button>
            <span className="ml-auto text-sm text-muted-foreground">{entries ? `${entries.length} 条` : ''}</span>
          </div>
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          <div className="max-h-[70vh] overflow-y-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40">时间</TableHead><TableHead>来源</TableHead><TableHead className="w-44">结果</TableHead><TableHead className="w-40">引擎</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(entries ?? []).map((e, i) => (
                  <TableRow key={i}>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{fmtTime(e.at)}</TableCell>
                    <TableCell className="text-sm">{e.sourceName} <span className="text-xs text-muted-foreground">{e.sourceId}</span></TableCell>
                    <TableCell className="text-sm">{OUTCOME[e.outcome] ?? e.outcome}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{e.engine ?? '—'}</TableCell>
                  </TableRow>
                ))}
                {entries && entries.length === 0 && <TableRow><TableCell colSpan={4} className="text-sm text-muted-foreground">暂无记录</TableCell></TableRow>}
                {!entries && <TableRow><TableCell colSpan={4} className="text-sm text-muted-foreground">读取中…</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
