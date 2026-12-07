// R3-K: the running source table is the single truth — profile, binding AND the declarative recipe.
// catalog.json / registry.json are one-time first-boot seeds; validation funnels through source-validate.ts.
import { AppError } from './settings.ts';
import { FORMS, MEDIA } from './contracts.ts';
import { DIMENSIONS, sourceQuality, validateRatings } from './ranking.ts';
import type { RatingBook, RatingProfile } from './ranking.ts';
import type { PilotSource } from './agent.ts';
import { canonical, digest, manifestOf, managedBlockOf, BUILTIN_RELAY } from './recipes.ts';
import type { Manifest, RecipeRecord } from './recipes.ts';
import { isValidId, recipeVersionOf, validateBinding, validateProfile } from './source-validate.ts';
import type { Recipe } from './source-validate.ts';
import type { AppStore } from './storage.ts';

export type SourceState = 'catalog_only' | 'recipe_pending' | 'engine_missing' | 'verification_pending' | 'ready' | 'cooling_down' | 'disabled';
export type Instance = {registered: string[]; version: string | null; checkedAt: number; url: string};
export type SourceRecord = {
  id: string; name: string; hosts: string[]; urls: string[];
  mediaTypes: string[]; forms: string[]; general: boolean;
  priority: number; access: string;
  engine: string | null; allowedHosts: string[]; recipe: Recipe | null; recipeVersion: string | null; proxy: 'cf' | null;
  verifiedRecipeVersion: string | null; verifiedOn: string | null; verifiedBy: string | null; verifiedEvidence: string | null;
  desiredEnabled: boolean; profileConfirmed: boolean; origin: string; note: string; createdAt: number; updatedAt: number;
};
type Dimension = typeof DIMENSIONS[number];
export type RatingInput = {values: Record<Dimension, number | null>; evidence: string[]; note: string; reviewedOn?: string};
export type Assessment = {state: SourceState; detail: string | null; executable: boolean; coolingUntil: number};
export type SourceView = SourceRecord & {assessment: Assessment; quality: ReturnType<typeof sourceQuality>};
export type AuditEntry = {id: number; sourceId: string; at: number; actor: string; action: string; before: unknown; after: unknown};
export type HealthEntry = {outcome: string; engine: string | null; recipeVersion: string | null; at: number};
export type Issue = {code: string; sourceId?: string; detail: string};
export type CheckReport = {ok: boolean; fatal: number; sourcesVersion: string; manifestVersion: string | null; instance: Instance | null; issues: Issue[]};
export type ExportedSource = {id: string; name: string; mediaTypes: string[]; forms: string[]; general: boolean; priority: number; engine: string | null; allowedHosts: string[]; recipe: Recipe | null; proxy: 'cf' | null; desiredEnabled: boolean; note?: string; verification: {engine: string; recipeVersion: string; on: string; by: string; evidence: string} | null; rating: RatingProfile | null; updatedAt: number};
export type ExportFile = {format: 'resource-search-agent-sources'; version: 1; exportedAt: string; sourcesVersion: string; sources: ExportedSource[]};
export type ImportReport = {updated: string[]; skipped: {id: string; reason: string}[]; keptDisabled: string[]; verificationReset: string[]};

const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const HEALTHY = ['observed', 'empty'];
const COOLING_AFTER = 3, COOLING_MS = 10 * 60 * 1000, COOLING_WINDOW = 15 * 60 * 1000;
const COLUMNS = 'id,name,hosts,urls,media_types,forms,general,priority,access,engine,allowed_hosts,recipe,recipe_version,verified_recipe_version,verified_on,verified_by,verified_evidence,desired_enabled,profile_confirmed,origin,note,created_at,updated_at,proxy';
const PLACEHOLDERS = COLUMNS.split(',').map(() => '?').join(',');

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value) || !value.trim()) throw new AppError(400, 'invalid_source');
  return value.trim();
}
function profile(raw: any, policy: RatingBook, id: string): RatingProfile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !['values', 'evidence', 'note', 'reviewedOn', 'reviewer', 'basis'].includes(k)) || !Object.hasOwn(raw, 'values')) throw new AppError(400, 'invalid_source');
  const candidate: RatingProfile = {reviewedOn: raw.reviewedOn ?? null, reviewer: raw.reviewer ?? null, basis: raw.basis ?? 'unrated', evidence: raw.evidence, note: raw.note, values: raw.values};
  if (candidate.basis === 'unrated') {candidate.reviewedOn = null; candidate.reviewer = null;}
  try {return validateRatings({...policy, profiles: {[id]: candidate}}, new Set([id])).profiles[id];}
  catch {throw new AppError(400, 'invalid_rating');}
}
const unrated = (p: RatingProfile | null) => !p || DIMENSIONS.every(d => p.values[d] === null);
const readProfile = (r: any): RatingProfile => ({reviewedOn: r.reviewed_on, reviewer: r.reviewer, basis: r.basis, evidence: JSON.parse(r.evidence), note: r.note, values: JSON.parse(r.dimension_values)});
const parse = (r: any): SourceRecord => ({
  id: r.id, name: r.name, hosts: JSON.parse(r.hosts), urls: JSON.parse(r.urls), mediaTypes: JSON.parse(r.media_types), forms: JSON.parse(r.forms), general: r.general === 1,
  priority: r.priority, access: r.access, engine: r.engine, allowedHosts: JSON.parse(r.allowed_hosts), recipe: r.recipe ? JSON.parse(r.recipe) : null, recipeVersion: r.recipe_version,
  verifiedRecipeVersion: r.verified_recipe_version, verifiedOn: r.verified_on, verifiedBy: r.verified_by, verifiedEvidence: r.verified_evidence,
  desiredEnabled: r.desired_enabled === 1, profileConfirmed: r.profile_confirmed === 1, origin: r.origin, note: r.note ?? '', createdAt: r.created_at, updatedAt: r.updated_at, proxy: r.proxy ?? null,
});
const profileOf = (rec: SourceRecord) => ({name: rec.name, mediaTypes: rec.mediaTypes, forms: rec.forms, general: rec.general, priority: rec.priority});

