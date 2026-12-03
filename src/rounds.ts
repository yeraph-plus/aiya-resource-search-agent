// R3-C: one chat round. Every round queries a bounded batch of not-yet-queried sources for the current target,
// ordered by the effective manual score; later rounds advance through the remaining sources. Cross-round progress
// travels in a signed, short-lived cursor. The full history stays in the browser; the server keeps metadata only.
import { createHash, randomUUID } from 'node:crypto';
import { Budget } from './budget.ts';
import { FORMS, MEDIA, validateIntent } from './contracts.ts';
import type { Intent, Message } from './contracts.ts';
import { assessHit, canonicalUrl, conclude, deduplicate } from './core.ts';
import { safeQuery } from './searxng.ts';
import { byQuality, rankCandidates, RANKING_VERSION } from './ranking.ts';
import type { RatingBook } from './ranking.ts';
import { SourceGate, validPublicLink } from './agent.ts';
import type { EventSink, Observation, PilotSource, Review, SearchReply } from './agent.ts';
import type { CursorCodec } from './cursor.ts';
import { AppError, DEFAULT_SITES_PER_ROUND, MAX_SITES_PER_ROUND } from './settings.ts';

export type RoundRequest = {roundId: string; messages: Message[]; mediaTypes?: string[]; forms?: string[]; cursor?: string};
export type AttemptStatus = 'succeeded' | 'empty' | 'failed' | 'attempted';
export type Attempt = {sourceId: string; status: AttemptStatus};
// queried: every source already asked for this target. A failed source stays failed until an explicit retry.
export type CursorPayload = {v: 1; sid: string; target: string; intent: Intent; eligible: string[]; queried: Attempt[]; exp: number};
export type ProgressState = 'first' | 'continued' | 'adjusted' | 'reset';
// Billing happens once per round, after the plan is known and before any source is queried. free: nothing to charge
// (administrator, price 0, or no search happened). charged/duplicate: the round was paid. refused/unknown: no source
// is queried; unknown means the site never answered definitively and the visitor must not be served for free.
export type ChargeOutcome = {status: 'free' | 'charged' | 'duplicate' | 'refused' | 'unknown'; price: number; balance: number | null; reason?: string};
export type RoundDeps = {sources: PilotSource[]; ratings?: RatingBook; rankingDay?: string; sitesPerRound?: number; search: (source: PilotSource, query: string, budget: Budget) => Promise<SearchReply>; extract?: (messages: Message[], budget: Budget) => Promise<Intent>; review?: (intent: Intent, observations: Observation[], budget: Budget) => Promise<Review>; cursors: CursorCodec; now?: () => number; billing?: {beforeSearch: (plan: {traceId: string; sources: PilotSource[]}) => Promise<ChargeOutcome>}};
export const CURSOR_TTL_MS = 12 * 60 * 60 * 1000;
export const SOURCE_CONCURRENCY = 2;
export const MAX_OBSERVATIONS = 30;
const ROUND_ID = /^[A-Za-z0-9_-]{8,64}$/;
const SID = /^[A-Za-z0-9-]{8,64}$/;
const STATUS: AttemptStatus[] = ['succeeded', 'empty', 'failed', 'attempted'];

