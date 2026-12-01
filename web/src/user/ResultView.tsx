import { useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import type { Card, SearchResult } from '@/lib/types';

const TIER_LABEL: Record<string, string> = { exact: '标题与关键词一致', contains: '标题包含关键词', other: '保留的其他候选' };
const FAILURE_NOTE: Record<string, string> = {
  budget_exhausted: '本轮达到等待时间或调用上限，已结束补查。',
  no_eligible_sources: '当前启用的来源没有覆盖这些类型或条件。',
  unknown_source: '提到的来源不在当前启用范围内。',
};

function heading(result: SearchResult) {
  const count = result.results?.length ?? 0;
  if (result.status === 'needs_clarification') return '需要更明确的作品名称或来源';
  if (result.reason === 'model_unavailable' || result.reason === 'model_not_configured') return '暂时无法完成智能理解';
  if (result.status === 'unavailable') return '本轮搜索未能完成';
  if (result.execution === 'cancelled') return '搜索已停止，保留已取得的候选';
  return count ? `找到 ${count} 个候选，详情待核实` : '所查来源未返回候选';
}
export function resultHeading(result: SearchResult) { return heading(result); }

function safeUrl(raw: string) {
  try { const url = new URL(raw); return ['http:', 'https:'].includes(url.protocol) ? url : null; } catch { return null; }
}

export function ResultView({ result, sourceNames }: { result: SearchResult; sourceNames: Map<string, string> }) {
  const cards = useMemo(() => (result.results ?? []).map(card => ({ card, url: safeUrl(card.url) })).filter((item): item is { card: Card; url: URL } => item.url !== null), [result]);
  const name = (id: string) => sourceNames.get(id) ?? id;
  const sources = [...new Set((result.tasks ?? []).map(t => t.sourceId))];
  const failures = [...new Set((result.failures ?? []).map(f => f.sourceId))];
  return (
    <div className="space-y-3">
      <h3 className="font-semibold text-base">{heading(result)}</h3>
      {result.intent && (
        <p className="text-sm text-muted-foreground">目标：{result.intent.subject ?? '未识别'} · 查询来源：{sources.map(name).join('、') || '尚未查询'}</p>
      )}
      {cards.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {cards.map(({ card, url }) => (
            <CardView key={card.url} card={card} url={url} sourceName={name(card.sourceId)} />
          ))}
        </div>
      )}
      {result.candidateCounts?.omittedByDisplayLimit ? (
        <p className="text-sm text-muted-foreground">本轮整理 {result.candidateCounts.retainedUnique} 条不同链接，当前显示前 {result.candidateCounts.displayed} 条。</p>
      ) : null}
      {failures.length ? <p className="text-sm text-destructive">{failures.map(name).join('、')} 查询失败或返回异常，本轮覆盖不完整。</p> : null}
      {result.reason && FAILURE_NOTE[result.reason] ? <p className="text-sm text-muted-foreground">{FAILURE_NOTE[result.reason]}</p> : null}
      {!cards.length && result.status === 'not_found' ? <p className="text-sm text-muted-foreground">本次只查询了所选来源，未返回候选不代表全网不存在。</p> : null}
    </div>
  );
}

function CardView({ card, url, sourceName }: { card: Card; url: URL; sourceName: string }) {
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
        <span>{sourceName}</span>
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