export class SourceStore {
  app: AppStore; policyBook: RatingBook;
  constructor(app: AppStore, policyBook: RatingBook) {this.app = app; this.policyBook = policyBook;}
  private get db() {return this.app.db;}
  private now() {return this.app.now();}
  private today() {return new Date(this.now()).toISOString().slice(0, 10);}
  private meta<T>(name: string): T | null {const row = this.db.prepare('SELECT value FROM meta WHERE name=?').get(name) as any;return row ? JSON.parse(row.value) : null;}
  private setMeta(name: string, value: unknown) {this.db.prepare('INSERT INTO meta(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value').run(name, JSON.stringify(value));}
  private row(id: unknown): SourceRecord | null {
    if (!isValidId(id)) return null;
    const r = this.db.prepare(`SELECT ${COLUMNS} FROM sources WHERE id=?`).get(id) as any;
    return r ? parse(r) : null;
  }
  private need(id: unknown): SourceRecord {const r = this.row(id);if (!r) throw new AppError(404, 'unknown_source');return r;}
  private log(id: string, action: string, actor: string, before: unknown, after: unknown) {this.db.prepare('INSERT INTO source_audit(source_id,at,actor,action,before,after) VALUES(?,?,?,?,?,?)').run(id, this.now(), actor, action, JSON.stringify(before), JSON.stringify(after));}