export function validateRound(raw: any, sources: PilotSource[], cursorAccepted: (token: string) => boolean = () => true): RoundRequest {
  const invalid = (): never => {throw new Error('invalid round');};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  if (Object.keys(raw).some(k => !['roundId', 'messages', 'mediaTypes', 'forms', 'cursor'].includes(k)) || typeof raw.roundId !== 'string' || !ROUND_ID.test(raw.roundId)) invalid();
  if (!Array.isArray(raw.messages) || !raw.messages.length || raw.messages.length > 20 || raw.messages.at(-1)?.role !== 'user') invalid();
  if (raw.messages.some((m: any) => !m || typeof m !== 'object' || Array.isArray(m) || Object.keys(m).some(k => !['role', 'content'].includes(k)) || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim())) invalid();
  if (raw.messages.reduce((n: number, m: Message) => n + m.content.length, 0) > 12000) invalid();
  if (raw.mediaTypes !== undefined && (!Array.isArray(raw.mediaTypes) || raw.mediaTypes.length > MEDIA.length || new Set(raw.mediaTypes).size !== raw.mediaTypes.length || raw.mediaTypes.some((t: unknown) => typeof t !== 'string' || !MEDIA.includes(t)))) invalid();
  if (raw.forms !== undefined && (!Array.isArray(raw.forms) || raw.forms.length > 4 || new Set(raw.forms).size !== raw.forms.length || raw.forms.some((f: unknown) => typeof f !== 'string' || !FORMS.includes(f)))) invalid();
  if (raw.cursor !== undefined && raw.cursor !== '' && (typeof raw.cursor !== 'string' || !cursorAccepted(raw.cursor))) throw new AppError(400, 'invalid_cursor');
  // Labels are optional explicit conditions; no source switch, price or identity may be submitted.
  return {roundId: raw.roundId, messages: raw.messages, ...(raw.mediaTypes?.length ? {mediaTypes: [...new Set(raw.mediaTypes)] as string[]} : {}), ...(raw.forms?.length ? {forms: raw.forms} : {}), ...(raw.cursor ? {cursor: raw.cursor} : {})};
}

const strip = (text: string) => text.normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '');
const CONTINUE_WORDS = /继续|接着查|接着找|接着搜|还有吗|还有没有|还有没|还有么|再来一批|再来点|再来些|下一批|下一组|换别的来源|换其他来源|换个来源|换个站|换别的站|换其他站|别的来源|其他来源|别的站|其他站|别的网站|其他网站|再查|再找|再搜|再来|更多|不够|没找到|没有找到|找不到|不合适|more|next|othersource|othersources|continue/i;
const EXPLAIN = /(这|那|上面|下面|刚才|以上|这些|那些|第[一二三四五六七八九十\d]+个?|哪个|哪些)[\s\S]{0,20}(是什么|什么意思|为什么|啥意思|区别|靠谱|可靠|安全吗|官方吗|是真的吗|哪个更|怎么选|哪个好)/;
// A short message made only of continuation words skips intent extraction entirely: the cursor already holds the target.
export function continuationKind(text: string): 'continue' | 'retry' | 'other' {
  const t = strip(text);
  if (/^(请|好|那|嗯+)?(重试|重新查|重新搜|重新找|再试|再试一次|再查一次)(一次|一下)?(失败的|失败的那些|失败的来源)?$/.test(t) || /^retry$/i.test(t)) return 'retry';
  if (t.length <= 8 && CONTINUE_WORDS.test(t)) return 'continue';
  return 'other';
}
export const explainLike = (text: string) => EXPLAIN.test(text);
export const sameContinuation = (text: string) => CONTINUE_WORDS.test(strip(text));

