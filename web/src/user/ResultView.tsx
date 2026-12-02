import { useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import { chargeNote } from '@/lib/api';
import type { Attempt, Card, Progress, RoundResult } from '@/lib/types';
import { MEDIA_LABELS, FORM_LABELS } from '@/lib/types';

const TIER_LABEL: Record<string, string> = { exact: '标题与关键词一致', contains: '标题包含关键词', other: '保留的其他候选' };
const FAILURE_NOTE: Record<string, string> = {
  budget_exhausted: '本轮达到等待时间或调用上限，已结束。',
  no_eligible_sources: '当前启用的来源没有覆盖这些类型或条件。',
  unknown_source: '提到的来源不在当前启用范围内。',
};
const NO_SEARCH: Record<string, string> = {
  same_target: '目标和条件与上一轮相同，本轮没有发起新的搜索。说“继续”会查下一批来源；调整条件会按新条件重新查询。',
  explain_existing: '这一轮只是解释已有候选，没有发起新的搜索。',
  all_sources_queried: '当前启用的来源已查完，没有新的来源可查。可以调整条件，或由管理员启用更多来源。',
};
const STATE_NOTE: Record<string, string> = {
  continued: '沿用之前的进度，只查了还没问过的来源。',
  adjusted: '两轮之间来源配置有变化，进度已按当前启用的来源重新校验。',
  reset: '目标或条件有变化，按新条件重新开始查询。',
};
const ATTEMPT_LABEL: Record<string, string> = { succeeded: '有结果', empty: '无结果', failed: '失败', attempted: '中断' };

function heading(result: RoundResult) {
  const count = result.results?.length ?? 0;
  if (result.status === 'needs_clarification') return '需要更明确的作品名称或来源';
  if (result.reason === 'model_unavailable' || result.reason === 'model_not_configured') return '暂时无法完成智能理解';
  if (result.status === 'no_search') return '本轮未搜索';
  if (result.status === 'unavailable') return result.charge?.status === 'refused' || result.charge?.status === 'unknown' ? '本轮未扣费，也没有搜索' : '本轮搜索未能完成';
  if (result.execution === 'cancelled') return '搜索已停止，保留已取得的候选';
  return count ? `找到 ${count} 个候选，详情待核实` : '所查来源未返回候选';
}
export function resultHeading(result: RoundResult) { return heading(result); }

function safeUrl(raw: string) {
  try { const url = new URL(raw); return ['http:', 'https:'].includes(url.protocol) ? url : null; } catch { return null; }
}
const labelFor = (type: string) => MEDIA_LABELS[type] ?? type;
const formFor = (form: string) => FORM_LABELS[form] ?? form;

export type SourceInfo = { name: string; note: string; forms: string[] };
export function ResultView({ result, sourceNames }: { result: RoundResult; sourceNames: Map<string, SourceInfo> }) {
  const cards = useMemo(() => (result.results ?? []).map(card => ({ card, url: safeUrl(card.url) })).filter((item): item is { card: Card; url: URL } => item.url !== null), [result]);
  const name = (id: string) => sourceNames.get(id)?.name ?? id;
  const info = (id: string) => sourceNames.get(id) ?? { name: id, note: '', forms: [] };
  const sources = [...new Set((result.tasks ?? []).map(t => t.sourceId))];
  const failures = [...new Set((result.failures ?? []).map(f => f.sourceId))];
  const progress = result.progress;
  const intent = result.intent;
  return (
    <div className="space-y-3">
      <h3 className="font-semibold text-base">{heading(result)}</h3>
      {intent && result.status !== 'no_search' && (
        <p className="text-sm text-muted-foreground">
          目标：{intent.subject ?? '未识别'}
          {intent.mediaTypes?.length ? ` · 类型：${intent.mediaTypes.map(labelFor).join('、')}` : ' · 类型：自动'}
          {intent.forms?.length ? ` · 形态：${intent.forms.map(formFor).join('、')}` : ''}
        </p>
      )}
      {result.status === 'no_search' ? (
        <p className="text-sm">{NO_SEARCH[result.reason ?? ''] ?? '本轮没有发起新的搜索。'}</p>
      ) : null}
      {result.charge && (
        <p className={`text-sm ${result.charge.status === 'refused' || result.charge.status === 'unknown' ? 'text-muted-foreground' : ''}`} data-testid="charge-note">{chargeNote(result.charge)}</p>
      )}
      {cards.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {cards.map(({ card, url }) => (
            <CardView key={card.url} card={card} url={url} source={info(card.sourceId)} />
          ))}
        </div>
      )}
      {result.candidateCounts?.omittedByDisplayLimit ? (
        <p className="text-sm text-muted-foreground">本轮整理 {result.candidateCounts.retainedUnique} 条不同链接，当前显示前 {result.candidateCounts.displayed} 条。</p>
      ) : null}
      {failures.length ? <p className="text-sm text-destructive">{failures.map(name).join('、')} 查询失败或返回异常，本轮覆盖不完整。</p> : null}
      {result.reason && FAILURE_NOTE[result.reason] ? <p className="text-sm text-muted-foreground">{FAILURE_NOTE[result.reason]}</p> : null}
      {!cards.length && result.status === 'not_found' ? <p className="text-sm text-muted-foreground">本次只查询了启用的来源，未返回候选不代表全网不存在。</p> : null}
      {progress && result.status !== 'needs_clarification' && result.status !== 'unavailable' && (
        <ProgressView progress={progress} name={name} attempted={result.attempted ?? []} />
      )}
    </div>
  );
}