  instance(): Instance | null {return this.meta<Instance>('instance');}
  recordInstance(instance: Instance) {this.setMeta('instance', instance);}
  expiresAfterDays() {return this.meta<{expiresAfterDays: number}>('source_policy')?.expiresAfterDays ?? this.policyBook.expiresAfterDays;}
  policy() {const {dimensions, neutralValue} = this.policyBook;return {dimensions, neutralValue, expiresAfterDays: this.expiresAfterDays()};}
  setExpiresAfterDays(raw: any) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).join(',') !== 'expiresAfterDays') throw new AppError(400, 'invalid_source');
    if (!Number.isInteger(raw.expiresAfterDays) || raw.expiresAfterDays < 7 || raw.expiresAfterDays > 365) throw new AppError(400, 'invalid_source');
    this.setMeta('source_policy', {expiresAfterDays: raw.expiresAfterDays});
  }
  // Deployment-wide CF relay mode: 'per-source' honors each binding's proxy flag (default), 'all'
  // relays every xpath recipe, 'off' relays none even if bound. Builtin engines fetch inside
  // SearXNG, so the relay can only rewrite xpath search_url templates.
  proxyMode(): 'off' | 'per-source' | 'all' {const m = this.meta<{mode: string}>('source_proxy_policy')?.mode;return m === 'off' || m === 'all' ? m : 'per-source';}
  setProxyMode(raw: any) {
    if (!raw || typeof raw !== 'object' || !['off', 'per-source', 'all'].includes(raw.mode)) throw new AppError(400, 'invalid_source');
    this.setMeta('source_proxy_policy', {mode: raw.mode});
    return {mode: this.proxyMode(), sourcesVersion: this.sourcesVersion()};
  }

  // Worker relay endpoint (rsa-edge), configured in the admin Sources page instead of deployment env.
  // Empty host clears the config. The key must equal the worker's PROXY_KEY secret.
  proxyConfig(): {host: string; key: string} | null {
    const c = this.meta<{host: string; key: string}>('source_proxy_config');
    return c && typeof c.host === 'string' && typeof c.key === 'string' && c.host ? {host: c.host, key: c.key} : null;
  }
  proxyView(): {host: string; keySet: boolean} {const c = this.proxyConfig();return {host: c?.host ?? '', keySet: Boolean(c?.key)};}
  setProxyConfig(raw: any) {
    if (!raw || typeof raw !== 'object') throw new AppError(400, 'invalid_source');
    const host = typeof raw.host === 'string' ? raw.host.trim().replace(/^https?:\/\//, '') : '', key = typeof raw.key === 'string' ? raw.key.trim() : '';
    if (host && !/^[a-z0-9.-]+$/.test(host)) throw new AppError(400, 'invalid_source');
    if (host && (!key || key.length < 16 || key.length > 128)) throw new AppError(400, 'invalid_source');
    this.setMeta('source_proxy_config', {host, key});
    return {...this.proxyView(), sourcesVersion: this.sourcesVersion()};
  }

  // Version of the whole recipe set; the manifest is checked against it, exactly like the old bundle version.
  sourcesVersion(): string {
    const rows = this.recipeRecords(), cfg = this.proxyConfig();
    // Proxy belongs in the version: mode, endpoint and key all rewrite the deployed search_url, so any
    // change must flag the manifest/settings.yml stale.
    return digest({recipes: rows.filter(r => r.recipe).map(r => [r.engine, r.recipe!.engineName, recipeVersionOf(r.recipe!), r.proxy ?? null]).sort(), proxyMode: this.proxyMode(), proxy: cfg ? [cfg.host, digest(cfg.key, 16)] : null}, 16);
  }
  recipeRecords(): RecipeRecord[] {
    const mode = this.proxyMode();
    return (this.db.prepare(`SELECT id,engine,allowed_hosts,recipe,proxy FROM sources ORDER BY id`).all() as any[]).map(r => {
      const recipe = r.recipe ? JSON.parse(r.recipe) : null;
      const proxy = mode === 'off' ? null : mode === 'all' && (recipe?.kind === 'xpath' || (recipe?.kind === 'builtin' && recipe.engineName in BUILTIN_RELAY)) ? 'cf' : r.proxy ?? null;
      return {id: r.id, engine: r.engine, allowedHosts: JSON.parse(r.allowed_hosts), recipe, proxy};
    });
  }
  // Admin-facing recipe list and the SearXNG derivation input. recipeRecords is exposed for the dev setup script.
  recipesView() {return this.recipeRecords().filter(r => r.recipe).map(r => ({engineName: r.recipe!.engineName, kind: r.recipe!.kind, recipeVersion: recipeVersionOf(r.recipe!), sourceHosts: [...r.allowedHosts], sourceId: r.id}));}
  managedBlock(): string {return managedBlockOf(this.recipeRecords(), this.proxyConfig(), process.env.SEARXNG_RELAY_PROXY?.trim() || undefined);}
  manifest(): Manifest {return manifestOf(this.recipeRecords(), this.sourcesVersion());}

  // First boot imports catalog sites as candidates and the registry pilot as it stands. Later boots only add new catalog
  // candidates and never touch administrator edits, switches or verification records.
  seed(catalog: any, registry: any, recipeByName: Map<string, Recipe>, seedProfiles: Record<string, RatingProfile>) {
    this.app.transaction(() => {
      const first = (this.db.prepare('SELECT count(*) AS n FROM sources').get() as any).n === 0, now = this.now();
      const insert = this.db.prepare(`INSERT OR IGNORE INTO sources(${COLUMNS}) VALUES(${PLACEHOLDERS})`);
      for (const e of catalog.entries.filter((x: any) => x.kind === 'site')) {
        if (!isValidId(e.id) || !e.name || !Array.isArray(e.hosts) || !e.hosts.length || !Array.isArray(e.urls)) throw new Error('invalid catalog site entry: ' + e.id);
        // Catalog sites carry the tags derived from their catalog hints; sites without any form hint stay general info pages.
        insert.run(e.id, e.name, JSON.stringify(e.hosts), JSON.stringify(e.urls), JSON.stringify((e.tagHints?.mediaTypes ?? []).filter((m: string) => MEDIA.includes(m))), JSON.stringify((e.tagHints?.forms ?? ['info']).filter((f: string) => FORMS.includes(f))), 1, 1000, 'searchable', null, '[]', null, null, null, null, null, null, 0, 0, 'catalog', typeof e.note === 'string' ? e.note.slice(0, 120) : '', now, now, null);
      }
      if (!first) return;
      for (const s of registry.sources) {
        if (!isValidId(s.id) || typeof s.name !== 'string' || !s.name.trim() || s.name.length > 80) throw new Error('invalid registry source: ' + JSON.stringify(s.id));
        if (!Array.isArray(s.mediaTypes) || s.mediaTypes.some((m: string) => !MEDIA.includes(m))) throw new Error('invalid registry mediaTypes: ' + s.id);
        if (typeof s.general !== 'boolean' || !Number.isInteger(s.priority) || s.priority < 0 || s.priority > 9999 || s.access !== 'searchable') throw new Error('invalid registry profile: ' + s.id);
        const recipe = recipeByName.get(s.engine);
        if (!recipe) throw new Error('pilot source has no seed recipe: ' + s.id);
        const entry = catalog.entries.find((e: any) => e.id === s.id && e.kind === 'site');
        const hosts: string[] = entry?.hosts ?? s.allowedHosts, urls: string[] = entry?.urls ?? [];
        const recipeVersion = recipeVersionOf(recipe), verifiedOn: string = s.verifiedOn;
        this.db.prepare(`INSERT OR REPLACE INTO sources(${COLUMNS}) VALUES(${PLACEHOLDERS})`).run(
          s.id, s.name, JSON.stringify(hosts), JSON.stringify(urls), JSON.stringify(s.mediaTypes), JSON.stringify(s.forms ?? ['info']), s.general ? 1 : 0,
          s.priority, s.access, s.engine, JSON.stringify(s.allowedHosts), JSON.stringify(recipe), recipeVersion, s.enabled ? recipeVersion : null, verifiedOn, 'seed', 'R2d 本地实测登记：sources/registry.json', s.enabled ? 1 : 0, 1, 'registry', typeof s.note === 'string' ? s.note.slice(0, 120) : '', now, now, null);
      }
      const put = this.db.prepare('INSERT OR IGNORE INTO source_ratings(source_id,reviewed_on,reviewer,basis,evidence,note,dimension_values,updated_at) VALUES(?,?,?,?,?,?,?,?)');
      for (const [id, p] of Object.entries(seedProfiles)) if (!unrated(p)) put.run(id, p.reviewedOn, p.reviewer, p.basis, JSON.stringify(p.evidence), p.note, JSON.stringify(p.values), now);
    });
  }

  rating(id: string): RatingProfile | null {const r = this.db.prepare('SELECT * FROM source_ratings WHERE source_id=?').get(id) as any;return r ? readProfile(r) : null;}
  ratingBook(): RatingBook {
    const profiles: Record<string, RatingProfile> = {};
    for (const r of this.db.prepare('SELECT * FROM source_ratings').all() as any[]) profiles[r.source_id] = readProfile(r);
    return {...this.policyBook, expiresAfterDays: this.expiresAfterDays(), profiles};
  }
  private coolingUntil(id: string) {
    const rows = this.db.prepare('SELECT outcome,at FROM source_health WHERE source_id=? ORDER BY id DESC LIMIT ?').all(id, COOLING_AFTER) as any[];
    const now = this.now();
    return rows.length === COOLING_AFTER && rows.every(r => !HEALTHY.includes(r.outcome)) && rows[0].at + COOLING_WINDOW > now ? rows[0].at + COOLING_MS : 0;
  }
  private assess(rec: SourceRecord, instance: Instance | null): Assessment {
    const st = (state: SourceState, detail: string | null = null): Assessment => ({state, detail, executable: false, coolingUntil: 0});
    if (!rec.engine || !rec.recipe) return st(rec.profileConfirmed ? 'recipe_pending' : 'catalog_only', 'no_binding');
    if (!instance?.registered.includes(rec.engine)) return st('engine_missing', instance ? 'not_registered' : 'not_checked');
    if (rec.verifiedRecipeVersion !== rec.recipeVersion) return st('verification_pending', 'unverified');
    const coolingUntil = this.coolingUntil(rec.id);
    if (coolingUntil > this.now()) return {...st('cooling_down', 'recent_failures'), executable: true, coolingUntil};
    return {state: rec.desiredEnabled ? 'ready' : 'disabled', detail: null, executable: true, coolingUntil: 0};
  }
  private view(rec: SourceRecord, instance: Instance | null, book: RatingBook): SourceView {
    const quality = sourceQuality(rec.id, book, this.today());
    return {...rec, assessment: this.assess(rec, instance), quality};
  }
  list(instance: Instance | null) {
    const book = this.ratingBook();
    return (this.db.prepare(`SELECT ${COLUMNS} FROM sources ORDER BY priority,id`).all() as any[]).map(r => this.view(parse(r), instance, book));
  }
  get(id: unknown, instance: Instance | null) {
    const rec = this.need(id);
    return {...this.view(rec, instance, this.ratingBook()), rating: this.rating(rec.id), audit: this.audit(rec.id), health: this.health(rec.id)};
  }
  audit(id: string, limit = 30): AuditEntry[] {return (this.db.prepare('SELECT id,source_id,at,actor,action,before,after FROM source_audit WHERE source_id=? ORDER BY id DESC LIMIT ?').all(id, limit) as any[]).map(r => ({id: r.id, sourceId: r.source_id, at: r.at, actor: r.actor, action: r.action, before: JSON.parse(r.before), after: JSON.parse(r.after)}));}
  health(id: string, limit = 10): HealthEntry[] {return (this.db.prepare('SELECT outcome,engine,recipe_version,at FROM source_health WHERE source_id=? ORDER BY id DESC LIMIT ?').all(id, limit) as any[]).map(r => ({outcome: r.outcome, engine: r.engine, recipeVersion: r.recipe_version, at: r.at}));}
  // Cross-source call log for the admin "日志" page; records only live for 24 h (see recordHealth).
  healthAll(filter: {sourceId?: string; outcome?: string; limit?: number} = {}): (HealthEntry & {sourceId: string; sourceName: string})[] {
    const limit = Math.min(Math.max(Number.isFinite(filter.limit) ? filter.limit! : 200, 1), 1000);
    const where: string[] = [], args: (string | number)[] = [];
    if (filter.sourceId) {where.push('h.source_id=?');args.push(filter.sourceId);}
    if (filter.outcome) {where.push('h.outcome=?');args.push(filter.outcome);}
    args.push(limit);
    const rows = this.db.prepare(`SELECT h.source_id,h.outcome,h.engine,h.recipe_version,h.at,s.name FROM source_health h LEFT JOIN sources s ON s.id=h.source_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY h.id DESC LIMIT ?`).all(...args) as any[];
    return rows.map(r => ({sourceId: r.source_id, sourceName: r.name ?? r.source_id, outcome: r.outcome, engine: r.engine, recipeVersion: r.recipe_version, at: r.at}));
  }
  // Runtime gate: evaluated again before every actual request so that closing a source stops new scheduling immediately.
  gate(id: string, instance: Instance | null) {
    const rec = this.row(id);
    if (!rec) return {allowed: false, reason: 'source_removed'};
    const a = this.assess(rec, instance);
    // Only the ready state schedules: cooling down, pending verification and a closed switch all deny the request.
    return a.state === 'ready' ? {allowed: true, reason: null} : {allowed: false, reason: a.state === 'disabled' ? 'source_disabled' : a.state};
  }
  private toPilot(rec: SourceRecord): PilotSource {return {id: rec.id, name: rec.name, enabled: true, mediaTypes: rec.mediaTypes, forms: rec.forms, general: rec.general, priority: rec.priority, access: rec.access, engine: rec.engine!, allowedHosts: rec.allowedHosts, note: rec.note};}
  effectiveSources(instance: Instance | null): PilotSource[] {return this.list(instance).filter(v => v.assessment.state === 'ready').map(v => this.toPilot(v));}
  noteOutcome(id: string, engine: string | null, recipeVersion: string | null, outcome: string) {
    const now = this.now();
    this.db.prepare('INSERT INTO source_health(source_id,engine,recipe_version,outcome,at) VALUES(?,?,?,?,?)').run(id, engine, recipeVersion, outcome, now);
    this.db.prepare('DELETE FROM source_health WHERE at<?').run(now - 86400000);
  }

  // User-visible hint text (e.g. "register to download for free"); deployer-maintained, plain text only.
  private noteInput(raw: any): string {
    if (typeof raw !== 'string' || raw.length > 120 || /[\x00-\x1f\x7f]/.test(raw)) throw new AppError(400, 'invalid_source');
    return raw.trim();
  }
  private writeProfile(id: string, next: ReturnType<typeof validateProfile>, note: string) {
    this.db.prepare('UPDATE sources SET name=?,media_types=?,forms=?,general=?,priority=?,note=?,profile_confirmed=1,updated_at=? WHERE id=?').run(next.name, JSON.stringify(next.mediaTypes), JSON.stringify(next.forms), next.general ? 1 : 0, next.priority, note, this.now(), id);
  }
  // Admin profile edit: priority and note only. name/mediaTypes/forms are catalog/registry seeds
  // maintained by sources/*.json; the admin UI displays them read-only (2026-12-07 batch decision).
  update(id: unknown, raw: any, actor: string) {
    const rec = this.need(id);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !['priority', 'note'].includes(k))) throw new AppError(400, 'invalid_source');
    const priority = raw.priority;
    if (!Number.isInteger(priority) || priority < 0 || priority > 9999) throw new AppError(400, 'invalid_source');
    const nextNote = raw.note !== undefined ? this.noteInput(raw.note) : rec.note;
    this.app.transaction(() => {
      this.db.prepare('UPDATE sources SET priority=?,note=?,profile_confirmed=1,updated_at=? WHERE id=?').run(priority, nextNote, this.now(), rec.id);
      this.log(rec.id, 'profile', actor, profileOf(rec), {name: rec.name, mediaTypes: rec.mediaTypes, forms: rec.forms, general: rec.general, priority, note: nextNote});
    });
    return this.get(rec.id, this.instance());
  }
  // Create a draft from the admin UI: catalog candidates already exist as rows; this is for genuinely new sites.
  create(raw: any, actor: string) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !['id', 'name', 'hosts', 'urls', 'note'].includes(k))) throw new AppError(400, 'invalid_source');
    if (!isValidId(raw.id)) throw new AppError(400, 'invalid_source');
    const name = text(raw.name, 80);
    if (!Array.isArray(raw.hosts) || !raw.hosts.length || raw.hosts.some((h: unknown) => typeof h !== 'string' || !HOST.test(h))) throw new AppError(400, 'invalid_source');
    const hosts = (raw.hosts as string[]).map(h => h.toLowerCase());
    const urls = Array.isArray(raw.urls) ? raw.urls.filter((u: unknown) => typeof u === 'string' && /^https:\/\//.test(u)).slice(0, 12) : [];
    const note = raw.note !== undefined ? this.noteInput(raw.note) : '';
    const now = this.now();
    this.app.transaction(() => {
      this.db.prepare(`INSERT INTO sources(${COLUMNS}) VALUES(${PLACEHOLDERS})`).run(raw.id, name, JSON.stringify(hosts), JSON.stringify(urls), '[]', '["info"]', 0, 1000, 'searchable', null, '[]', null, null, null, null, null, null, 0, 0, 'admin', note, now, now, null);
      this.log(raw.id, 'create', actor, null, {name, hosts});
    });
    return this.get(raw.id, this.instance());
  }
  setEnabled(id: unknown, raw: any, actor: string) {
    const rec = this.need(id);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).join(',') !== 'enabled' || typeof raw.enabled !== 'boolean') throw new AppError(400, 'invalid_source');
    // Unconnected catalog sites can never be switched on; the blocking state is reported instead of silently accepting the switch.
    if (raw.enabled && !this.assess(rec, this.instance()).executable) throw new AppError(409, 'source_not_ready');
    this.app.transaction(() => {
      this.db.prepare('UPDATE sources SET desired_enabled=?,updated_at=? WHERE id=?').run(raw.enabled ? 1 : 0, this.now(), rec.id);
      this.log(rec.id, raw.enabled ? 'enable' : 'disable', actor, rec.desiredEnabled, raw.enabled);
    });
    return this.get(rec.id, this.instance());
  }
  // Engine name and shortcut uniqueness across the whole table; an engine the instance never registered
  // stays engine_missing, so a binding write never needs to reach SearXNG.
  private assertUnique(recipe: Recipe, selfId: string) {
    const rows = this.recipeRecords();
    if (rows.some(r => r.id !== selfId && r.recipe?.engineName === recipe.engineName)) throw new AppError(400, 'engine_name_conflict');
    const shortcuts = rows.filter(r => r.id !== selfId && r.recipe?.kind === 'xpath').map(r => r.recipe!.definition!.shortcut);
    if (recipe.kind === 'xpath' && shortcuts.includes(recipe.definition!.shortcut)) throw new AppError(400, 'shortcut_conflict');
  }
  // Any binding or recipe change voids the previous verification; the source must be probed again before visitors use it.
  bind(id: unknown, raw: any, actor: string) {
    const rec = this.need(id);
    const next = validateBinding(raw);
    if (next.recipe) this.assertUnique(next.recipe, rec.id);
    const before = {engine: rec.engine, allowedHosts: rec.allowedHosts, recipe: rec.recipe, proxy: rec.proxy};
    const after = {engine: next.engine, allowedHosts: next.allowedHosts, recipe: next.recipe, proxy: next.proxy};
    const changed = JSON.stringify(canonical(before)) !== JSON.stringify(canonical(after));
    const recipeVersion = next.recipe ? recipeVersionOf(next.recipe) : null;
    this.app.transaction(() => {
      this.db.prepare('UPDATE sources SET engine=?,allowed_hosts=?,recipe=?,recipe_version=?,verified_recipe_version=?,verified_on=?,verified_by=?,verified_evidence=?,profile_confirmed=1,proxy=?,updated_at=? WHERE id=?')
        .run(next.engine, JSON.stringify(next.allowedHosts), next.recipe ? JSON.stringify(next.recipe) : null, recipeVersion, changed ? null : rec.verifiedRecipeVersion, changed ? null : rec.verifiedOn, changed ? null : rec.verifiedBy, changed ? null : rec.verifiedEvidence, next.proxy, this.now(), rec.id);
      if (changed) this.log(rec.id, 'binding', actor, before, after);
    });
    return {record: this.get(rec.id, this.instance()), changed};
  }
  private writeRating(rec: SourceRecord, next: RatingProfile, actor: string) {
    const before = this.rating(rec.id);
    if (unrated(next)) this.db.prepare('DELETE FROM source_ratings WHERE source_id=?').run(rec.id);
    else this.db.prepare('INSERT INTO source_ratings(source_id,reviewed_on,reviewer,basis,evidence,note,dimension_values,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET reviewed_on=excluded.reviewed_on,reviewer=excluded.reviewer,basis=excluded.basis,evidence=excluded.evidence,note=excluded.note,dimension_values=excluded.dimension_values,updated_at=excluded.updated_at').run(rec.id, next.reviewedOn, next.reviewer, next.basis, JSON.stringify(next.evidence), next.note, JSON.stringify(next.values), this.now());
    this.log(rec.id, unrated(next) ? 'rating_clear' : 'rating', actor, before, next);
  }
  rate(id: unknown, raw: any, actor: string) {
    const rec = this.need(id);
    // The page submits values only; reviewer and date come from the session and the server clock, never from the browser.
    const unratedNow = DIMENSIONS.every(d => raw?.values?.[d] === null);
    const candidate = {...raw, reviewer: actor, basis: unratedNow ? 'unrated' : 'manual', reviewedOn: raw?.reviewedOn ?? this.today()};
    const next = profile(candidate, this.ratingBook(), rec.id);
    if (unrated(next) && unrated(this.rating(rec.id))) return next;
    this.app.transaction(() => this.writeRating(rec, next, actor));
    return next;
  }
  recordVerification(id: string, evidence: string, actor: string) {
    const rec = this.need(id);
    if (!rec.engine || !rec.recipe) throw new AppError(400, 'recipe_not_in_pack');
    const before = {recipeVersion: rec.verifiedRecipeVersion, on: rec.verifiedOn, by: rec.verifiedBy};
    this.app.transaction(() => {
      this.db.prepare('UPDATE sources SET verified_recipe_version=?,verified_on=?,verified_by=?,verified_evidence=?,updated_at=? WHERE id=?').run(rec.recipeVersion, this.today(), actor, text(evidence, 1000), this.now(), id);
      this.log(id, 'verify', actor, before, {recipeVersion: rec.recipeVersion, on: this.today(), by: actor, evidence});
    });
  }

  exportFile(): ExportFile {
    return {format: 'resource-search-agent-sources', version: 1, exportedAt: new Date(this.now()).toISOString(), sourcesVersion: this.sourcesVersion(),
      sources: (this.db.prepare(`SELECT ${COLUMNS} FROM sources ORDER BY id`).all() as any[]).map(r => {const rec = parse(r);return {id: rec.id, ...profileOf(rec), engine: rec.engine, allowedHosts: rec.allowedHosts, recipe: rec.recipe, proxy: rec.proxy, desiredEnabled: rec.desiredEnabled, note: rec.note, verification: rec.verifiedRecipeVersion && rec.engine ? {engine: rec.engine, recipeVersion: rec.verifiedRecipeVersion, on: rec.verifiedOn!, by: rec.verifiedBy!, evidence: rec.verifiedEvidence!} : null, rating: this.rating(rec.id), updatedAt: rec.updatedAt};})};
  }
  // Restore from an export: the file wins for labels, bindings and ratings; verification is restored only when it matches
  // the restored recipe exactly; a source the file shows as enabled stays off unless it is executable right now.
  importFile(raw: any, actor: string, dryRun = false): ImportReport {
    if (!raw || raw.format !== 'resource-search-agent-sources' || raw.version !== 1 || !Array.isArray(raw.sources) || raw.sources.length > 500) throw new AppError(400, 'invalid_import');
    const report: ImportReport = {updated: [], skipped: [], keptDisabled: [], verificationReset: []};
    const instance = this.instance();
    const apply = () => {
      for (const s of raw.sources) {
        if (!s || typeof s !== 'object' || Object.keys(s).some(k => !['id', 'name', 'mediaTypes', 'forms', 'general', 'priority', 'engine', 'allowedHosts', 'recipe', 'proxy', 'desiredEnabled', 'verification', 'rating', 'updatedAt', 'note'].includes(k))) throw new AppError(400, 'invalid_import');
        const rec = this.row(s.id);
        if (!rec) {report.skipped.push({id: String(s.id), reason: 'unknown_source'}); continue;}
        if (typeof s.desiredEnabled !== 'boolean') throw new AppError(400, 'invalid_import');
        const profileNext = validateProfile(s, Boolean(s.engine)), binding = validateBinding({engine: s.engine, allowedHosts: s.allowedHosts, definition: s.recipe?.definition, proxy: s.proxy});
        if (binding.recipe) this.assertUnique(binding.recipe, rec.id);
        const recipeVersion = binding.recipe ? recipeVersionOf(binding.recipe) : null;
        this.writeProfile(rec.id, profileNext, s.note !== undefined ? this.noteInput(s.note) : rec.note);
        this.log(rec.id, 'import_profile', actor, profileOf(rec), profileNext);
        const before = {engine: rec.engine, allowedHosts: rec.allowedHosts, recipe: rec.recipe, proxy: rec.proxy};
        const after = {engine: binding.engine, allowedHosts: binding.allowedHosts, recipe: binding.recipe, proxy: binding.proxy};
        const changed = JSON.stringify(canonical(before)) !== JSON.stringify(canonical(after));
        this.db.prepare('UPDATE sources SET engine=?,allowed_hosts=?,recipe=?,recipe_version=?,verified_recipe_version=?,verified_on=?,verified_by=?,verified_evidence=?,proxy=? WHERE id=?')
          .run(binding.engine, JSON.stringify(binding.allowedHosts), binding.recipe ? JSON.stringify(binding.recipe) : null, recipeVersion, changed ? null : rec.verifiedRecipeVersion, changed ? null : rec.verifiedOn, changed ? null : rec.verifiedBy, changed ? null : rec.verifiedEvidence, binding.proxy, rec.id);
        if (changed) {this.log(rec.id, 'import_binding', actor, before, after);report.verificationReset.push(rec.id);}
        const v = s.verification;
        if (v !== null) {
          if (!v || typeof v !== 'object' || Object.keys(v).sort().join(',') !== 'by,engine,evidence,on,recipeVersion') throw new AppError(400, 'invalid_import');
          if (v.recipeVersion === recipeVersion && v.engine === binding.engine) this.db.prepare('UPDATE sources SET verified_recipe_version=?,verified_on=?,verified_by=?,verified_evidence=? WHERE id=?').run(v.recipeVersion, text(v.on, 10), text(v.by, 40), text(v.evidence, 1000), rec.id);
        }
        if (s.rating !== null) {
          if (!unrated(profile(s.rating, this.ratingBook(), rec.id))) {const local = this.rating(rec.id);if (!local || String(s.rating.reviewedOn) > String(local.reviewedOn)) this.writeRating(rec, {...s.rating, reviewer: s.rating.reviewer ?? 'import'}, actor);}
        }
        if (s.desiredEnabled && this.assess(this.row(rec.id)!, instance).executable) this.db.prepare('UPDATE sources SET desired_enabled=1 WHERE id=?').run(rec.id);
        else {if (s.desiredEnabled) report.keptDisabled.push(rec.id);this.db.prepare('UPDATE sources SET desired_enabled=0 WHERE id=?').run(rec.id);}
        report.updated.push(rec.id);
      }
      return report;
    };
    return dryRun ? this.app.preview(apply) : this.app.transaction(apply);
  }
  // Read-only drift report: DB recipe content against stored versions, the generated manifest and the instance registry.
  check(manifest: Pick<Manifest, 'sourceBundleVersion'> | null, instance: Instance | null): CheckReport {
    const issues: Issue[] = [], version = this.sourcesVersion();
    for (const rec of (this.db.prepare(`SELECT ${COLUMNS} FROM sources`).all() as any[]).map(r => parse(r))) {
      if (!rec.engine || !rec.recipe) continue;
      if (rec.recipeVersion !== recipeVersionOf(rec.recipe)) issues.push({code: 'recipe_corrupt', sourceId: rec.id, detail: rec.recipeVersion ?? 'none'});
      if (instance && !instance.registered.includes(rec.engine)) issues.push({code: 'engine_missing', sourceId: rec.id, detail: rec.engine});
      if (rec.verifiedRecipeVersion !== rec.recipeVersion) issues.push({code: 'verification_pending', sourceId: rec.id, detail: rec.verifiedRecipeVersion ?? 'none'});
    }
    if (!manifest) issues.push({code: 'manifest_missing', detail: 'run npm run sources:build'});
    else if (manifest.sourceBundleVersion !== version) issues.push({code: 'manifest_outdated', detail: `${manifest.sourceBundleVersion} -> ${version}`});
    if (!instance) issues.push({code: 'instance_unchecked', detail: 'SearXNG /config has not been read yet'});
    const fatal = issues.filter(i => i.code !== 'verification_pending').length;
    return {ok: fatal === 0, fatal, sourcesVersion: version, manifestVersion: manifest?.sourceBundleVersion ?? null, instance, issues};
  }
}