export function fingerprint(intent: Intent) {
  const c = intent.constraints;
  return createHash('sha256').update(JSON.stringify([intent.subject.normalize('NFKC').trim(), [...intent.mediaTypes].sort(), [...intent.forms].sort(), c.siteScope, [...c.siteIds].sort(), [...c.excludedSiteIds].sort(), c.season, c.year, c.platform, c.language])).digest('hex');
}
// Hard capability filters, then the manual-score order. Nothing else moves the order.
export function eligibleSources(intent: Intent, sources: PilotSource[], ratings?: RatingBook, onDay?: string): PilotSource[] {
  const c = intent.constraints;
  let eligible = sources.filter(s => s.enabled && s.access === 'searchable')
    .filter(s => !c.excludedSiteIds.includes(s.id) && (c.siteScope !== 'only' || c.siteIds.includes(s.id)))
    .filter(s => !intent.mediaTypes.length || s.mediaTypes.some(t => intent.mediaTypes.includes(t)))
    .filter(s => !intent.forms.length || s.forms.some(f => intent.forms.includes(f)));
  // Unknown media uses general web discovery first, unless the user explicitly named a site.
  if (!intent.mediaTypes.length && c.siteScope === 'any') eligible = eligible.filter(s => s.general);
  return byQuality(eligible, ratings, onDay) as PilotSource[];
}
function readCursor(raw: string | undefined, cursors: CursorCodec, now: number): {prior: CursorPayload | null; expired: boolean} {
  if (!raw) return {prior: null, expired: false};
  const decoded = cursors.decode(raw);
  // A forged token is refused; our own malformed or expired token simply starts over.
  if (!decoded.ok) {if (decoded.reason === 'bad_signature') throw new AppError(400, 'invalid_cursor');return {prior: null, expired: false};}
  const v = decoded.value;
  if (v.v !== 1 || typeof v.sid !== 'string' || !SID.test(v.sid) || typeof v.target !== 'string' || !Array.isArray(v.eligible) || v.eligible.length > 500 || v.eligible.some((x: unknown) => typeof x !== 'string') || !Array.isArray(v.queried) || v.queried.length > 500 || v.queried.some((a: any) => !a || typeof a.sourceId !== 'string' || !STATUS.includes(a.status))) return {prior: null, expired: false};
  let intent: Intent;
  try {intent = validateIntent(v.intent);} catch {return {prior: null, expired: false};}
  if (typeof v.exp !== 'number' || !Number.isFinite(v.exp)) return {prior: null, expired: false};
  if (v.exp <= now) return {prior: null, expired: true};
  return {prior: {v: 1, sid: v.sid, target: v.target, intent, eligible: v.eligible as string[], queried: v.queried as Attempt[], exp: v.exp}, expired: false};
}
function relevantIds(raw: any, observations: Observation[]): string[] {
  const ids = new Set(observations.map(o => o.id));
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.relevantIds) || raw.relevantIds.length > 8 || raw.relevantIds.some((id: unknown) => typeof id !== 'string') || new Set(raw.relevantIds).size !== raw.relevantIds.length || raw.relevantIds.some((id: string) => !ids.has(id))) throw new Error('invalid review');
  return raw.relevantIds;
}

