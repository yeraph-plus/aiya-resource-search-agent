// R3-B: the running source table. Business truth lives here; catalog.json, registry.json and ratings.json are first-boot seeds.
import { AppError } from './settings.ts';
import { FORMS, MEDIA } from './contracts.ts';
import { DIMENSIONS, sourceQuality, validateRatings } from './ranking.ts';
import type { RatingBook, RatingProfile } from './ranking.ts';
import type { PilotSource } from './agent.ts';
import type { Bundle, Manifest } from './recipes.ts';
import type { AppStore } from './storage.ts';

export type SourceState = 'catalog_only' | 'recipe_pending' | 'engine_missing' | 'verification_pending' | 'ready' | 'cooling_down' | 'disabled';
export type Instance = {registered: string[]; version: string | null; checkedAt: number; url: string};
export type SourceRecord = {
  id: string; name: string; hosts: string[]; urls: string[];
  mediaTypes: string[]; forms: string[]; general: boolean;
  priority: number; access: string;
  engine: string | null; allowedHosts: string[]; recipeVersion: string | null;
  verifiedRecipeVersion: string | null; verifiedOn: string | null; verifiedBy: string | null; verifiedEvidence: string | null;
  desiredEnabled: boolean; profileConfirmed: boolean; origin: string; note: string; createdAt: number; updatedAt: number;
};
type Dimension = typeof DIMENSIONS[number];
export type RatingInput = {values: Record<Dimension, number | null>; evidence: string[]; note: string; reviewedOn?: string};
export type Assessment = {state: SourceState; detail: string | null; executable: boolean; coolingUntil: number};
export type SourceView = SourceRecord & {assessment: Assessment; recipeInPack: boolean; quality: ReturnType<typeof sourceQuality>};
export type AuditEntry = {id: number; sourceId: string; at: number; actor: string; action: string; before: unknown; after: unknown};
export type HealthEntry = {outcome: string; engine: string | null; recipeVersion: string | null; at: number};
export type Issue = {code: string; sourceId?: string; detail: string};
export type CheckReport = {ok: boolean; fatal: number; bundleVersion: string; manifestVersion: string | null; instance: Instance | null; issues: Issue[]};
export type ExportedSource = {id: string; name: string; mediaTypes: string[]; forms: string[]; general: boolean; priority: number; engine: string | null; allowedHosts: string[]; desiredEnabled: boolean; note?: string; verification: {engine: string; recipeVersion: string; on: string; by: string; evidence: string} | null; rating: RatingProfile | null; updatedAt: number};
export type ExportFile = {format: 'resource-search-agent-sources'; version: 1; exportedAt: string; bundleVersion: string; sources: ExportedSource[]};
export type ImportReport = {updated: string[]; skipped: {id: string; reason: string}[]; keptDisabled: string[]; verificationReset: string[]};

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const HEALTHY = ['observed', 'empty'];
const COOLING_AFTER = 3, COOLING_MS = 10 * 60 * 1000, COOLING_WINDOW = 15 * 60 * 1000;
const COLUMNS = 'id,name,hosts,urls,media_types,forms,general,priority,access,engine,allowed_hosts,recipe_version,verified_recipe_version,verified_on,verified_by,verified_evidence,desired_enabled,profile_confirmed,origin,note,created_at,updated_at';
const PLACEHOLDERS = COLUMNS.split(',').map(() => '?').join(',');

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value) || !value.trim()) throw new AppError(400, 'invalid_source');
  return value.trim();
}
function list(value: unknown, allowed: string[], min: number, max = 10): string[] {
  if (!Array.isArray(value) || value.length < min || value.length > max || new Set(value).size !== value.length || value.some(v => typeof v !== 'string' || !allowed.includes(v))) throw new AppError(400, 'invalid_source');
  return value as string[];
}
function hosts(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 12 || new Set(value).size !== value.length || value.some(h => typeof h !== 'string' || !HOST.test(h))) throw new AppError(400, 'invalid_source');
  return (value as string[]).map(h => h.toLowerCase());
}
function keys(value: any, required: string[], optional: string[] = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !required.includes(k) && !optional.includes(k)) || required.some(k => !Object.hasOwn(value, k))) throw new AppError(400, 'invalid_source');
}
function profile(raw: any, policy: RatingBook, id: string): RatingProfile {
  keys(raw, ['values', 'evidence', 'note'], ['reviewedOn', 'reviewer', 'basis']);
  const candidate: RatingProfile = {reviewedOn: raw.reviewedOn ?? null, reviewer: raw.reviewer ?? null, basis: raw.basis ?? 'unrated', evidence: raw.evidence, note: raw.note, values: raw.values};
  if (candidate.basis === 'unrated') {candidate.reviewedOn = null; candidate.reviewer = null;}
  try {return validateRatings({...policy, profiles: {[id]: candidate}}, new Set([id])).profiles[id];}
  catch {throw new AppError(400, 'invalid_rating');}
}
const unrated = (p: RatingProfile | null) => !p || DIMENSIONS.every(d => p.values[d] === null);
const readProfile = (r: any): RatingProfile => ({reviewedOn: r.reviewed_on, reviewer: r.reviewer, basis: r.basis, evidence: JSON.parse(r.evidence), note: r.note, values: JSON.parse(r.dimension_values)});
const parse = (r: any): SourceRecord => ({
  id: r.id, name: r.name, hosts: JSON.parse(r.hosts), urls: JSON.parse(r.urls), mediaTypes: JSON.parse(r.media_types), forms: JSON.parse(r.forms), general: r.general === 1,
  priority: r.priority, access: r.access, engine: r.engine, allowedHosts: JSON.parse(r.allowed_hosts), recipeVersion: r.recipe_version,
  verifiedRecipeVersion: r.verified_recipe_version, verifiedOn: r.verified_on, verifiedBy: r.verified_by, verifiedEvidence: r.verified_evidence,
  desiredEnabled: r.desired_enabled === 1, profileConfirmed: r.profile_confirmed === 1, origin: r.origin, note: r.note ?? '', createdAt: r.created_at, updatedAt: r.updated_at,
});
const profileOf = (rec: SourceRecord) => ({name: rec.name, mediaTypes: rec.mediaTypes, forms: rec.forms, general: rec.general, priority: rec.priority});

