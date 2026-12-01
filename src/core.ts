import type { Intent, Source, Hit } from './contracts.ts';
import { compareSources } from './ranking.ts';
import type { RatingBook } from './ranking.ts';

export function selectSources(intent: Intent, sources: Source[], limit = 3, ratings?: RatingBook, onDay?: string): Source[] {
  const c = intent.constraints;
  return sources.filter(s => s.enabled && s.access === 'searchable')
    .filter(s => !c.excludedSiteIds.includes(s.id) && (c.siteScope !== 'only' || c.siteIds.includes(s.id)))
    .filter(s => !intent.mediaTypes.length || s.mediaTypes.some(t => intent.mediaTypes.includes(t)))
    .filter(s => s.tasks.includes(intent.task))
    .filter(s => intent.task !== 'resource' || intent.resourceKind === 'unspecified' || s.resourceKinds.includes(intent.resourceKind))
    .filter(s => s.deliveries.some(d => !c.excludedDeliveries.includes(d)))
    .sort((a, b) => compareSources(a,b,intent,ratings,onDay))
    .slice(0, limit);
}
const normalized = (s: string) => s.normalize('NFKC').toLocaleLowerCase().replace(/[\s《》「」]/g, '');
export function assessHit(intent: Intent, hit: Hit) {
  const missing: string[] = [];
  if (!['search_snippet', 'detail_page', 'structured_api'].includes(hit.level)) throw new Error('unknown evidence level');
  if (![hit.title, ...(hit.aliases ?? [])].some(t => normalized(t) === normalized(intent.subject))) missing.push('identity');
  if (intent.mediaTypes.length && !intent.mediaTypes.includes(String(hit.fields.mediaType))) missing.push('mediaType');
  for (const key of ['season', 'year', 'platform', 'language'] as const) {
    if (intent.constraints[key] !== null && normalized(String(intent.constraints[key])) !== normalized(String(hit.fields[key] ?? ''))) missing.push(key);
  }
  if (intent.task === 'resource' && intent.resourceKind !== 'unspecified' && hit.fields.resourceKind !== intent.resourceKind) missing.push('resourceKind');
  if (intent.constraints.excludedDeliveries.includes(hit.delivery)) missing.push('delivery');
  if (intent.constraints.excludedSiteIds.includes(hit.sourceId) || (intent.constraints.siteScope === 'only' && !intent.constraints.siteIds.includes(hit.sourceId))) missing.push('source');
  return { ...hit, match: missing.length ? 'candidate' : 'matched', missing };
}
export function canonicalUrl(raw: string): string {
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('invalid result URL');
  url.hash = '';
  return url.href;
}
export function deduplicate(hits: Hit[]): Hit[] {
  const grouped = new Map<string, Hit>();
  for (const hit of hits) {
    const key = JSON.stringify([canonicalUrl(hit.url), hit.workId ?? null, ...['mediaType', 'year', 'season', 'platform', 'language', 'edition', 'resourceKind'].map(k => hit.fields[k]), hit.delivery]);
    const observations = hit.observations ?? [{id: hit.id, sourceId: hit.sourceId, level: hit.level, originId: hit.originId}];
    const old = grouped.get(key);
    if (old) old.observations = [...new Map([...old.observations!, ...observations].map(o => [o.id, o])).values()];
    else grouped.set(key, {...hit, observations: [...observations]});
  }
  return [...grouped.values()];
}
// Only asserted origin IDs can establish independent origins; unrelated URLs alone cannot.
export function independentEvidence(hits: Hit[]) { return new Set(hits.flatMap(h => h.observations ?? [h]).map(h => h.originId).filter(Boolean)).size; }
export function resolveCitations(ids: string[], hits: Hit[]): Hit[] {
  if (new Set(hits.map(h => h.id)).size !== hits.length) throw new Error('duplicate result ID');
  const byId = new Map(hits.map(h => [h.id, h]));
  if (ids.some(id => !byId.has(id))) throw new Error('unknown result ID');
  return [...new Set(ids)].map(id => byId.get(id)!);
}
export function conclude({ matches = 0, candidates = 0, completed = true, errors = 0, ambiguous = false, noSources = false, stopped = '' } = {}) {
  if (stopped === 'cancelled') return { status: matches + candidates ? 'partial' : 'unavailable', execution: 'cancelled', reason: stopped };
  if (ambiguous) return { status: 'needs_clarification', reason: 'ambiguous' };
  if (noSources) return { status: 'unavailable', reason: 'no_eligible_sources' };
  if (stopped || !completed) return { status: matches + candidates ? 'partial' : 'unavailable', reason: stopped || 'budget_exhausted' };
  if (errors) return { status: matches + candidates ? 'partial' : 'unavailable', reason: 'providers_unavailable' };
  if (matches) return { status: 'complete', reason: 'sufficient' };
  if (candidates) return { status: 'partial', reason: 'no_match' };
  return { status: 'not_found', reason: 'no_match' };
}
