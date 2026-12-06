// Recipe helpers (R3-K): the DB is the recipe truth. What remains here is hashing, the seed loader
// for first boot, the manifest view and the managed SearXNG section derived from DB records.
import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { engineSettings } from './searxng-settings.ts';
import { validateRatings } from './ranking.ts';
import type { RatingBook, RatingProfile } from './ranking.ts';
import type { PilotSource } from './agent.ts';
import type { Recipe } from './source-validate.ts';

export const GENERATOR = 'resource-search-agent/1';
export const MANIFEST_NAME = 'manifest.json';
export const SEARXNG_IMAGE = 'ghcr.io/searxng/searxng@sha256:932f69dca010db9880bddebb2171f05d8e1a25d04a59149ff65409993d680024';
export type Manifest = {sourceBundleVersion: string; generator: string; searxngImage: string; engines: {engineName: string; kind: Recipe['kind']; recipeVersion: string; sourceHosts: string[]}[]};

// Key order never changes the meaning of a recipe, so digests are computed over sorted keys.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).filter(k => (value as Record<string, unknown>)[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}';
  return JSON.stringify(value);
}
export const digest = (value: unknown, length = 64) => createHash('sha256').update(canonical(value)).digest('hex').slice(0, length);

// Records needed to derive the SearXNG config: a minimal structural shape, no store import.
export type RecipeRecord = {id: string; engine: string; allowedHosts: string[]; recipe: Recipe | null; proxy: 'cf' | null};
// CF Worker relay (docs/22): the worker URL signs the origin host only, so it is computable at generation
// time. The origin query string (with {query}/{pageno} placeholders intact) becomes the worker's own query
// string, which SearXNG substitutes on the whole template — no encoding conflicts.
export function proxiedSearchUrl(searchUrl: string, proxy: {host: string; key: string}): string {
  const host = proxy?.host, key = proxy?.key;
  if (!host || !key || !/^https:\/\/[a-z0-9.-]+$/.test('https://' + host)) throw new Error('proxy=cf needs the Worker relay configured in the admin Sources page (worker hostname + PROXY_KEY)');
  const url = new URL(searchUrl);
  const sig = createHmac('sha256', key).update(url.hostname).digest('hex').slice(0, 24);
  return `https://${host}/proxy/${sig}/${Buffer.from(url.hostname).toString('base64url')}${url.pathname}${url.search}`;
}
export function definitionsOf(records: RecipeRecord[], proxy: {host: string; key: string} | null = null): any[] {
  return records.filter(r => r.recipe?.kind === 'xpath').map(r => {
    const def = r.recipe!.definition!;
    const relayed = r.proxy === 'cf';
    const searchUrl = relayed ? proxiedSearchUrl(def.searchUrl, proxy!) : def.searchUrl;
    return {
      sourceId: r.id,
      name: r.recipe!.engineName,
      shortcut: def.shortcut,
      engine: 'xpath',
      categories: ['general'],
      search_url: searchUrl,
      results_xpath: def.resultsXpath,
      url_xpath: def.urlXpath,
      title_xpath: def.titleXpath,
      content_xpath: def.contentXpath,
      paging: false,
      disabled: false,
      timeout: relayed ? 10 : 5,
    };
  });
}
// The same generator the pack used: every definition is re-checked against its source's allowed hosts.
export function managedBlockOf(records: RecipeRecord[], proxy: {host: string; key: string} | null = null): string {
  const definitions = definitionsOf(records, proxy);
  const sources = definitions.map(d => ({id: d.sourceId, name: d.sourceId, enabled: true, mediaTypes: [], forms: [], general: true, priority: 1000, access: 'searchable', engine: d.name, allowedHosts: records.find(r => r.id === d.sourceId)!.allowedHosts, note: ''} as unknown as PilotSource));
  return engineSettings(definitions, sources, proxy?.host);
}
export function manifestOf(records: RecipeRecord[], version: string): Manifest {
  return {sourceBundleVersion: version, generator: GENERATOR, searxngImage: SEARXNG_IMAGE, engines: records.filter(r => r.recipe).map(r => ({engineName: r.recipe!.engineName, kind: r.recipe!.kind, recipeVersion: digest({engineName: r.recipe!.engineName, kind: r.recipe!.kind, definition: r.recipe!.definition ?? null}, 16), sourceHosts: [...r.allowedHosts]}))};
}

// First-boot seeds only: catalog candidates, the pilot registry and the rating policy. Never read at runtime.
export type Seeds = {catalog: any; registry: any; recipeByName: Map<string, Recipe>; policyBook: RatingBook; seedProfiles: Record<string, RatingProfile>};
export async function loadSeeds(): Promise<Seeds> {
  const read = async (name: string) => JSON.parse(await readFile(new URL('../sources/' + name, import.meta.url), 'utf8'));
  const [catalog, registry, pack, engines, ratings] = await Promise.all([read('catalog.json'), read('registry.json'), read('recipes.json'), read('searxng-engines.json'), read('ratings.json')]);
  if (registry.version !== 3) throw new Error('registry.json must be version 3 (forms tag layer)');
  if (pack.version !== 1 || pack.generator !== GENERATOR || pack.searxngImage !== SEARXNG_IMAGE) throw new Error('invalid seed recipe pack');
  const definitions = new Map<string, any>((engines?.engines ?? []).map((d: any) => [d.name, d]));
  const packRecipes = new Map<string, {kind: 'builtin' | 'xpath'; sourceHosts: string[]}>(pack.recipes.map((r: any) => [r.engineName, {kind: r.kind, sourceHosts: r.sourceHosts ?? []}]));
  const recipeByName = new Map<string, Recipe>();
  for (const [name, r] of packRecipes) {
    if (r.kind === 'builtin') recipeByName.set(name, {kind: 'builtin', engineName: name});
    else {
      const d = definitions.get(name);
      if (!d) throw new Error('seed xpath recipe without a definition: ' + name);
      recipeByName.set(name, {kind: 'xpath', engineName: name, definition: {searchUrl: d.search_url, resultsXpath: d.results_xpath, urlXpath: d.url_xpath, titleXpath: d.title_xpath, contentXpath: d.content_xpath, shortcut: d.shortcut}});
    }
  }
  return {catalog, registry, recipeByName, policyBook: validateRatings({...ratings, profiles: {}}, new Set()), seedProfiles: ratings.profiles};
}