export class SourceStore {
  app: AppStore; bundle: Bundle;
  constructor(app: AppStore, bundle: Bundle) {this.app = app; this.bundle = bundle;}
  private get db() {return this.app.db;}
  private now() {return this.app.now();}
  private today() {return new Date(this.now()).toISOString().slice(0, 10);}
  private meta<T>(name: string): T | null {const row = this.db.prepare('SELECT value FROM meta WHERE name=?').get(name) as any;return row ? JSON.parse(row.value) : null;}
  private setMeta(name: string, value: unknown) {this.db.prepare('INSERT INTO meta(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value').run(name, JSON.stringify(value));}
  private row(id: unknown): SourceRecord | null {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    const r = this.db.prepare(`SELECT ${COLUMNS} FROM sources WHERE id=?`).get(id) as any;
    return r ? parse(r) : null;
  }
  private need(id: unknown): SourceRecord {const r = this.row(id);if (!r) throw new AppError(404, 'unknown_source');return r;}
  private log(id: string, action: string, actor: string, before: unknown, after: unknown) {this.db.prepare('INSERT INTO source_audit(source_id,at,actor,action,before,after) VALUES(?,?,?,?,?,?)').run(id, this.now(), actor, action, JSON.stringify(before), JSON.stringify(after));}

  instance(): Instance | null {return this.meta<Instance>('instance');}
  recordInstance(instance: Instance) {this.setMeta('instance', instance);}
  expiresAfterDays() {return this.meta<{expiresAfterDays: number}>('source_policy')?.expiresAfterDays ?? this.bundle.policy.expiresAfterDays;}
  policy() {const {dimensions, neutralValue} = this.bundle.policy;return {dimensions, neutralValue, expiresAfterDays: this.expiresAfterDays()};}
  setExpiresAfterDays(raw: any) {
    keys(raw, ['expiresAfterDays']);
    if (!Number.isInteger(raw.expiresAfterDays) || raw.expiresAfterDays < 7 || raw.expiresAfterDays > 365) throw new AppError(400, 'invalid_source');
    this.setMeta('source_policy', {expiresAfterDays: raw.expiresAfterDays});
  }

