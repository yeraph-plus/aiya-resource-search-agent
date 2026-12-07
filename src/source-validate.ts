// Single source validator (R3-K): profile schema, engine bindings and declarative XPath recipes.
// The admin UI is the only editing surface; every write path funnels through here.
import { AppError } from './settings.ts';
import { FORMS, MEDIA } from './contracts.ts';
import { digest, BUILTIN_RELAY } from './recipes.ts';

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const ENGINE = /^[a-z][a-z0-9]{2,20}$/;
const SHORTCUT = /^[a-z][a-z0-9]{2,20}$/;
// SearXNG builtin engines this deployment may bind to. Extending the list is a code change on purpose:
// a name here must be an engine the managed SearXNG image actually ships.
export const BUILTIN_ENGINES = ['nyaa', 'steam', 'mwmbl', 'github', 'gitlab', 'sepiasearch', 'youtube', 'invidious', 'piped', 'dailymotion', 'vimeo', 'wikipedia', 'stackexchange', 'npm', 'pypi', 'dockerhub', 'huggingface', 'sourcehut', 'redict', 'routinehub'];

export type SourceProfileInput = {name: string; mediaTypes: string[]; forms: string[]; general: boolean; priority: number};
export type XpathDefinition = {searchUrl: string; resultsXpath: string; urlXpath: string; titleXpath: string; contentXpath: string; shortcut: string};
export type Recipe = {kind: 'builtin' | 'xpath'; engineName: string; definition?: XpathDefinition};
export const isValidId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
export const recipeVersionOf = (recipe: Recipe): string => digest({engineName: recipe.engineName, kind: recipe.kind, definition: recipe.definition ?? null}, 16);

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value) || !value.trim()) throw new AppError(400, 'invalid_source');
  return value.trim();
}
function list(value: unknown, allowed: string[], min: number): string[] {
  if (!Array.isArray(value) || value.length < min || value.length > 10 || new Set(value).size !== value.length || value.some(v => typeof v !== 'string' || !allowed.includes(v))) throw new AppError(400, 'invalid_source');
  return value as string[];
}
export function validHosts(value: unknown): string[] {
  // General discovery sources may legitimately have no fixed hosts; xpath scopes are checked separately.
  if (!Array.isArray(value) || value.length > 12 || new Set(value).size !== value.length || value.some(h => typeof h !== 'string' || !HOST.test(h))) throw new AppError(400, 'invalid_source');
  return (value as string[]).map(h => h.toLowerCase());
}

// Profile fields shared by the admin UI and imports. Catalog candidates may carry nothing (`bound` false).
export function validateProfile(raw: any, bound: boolean): SourceProfileInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError(400, 'invalid_source');
  const min = bound ? 1 : 0;
  const next = {name: text(raw.name, 80), mediaTypes: list(raw.mediaTypes, MEDIA, min), forms: list(raw.forms, FORMS, min), general: raw.general === true, priority: raw.priority};
  if (!Number.isInteger(next.priority) || next.priority < 0 || next.priority > 9999) throw new AppError(400, 'invalid_source');
  return next;
}

// Declarative-only XPath definition: no executable code, fixed paging/timeout/category, https origin inside the allowed hosts.
function validateDefinition(raw: any): XpathDefinition {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join(',') !== 'contentXpath,resultsXpath,searchUrl,shortcut,titleXpath,urlXpath') throw new AppError(400, 'invalid_recipe');
  const out = {searchUrl: text(raw.searchUrl, 500), resultsXpath: text(raw.resultsXpath, 500), urlXpath: text(raw.urlXpath, 500), titleXpath: text(raw.titleXpath, 500), contentXpath: text(raw.contentXpath, 500), shortcut: text(raw.shortcut, 21)};
  if (!SHORTCUT.test(out.shortcut)) throw new AppError(400, 'invalid_recipe');
  if ((out.searchUrl.match(/\{query\}/g) ?? []).length !== 1) throw new AppError(400, 'invalid_recipe');
  const url = new URL(out.searchUrl.replace('{query}', 'probe'));
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new AppError(400, 'invalid_recipe');
  return out;
}

// A binding write: engine + allowed hosts plus, for xpath engines, the definition. Returns null to clear.
// proxy='cf' routes the SearXNG search request through the CF Worker relay (docs/22); it is an execution
// concern, not recipe content, so it never enters recipeVersion. Xpath engines relay by rewriting their
// search URL; builtin engines only when they have a rewritable fetch URL (BUILTIN_RELAY in recipes.ts) —
// engines like wikipedia derive their request host from language traits and stay direct.
export function validateBinding(raw: any): {engine: string | null; allowedHosts: string[]; recipe: Recipe | null; proxy: 'cf' | null} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !['engine', 'allowedHosts', 'definition', 'proxy'].includes(k))) throw new AppError(400, 'invalid_source');
  const allowedHosts = validHosts(raw.allowedHosts);
  const proxy = raw.proxy === undefined || raw.proxy === null ? null : raw.proxy;
  if (proxy !== null && proxy !== 'cf') throw new AppError(400, 'invalid_source');
  if (raw.engine === null || raw.engine === '') {
    if (raw.definition !== undefined) throw new AppError(400, 'invalid_recipe');
    if (proxy) throw new AppError(400, 'invalid_source');
    return {engine: null, allowedHosts, recipe: null, proxy: null};
  }
  const engine = text(raw.engine, 21);
  if (!ENGINE.test(engine)) throw new AppError(400, 'invalid_recipe');
  if (raw.definition !== undefined && raw.definition !== null) {
    const definition = validateDefinition(raw.definition);
    if (!allowedHosts.includes(new URL(definition.searchUrl.replace('{query}', 'probe')).hostname)) throw new AppError(400, 'hosts_outside_recipe');
    return {engine, allowedHosts, recipe: {kind: 'xpath', engineName: engine, definition}, proxy};
  }
  // Builtin engines are declared in code; binding to anything else would enable a non-existent adapter.
  if (!BUILTIN_ENGINES.includes(engine)) throw new AppError(400, 'recipe_not_in_pack');
  if (proxy && !BUILTIN_RELAY[engine]) throw new AppError(400, 'invalid_source');
  return {engine, allowedHosts, recipe: {kind: 'builtin', engineName: engine}, proxy};
}

// Seed-time composition from the versioned pack files: a builtin name or a full xpath definition.
export function seedRecipe(kind: 'builtin' | 'xpath', engineName: string, definition: XpathDefinition | null, sourceHosts: string[]): Recipe {
  if (kind === 'builtin') return {kind, engineName};
  if (!definition || !sourceHosts.length) throw new Error('invalid seed recipe: ' + engineName);
  return {kind, engineName, definition};
}