export async function runRound(raw: unknown, deps: RoundDeps, budget: Budget, emit: EventSink = () => {}) {
  const request = validateRound(raw, deps.sources, token => {const d = deps.cursors.decode(token);return d.ok || d.reason !== 'bad_signature';});
  const now = deps.now ?? Date.now, traceId = randomUUID(), day = deps.rankingDay ?? new Date(now()).toISOString().slice(0, 10);
  const sitesPerRound = Math.min(deps.sitesPerRound ?? DEFAULT_SITES_PER_ROUND, MAX_SITES_PER_ROUND);
  const {prior, expired} = readCursor(request.cursor, deps.cursors, now());
  const last = request.messages.at(-1)!.content, kind = continuationKind(last);
  let intent: Intent | null = null, state: ProgressState = 'first', queried: Attempt[] = [], sid: string = randomUUID(), stopped = '', reviewStatus: 'not_run' | 'accepted' | 'fallback' = 'not_run';
  let reviewedIds: string[] | null = null, eligible: PilotSource[] = [], noSearchReason: string | null = null, charge: ChargeOutcome | null = null;
  const observations: (Observation & {sourceId: string})[] = [], failures: {sourceId: string; kind: string}[] = [], tasks: {sourceId: string; query: string; status: string}[] = [], attempted: Attempt[] = [];
  function finish(override?: {status: string; reason: string}) {
    // A search snippet is always a candidate; it does not prove a working file or version.
    const hits = intent ? deduplicate(observations.map(o => {
      const hit = assessHit(intent!, {id: o.id, title: o.title, url: o.url, sourceId: o.sourceId, level: 'search_snippet', fields: {}, forms: []});
      return {...hit, snippet: o.snippet, sourcePosition: o.sourcePosition, match: 'candidate', missing: [...hit.missing, 'detail_not_verified']};
    })) : [];
    // Ranking never filters observations; only the display limit truncates cards.
    const selected = intent ? rankCandidates(hits, intent, deps.sources, reviewedIds ?? [], deps.ratings, day) : [];
    const result = {...conclude({candidates: selected.length, errors: failures.length, completed: !stopped, stopped}), ...override};
    const remaining = intent ? eligible.filter(s => !queried.some(a => a.sourceId === s.id)).length : 0;
    const cursor = intent ? deps.cursors.encode({v: 1, sid, target: fingerprint(intent), intent, eligible: eligible.map(s => s.id), queried, exp: now() + CURSOR_TTL_MS} satisfies CursorPayload) : null;
    return {roundId: request.roundId, traceId, ...result, intent, reviewStatus, results: selected.slice(0, 8), failures, tasks, attempted,
      progress: {state, queried, total: eligible.length, remaining, exhausted: Boolean(intent) && eligible.length > 0 && remaining === 0, resetReason: expired ? 'cursor_expired' : null, noSearchReason},
      cursor, sitesPerRound, used: {...budget.used}, scope: 'selected_sources_only', candidatePolicy: 'list_variants', rankingPolicy: RANKING_VERSION,
      candidateCounts: {retainedUnique: selected.length, displayed: Math.min(selected.length, 8), omittedByDisplayLimit: Math.max(0, selected.length - 8)}, detailVerified: false, commentsRead: false, elapsedMs: budget.clock() - budget.started, charge};
  }
  try {
    budget.check();
    if ((kind === 'continue' || kind === 'retry') && prior && !prior.intent.needsClarification) intent = prior.intent;
    else {
      if (!deps.extract) return finish({status: 'unavailable', reason: 'model_not_configured'});
      emit({stage: 'understanding', message: '正在理解目标和明确条件'});
      try {
        intent = validateIntent(await deps.extract(request.messages, budget), request.messages);
        // Labels are explicit user conditions; they win over what the model inferred for these two fields.
        if (request.mediaTypes?.length) intent.mediaTypes = [...request.mediaTypes];
        if (request.forms?.length) intent.forms = [...request.forms];
      } catch {if (budget.signal.aborted) throw budget.signal.reason;return finish({status: 'unavailable', reason: 'model_unavailable'});}
      const known = new Set(deps.sources.map(s => s.id));
      if ([...intent.constraints.siteIds, ...intent.constraints.excludedSiteIds].some(id => !known.has(id))) return finish({status: 'needs_clarification', reason: 'unknown_source'});
      if (intent.needsClarification) return finish({status: 'needs_clarification', reason: 'ambiguous'});
    }
    eligible = eligibleSources(intent, deps.sources, deps.ratings, day);
    if (prior && prior.target === fingerprint(intent)) {
      // Same target and conditions: continue through unqueried sources. Never start another batch implicitly.
      sid = prior.sid; queried = prior.queried;
      state = JSON.stringify([...prior.eligible].sort()) === JSON.stringify(eligible.map(s => s.id).sort()) ? 'continued' : 'adjusted';
      if (kind === 'retry') queried = queried.filter(a => a.status !== 'failed');
      // Only an explicit continuation (or a sentence that asks to continue) starts the next batch; anything else
      // about the same target — a question about the existing cards, a remark — searches nothing.
      if (kind === 'other' && !sameContinuation(last)) {noSearchReason = explainLike(last) ? 'explain_existing' : 'same_target';return finish({status: 'no_search', reason: noSearchReason});}
    } else {
      // A new or narrowed target is a new task: sources may be queried again and this is stated in the result.
      state = prior ? 'reset' : 'first';
      queried = [];sid = randomUUID();
    }
    if (!eligible.length) return finish({status: 'unavailable', reason: 'no_eligible_sources'});
    // A source whose request was interrupted (no outcome) is asked again; everything else counts as queried.
    const batch = eligible.filter(s => !queried.some(a => a.sourceId === s.id && a.status !== 'attempted')).slice(0, sitesPerRound);
    if (!batch.length) {noSearchReason = 'all_sources_queried';return finish({status: 'no_search', reason: noSearchReason});}
    emit({stage: 'planning', message: `本轮查询 ${batch.length} 个来源：${batch.map(s => s.name).join('、')}`});
    // The charge point: a real batch is about to run. Rounds that search nothing never reach it.
    if (deps.billing) {
      emit({stage: 'charging', message: '正在结算本轮积分'});
      try {charge = await deps.billing.beforeSearch({traceId, sources: batch});}
      catch (e) {if (budget.signal.aborted) throw budget.signal.reason;charge = {status: 'unknown', price: 0, balance: null, reason: 'site_charge_unknown'};}
      if (charge.status === 'refused' || charge.status === 'unknown') {stopped = '';return finish({status: 'unavailable', reason: charge.reason ?? (charge.status === 'unknown' ? 'site_charge_unknown' : 'site_unavailable')});}
    }
    async function execute(source: PilotSource) {
      const entry: Attempt = {sourceId: source.id, status: 'attempted'};queried.push(entry);attempted.push(entry);
      budget.check();emit({stage: 'searching', message: `正在查询${source.name}`, sourceId: source.id});
      try {
        const reply = await deps.search(source, safeQuery(intent!.subject), budget);
        tasks.push({sourceId: source.id, query: intent!.subject, status: reply.status});
        if (reply.failures.length || ['partial', 'unavailable'].includes(reply.status)) {entry.status = 'failed';failures.push({sourceId: source.id, kind: 'source_unresponsive'});}
        else entry.status = reply.status === 'empty' ? 'empty' : 'succeeded';
        for (const [sourcePosition, o] of reply.results.entries()) {
          if (observations.length >= MAX_OBSERVATIONS) break;
          try {
            if (!o.engines.includes(source.engine) || o.engines.some(e => e !== source.engine) || !validPublicLink(o.url, source.allowedHosts)) {failures.push({sourceId: source.id, kind: 'result_scope_rejected'});continue;}
            observations.push({...o, sourcePosition, id: randomUUID(), title: o.title.slice(0, 300), snippet: o.snippet.slice(0, 600), sourceId: source.id, url: canonicalUrl(o.url)});
          } catch {failures.push({sourceId: source.id, kind: 'invalid_result_url'});}
        }
      } catch (e) {
        if (budget.signal.aborted) throw budget.signal.reason;
        tasks.push({sourceId: source.id, query: intent!.subject, status: 'failed'});entry.status = 'failed';failures.push({sourceId: source.id, kind: e instanceof SourceGate ? e.kind : 'request_or_validation_failed'});
      }
    }
    const queue = [...batch];
    await Promise.all(Array.from({length: Math.min(SOURCE_CONCURRENCY, queue.length)}, async () => {while (queue.length) await execute(queue.shift()!);}));
    // One bounded review only marks relevance; it never starts another batch or re-words the query.
    if (deps.review && observations.length) {
      emit({stage: 'reviewing', message: '正在比较候选'});
      try {const review = await deps.review(intent, observations, budget);reviewedIds = relevantIds(review, observations);reviewStatus = 'accepted';}
      catch {reviewStatus = 'fallback'; /* Keep observed cards when review is unavailable or invalid. */ }
    }
    budget.check();
    emit({stage: 'complete', message: observations.length ? '已整理本轮候选' : '本轮所查来源未返回候选'});
    return finish();
  } catch {
    stopped = budget.signal.aborted && budget.signal.reason?.name !== 'TimeoutError' ? 'cancelled' : 'budget_exhausted';
    reviewedIds = null;
    return finish();
  }
}