  // First boot imports catalog sites as candidates and the registry pilot as it stands. Later boots only add new catalog candidates
  // and never touch administrator edits, switches or verification records.
  seed(catalog: any, registry: any) {
    this.app.transaction(() => {
      const first = (this.db.prepare('SELECT count(*) AS n FROM sources').get() as any).n === 0, now = this.now();
      const insert = this.db.prepare(`INSERT OR IGNORE INTO sources(${COLUMNS}) VALUES(${PLACEHOLDERS})`);
      for (const e of catalog.entries.filter((x: any) => x.kind === 'site')) {
        if (!ID.test(e.id) || !e.name || !Array.isArray(e.hosts) || !e.hosts.length || !Array.isArray(e.urls)) throw new Error('invalid catalog site entry: ' + e.id);
        // Catalog sites are general web leads of unknown form: discoverable without a media type, tagged info until confirmed.
        insert.run(e.id, e.name, JSON.stringify(e.hosts), JSON.stringify(e.urls), JSON.stringify((e.tagHints?.mediaTypes ?? []).filter((m: string) => MEDIA.includes(m))), '["info"]', 1, 1000, 'searchable', null, '[]', null, null, null, null, null, 0, 0, 'catalog', typeof e.note === 'string' ? e.note.slice(0, 120) : '', now, now);
      }
      if (!first) return;
      if (registry.version !== 3) throw new Error('registry.json must be version 3 (forms tag layer)');
      for (const s of registry.sources) {
        if (!ID.test(s.id) || typeof s.name !== 'string' || !s.name.trim() || s.name.length > 80) throw new Error('invalid registry source: ' + JSON.stringify(s.id));
        if (!Array.isArray(s.mediaTypes) || s.mediaTypes.some((m: string) => !MEDIA.includes(m))) throw new Error('invalid registry mediaTypes: ' + s.id);
        if (!Array.isArray(s.forms) || s.forms.some((f: string) => !FORMS.includes(f))) throw new Error('invalid registry forms: ' + s.id);
        if (typeof s.general !== 'boolean' || !Number.isInteger(s.priority) || s.priority < 0 || s.priority > 9999 || s.access !== 'searchable') throw new Error('invalid registry profile: ' + s.id);
        const recipe = this.bundle.byName.get(s.engine), entry = catalog.entries.find((e: any) => e.id === s.id && e.kind === 'site');
        if (!recipe || !recipe.sourceHosts.every((h: string) => s.allowedHosts.includes(h))) throw new Error('pilot source is not backed by the recipe pack: ' + s.id);
        const hosts: string[] = s.allowedHosts, verifiedOn: string = s.verifiedOn;
        this.db.prepare(`INSERT OR REPLACE INTO sources(${COLUMNS}) VALUES(${PLACEHOLDERS})`).run(
          s.id, s.name, JSON.stringify(entry?.hosts ?? hosts), JSON.stringify(entry?.urls ?? []), JSON.stringify(s.mediaTypes), JSON.stringify(s.forms), s.general ? 1 : 0,
          s.priority, s.access, s.engine, JSON.stringify(hosts), recipe.recipeVersion, recipe.recipeVersion, verifiedOn, 'seed', 'R2d 本地实测登记：sources/registry.json', s.enabled ? 1 : 0, 1, 'registry', typeof s.note === 'string' ? s.note.slice(0, 120) : '', now, now);
      }
      const put = this.db.prepare('INSERT OR IGNORE INTO source_ratings(source_id,reviewed_on,reviewer,basis,evidence,note,dimension_values,updated_at) VALUES(?,?,?,?,?,?,?,?)');
      for (const [id, p] of Object.entries(this.bundle.seedProfiles)) if (!unrated(p)) put.run(id, p.reviewedOn, p.reviewer, p.basis, JSON.stringify(p.evidence), p.note, JSON.stringify(p.values), now);
    });
  }