function ProgressView({ progress, name, attempted }: { progress: Progress; name: (id: string) => string; attempted: Attempt[] }) {
  const queried = new Set(progress.queried.map(a => a.sourceId));
  return (
    <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm space-y-1">
      {attempted.length ? (
        <p className="text-muted-foreground">
          本轮查询：{attempted.map(a => `${name(a.sourceId)}（${ATTEMPT_LABEL[a.status] ?? a.status}）`).join('、')}
        </p>
      ) : null}
      <p>
        这个目标已查询 {queried.size} / {progress.total} 个启用来源
        {progress.exhausted ? '，已查完。' : progress.remaining > 0 ? `，说“继续”查下一批（还有 ${progress.remaining} 个）。` : '。'}
      </p>
      {progress.resetReason === 'cursor_expired' ? <p className="text-muted-foreground">上一轮的进度已过期，本轮重新开始。</p> : null}
      {STATE_NOTE[progress.state] ? <p className="text-muted-foreground">{STATE_NOTE[progress.state]}</p> : null}
    </div>
  );
}

function CardView({ card, url, source }: { card: Card; url: URL; source: SourceInfo }) {
  const ranking = card.ranking;
  const quality = ranking?.sourceQuality;
  const qualityLabel = quality
    ? ['rated', 'partial'].includes(quality.status) ? `来源体验 ${quality.score} 分（已评 ${Math.round(quality.coverage * 100)}%）`
      : quality.status === 'stale' ? '来源评分已过期，按未评处理'
      : quality.status === 'future' ? '来源评分日期待核对，按未评处理'
      : '来源未评分，按中性处理'
    : null;
  return (
    <article className="rounded-lg border bg-card p-4 space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {source.name}
          {source.forms.map(f => <Badge key={f} variant="secondary" className="ml-1.5 font-normal">{formFor(f)}</Badge>)}
          {source.note && <Badge variant="secondary" className="ml-1.5 font-normal">{source.note}</Badge>}
        </span>
        <Badge variant="secondary">搜索摘要</Badge>
      </div>
      <h4 className="font-medium leading-snug break-words">
        <a href={url.href} target="_blank" rel="noopener noreferrer" className="hover:underline">{card.title}</a>
      </h4>
      <p className="text-sm text-muted-foreground line-clamp-4">{card.snippet || '该来源没有提供可用摘要，请打开原始页面查看。'}</p>
      <span className="text-xs text-muted-foreground">{url.hostname}</span>
      {ranking && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">排序依据</summary>
          <p className="mt-1">{TIER_LABEL[ranking.titleMatch] ?? ranking.titleMatch}{ranking.modelRelevant ? ' · 模型认为相关' : ''}{qualityLabel ? ` · ${qualityLabel}` : ''}</p>
        </details>
      )}
    </article>
  );
}