  rating(id: string): RatingProfile | null {const r = this.db.prepare('SELECT * FROM source_ratings WHERE source_id=?').get(id) as any;return r ? readProfile(r) : null;}
  ratingBook(): RatingBook {
    const profiles: Record<string, RatingProfile> = {};
    for (const r of this.db.prepare('SELECT * FROM source_ratings').all() as any[]) profiles[r.source_id] = readProfile(r);
    return {...this.bundle.policy, expiresAfterDays: this.expiresAfterDays(), profiles};
  }
  private coolingUntil(id: string) {
    const rows = this.db.prepare('SELECT outcome,at FROM source_health WHERE source_id=? ORDER BY id DESC LIMIT ?').all(id, COOLING_AFTER) as any[];
    const now = this.now();
    return rows.length === COOLING_AFTER && rows.every(r => !HEALTHY.includes(r.outcome)) && rows[0].at + COOLING_WINDOW > now ? rows[0].at + COOLING_MS : 0;
  }
  private assess(rec: SourceRecord, instance: Instance | null): Assessment {
    const st = (state: SourceState, detail: string | null = null): Assessment => ({state, detail, executable: false, coolingUntil: 0});
    if (!rec.engine) return st(rec.profileConfirmed ? 'recipe_pending' : 'catalog_only', 'no_binding');
    const recipe = this.bundle.byName.get(rec.engine);
    if (!recipe) return st('recipe_pending', 'not_in_pack');
    if (rec.recipeVersion !== recipe.recipeVersion) return st('verification_pending', 'recipe_changed');
    if (!instance?.registered.includes(rec.engine)) return st('engine_missing', instance ? 'not_registered' : 'not_checked');
    if (rec.verifiedRecipeVersion !== recipe.recipeVersion) return st('verification_pending', 'unverified');
    const coolingUntil = this.coolingUntil(rec.id);
    if (coolingUntil > this.now()) return {...st('cooling_down', 'recent_failures'), executable: true, coolingUntil};
    return {state: rec.desiredEnabled ? 'ready' : 'disabled', detail: null, executable: true, coolingUntil: 0};
  }
  private view(rec: SourceRecord, instance: Instance | null, book: RatingBook): SourceView {
    const quality = sourceQuality(rec.id, book, this.today());
    return {...rec, assessment: this.assess(rec, instance), recipeInPack: Boolean(rec.engine && this.bundle.byName.get(rec.engine)), quality};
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

  private profileInput(raw: any, bound = true) {
    // Catalog candidates may carry no capability yet; a bound source must declare at least one media type and one form.
    const min = bound ? 1 : 0;
    const next = {name: text(raw.name, 80), mediaTypes: list(raw.mediaTypes, MEDIA, min), forms: list(raw.forms, FORMS, min), general: raw.general === true, priority: raw.priority};
    if (!Number.isInteger(next.priority) || next.priority < 0 || next.priority > 9999) throw new AppError(400, 'invalid_source');
    return next;
  }
  // User-visible hint text (e.g. "register to download for free"); deployer-maintained, plain text only.
  private noteInput(raw: any): string {
    if (typeof raw !== 'string' || raw.length > 120 || /[\x00-\x1f\x7f]/.test(raw)) throw new AppError(400, 'invalid_source');
    return raw.trim();
  }
  private writeProfile(id: string, next: ReturnType<SourceStore['profileInput']>, note: string) {
    this.db.prepare('UPDATE sources SET name=?,media_types=?,forms=?,general=?,priority=?,note=?,profile_confirmed=1,updated_at=? WHERE id=?').run(next.name, JSON.stringify(next.mediaTypes), JSON.stringify(next.forms), next.general ? 1 : 0, next.priority, note, this.now(), id);
  }
  update(id: unknown, raw: any, actor: string) {
    const rec = this.need(id);
    keys(raw, ['name', 'mediaTypes', 'forms', 'general', 'priority'], ['note']);
    const next = this.profileInput(raw);
    const nextNote = raw.note !== undefined ? this.noteInput(raw.note) : rec.note;
    this.app.transaction(() => {this.writeProfile(rec.id, next, nextNote); this.log(rec.id, 'profile', actor, profileOf(rec), {...next, note: nextNote});});
    return this.get(rec.id, this.instance());
  }
  setEnabled(id: unknown, raw: any, actor: string) {
    const rec = this.need(id);
    keys(raw, ['enabled']);
    if (typeof raw.enabled !== 'boolean') throw new AppError(400, 'invalid_source');
    // Unconnected catalog sites can never be switched on; the blocking state is reported instead of silently accepting the switch.
    if (raw.enabled && !this.assess(rec, this.instance()).executable) throw new AppError(409, 'source_not_ready');
    this.app.transaction(() => {
      this.db.prepare('UPDATE sources SET desired_enabled=?,updated_at=? WHERE id=?').run(raw.enabled ? 1 : 0, this.now(), rec.id);
      this.log(rec.id, raw.enabled ? 'enable' : 'disable', actor, rec.desiredEnabled, raw.enabled);
    });
    return this.get(rec.id, this.instance());
  }
  private bindingInput(raw: any) {
    keys(raw, ['engine', 'allowedHosts']);
    const engine = raw.engine === null || raw.engine === '' ? null : text(raw.engine, 40), allowedHosts = hosts(raw.allowedHosts);
    const recipe = engine ? this.bundle.byName.get(engine) : null;
    // Binding a site to an engine without a packaged recipe would amount to enabling a non-existent adapter.
    if (engine && !recipe) throw new AppError(400, 'recipe_not_in_pack');
    if (recipe && recipe.sourceHosts.some(h => !allowedHosts.includes(h))) throw new AppError(400, 'hosts_outside_recipe');
    return {engine, allowedHosts, recipe};
  }
  // Any binding change voids the previous verification; the source must be probed again before visitors use it.
  private writeBinding(rec: SourceRecord, next: ReturnType<SourceStore['bindingInput']>, actor: string, action: string) {
    const before = {engine: rec.engine, allowedHosts: rec.allowedHosts};
    const changed = before.engine !== next.engine || JSON.stringify([...rec.allowedHosts].sort()) !== JSON.stringify([...next.allowedHosts].sort());
    this.db.prepare('UPDATE sources SET engine=?,allowed_hosts=?,recipe_version=?,verified_recipe_version=?,verified_on=?,verified_by=?,verified_evidence=?,profile_confirmed=1,updated_at=? WHERE id=?')
      .run(next.engine, JSON.stringify(next.allowedHosts), next.recipe?.recipeVersion ?? null, changed ? null : rec.verifiedRecipeVersion, changed ? null : rec.verifiedOn, changed ? null : rec.verifiedBy, changed ? null : rec.verifiedEvidence, this.now(), rec.id);
    if (changed) this.log(rec.id, action, actor, before, {engine: next.engine, allowedHosts: next.allowedHosts});
    return changed;
  }
  bind(id: unknown, raw: any, actor: string) {
    const rec = this.need(id), next = this.bindingInput(raw);
    let changed = false;
    this.app.transaction(() => {changed = this.writeBinding(rec, next, actor, 'binding');});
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
    const rec = this.need(id), recipe = rec.engine ? this.bundle.byName.get(rec.engine) : null;
    if (!recipe) throw new AppError(400, 'recipe_not_in_pack');
    const before = {recipeVersion: rec.verifiedRecipeVersion, on: rec.verifiedOn, by: rec.verifiedBy};
    this.app.transaction(() => {
      this.db.prepare('UPDATE sources SET verified_recipe_version=?,verified_on=?,verified_by=?,verified_evidence=?,updated_at=? WHERE id=?').run(recipe.recipeVersion, this.today(), actor, text(evidence, 1000), this.now(), id);
      this.log(id, 'verify', actor, before, {recipeVersion: recipe.recipeVersion, on: this.today(), by: actor, evidence});
    });
  }

  exportFile(): ExportFile {
    return {format: 'resource-search-agent-sources', version: 1, exportedAt: new Date(this.now()).toISOString(), bundleVersion: this.bundle.version,
      sources: (this.db.prepare(`SELECT ${COLUMNS} FROM sources ORDER BY id`).all() as any[]).map(r => {const rec = parse(r);return {id: rec.id, ...profileOf(rec), engine: rec.engine, allowedHosts: rec.allowedHosts, desiredEnabled: rec.desiredEnabled, note: rec.note, verification: rec.verifiedRecipeVersion && rec.engine ? {engine: rec.engine, recipeVersion: rec.verifiedRecipeVersion, on: rec.verifiedOn!, by: rec.verifiedBy!, evidence: rec.verifiedEvidence!} : null, rating: this.rating(rec.id), updatedAt: rec.updatedAt};})};
  }
  // Restore from an export: the file wins for labels, bindings and ratings; verification is restored only when it matches the
  // packaged recipe exactly; a source the file shows as enabled stays off unless it is executable right now.
  importFile(raw: any, actor: string, dryRun = false): ImportReport {
    if (!raw || raw.format !== 'resource-search-agent-sources' || raw.version !== 1 || !Array.isArray(raw.sources) || raw.sources.length > 500) throw new AppError(400, 'invalid_import');
    const report: ImportReport = {updated: [], skipped: [], keptDisabled: [], verificationReset: []};
    const instance = this.instance();
    const apply = () => {
      for (const s of raw.sources) {
        keys(s, ['id', 'name', 'mediaTypes', 'forms', 'general', 'priority', 'engine', 'allowedHosts', 'desiredEnabled', 'verification', 'rating', 'updatedAt'], ['note']);
        const rec = this.row(s.id);
        if (!rec) {report.skipped.push({id: String(s.id), reason: 'unknown_source'}); continue;}
        if (typeof s.desiredEnabled !== 'boolean') throw new AppError(400, 'invalid_import');
        const profileNext = this.profileInput(s, Boolean(s.engine)), binding = this.bindingInput({engine: s.engine, allowedHosts: s.allowedHosts});
        this.writeProfile(rec.id, profileNext, s.note !== undefined ? this.noteInput(s.note) : rec.note);
        this.log(rec.id, 'import_profile', actor, profileOf(rec), profileNext);
        if (this.writeBinding(rec, binding, actor, 'import_binding')) report.verificationReset.push(rec.id);
        const v = s.verification;
        if (v !== null) {
          keys(v, ['engine', 'recipeVersion', 'on', 'by', 'evidence']);
          if (v.engine === binding.engine && v.recipeVersion === binding.recipe?.recipeVersion) this.db.prepare('UPDATE sources SET verified_recipe_version=?,verified_on=?,verified_by=?,verified_evidence=? WHERE id=?').run(v.recipeVersion, text(v.on, 10), text(v.by, 40), text(v.evidence, 1000), rec.id);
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
  // Read-only drift report: database bindings against the packaged recipes, the generated manifest and the instance registry.
  check(manifest: Pick<Manifest, 'sourceBundleVersion'> | null, instance: Instance | null): CheckReport {
    const issues: Issue[] = [];
    for (const rec of (this.db.prepare(`SELECT ${COLUMNS} FROM sources`).all() as any[]).map(r => parse(r))) {
      const recipe = rec.engine ? this.bundle.byName.get(rec.engine) : null;
      if (rec.engine && !recipe) issues.push({code: 'recipe_not_in_pack', sourceId: rec.id, detail: rec.engine});
      if (recipe && rec.recipeVersion !== recipe.recipeVersion) issues.push({code: 'recipe_changed', sourceId: rec.id, detail: `${rec.recipeVersion ?? 'none'} -> ${recipe.recipeVersion}`});
      if (recipe && instance && !instance.registered.includes(rec.engine!)) issues.push({code: 'engine_missing', sourceId: rec.id, detail: rec.engine!});
      if (recipe && rec.verifiedRecipeVersion !== recipe.recipeVersion) issues.push({code: 'verification_pending', sourceId: rec.id, detail: rec.verifiedRecipeVersion ?? 'none'});
    }
    if (!manifest) issues.push({code: 'manifest_missing', detail: 'run npm run sources:build'});
    else if (manifest.sourceBundleVersion !== this.bundle.version) issues.push({code: 'manifest_outdated', detail: `${manifest.sourceBundleVersion} -> ${this.bundle.version}`});
    if (!instance) issues.push({code: 'instance_unchecked', detail: 'SearXNG /config has not been read yet'});
    const fatal = issues.filter(i => i.code !== 'verification_pending').length;
    return {ok: fatal === 0, fatal, bundleVersion: this.bundle.version, manifestVersion: manifest?.sourceBundleVersion ?? null, instance, issues};
  }
}
