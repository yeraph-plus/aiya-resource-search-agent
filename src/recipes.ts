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

// Builtin engines fetch fixed targets inside their SearXNG engine modules. These are the module
// attributes a settings.yml entry may override to reroute the fetch through the CF Worker relay:
// SearXNG merges a same-name engine entry attribute-by-attribute, so one entry per relayed engine
// is enough. Engines absent here (wikipedia derives its request host from language traits) cannot
// be relayed. Extending this list is a code change on purpose, like BUILTIN_ENGINES itself.
//
// Applicability (2026-12-07 probe evidence, docs/22): an engine is relayable only when (a) its
// result URLs come from the response payload (JSON fields / absolute links) and never from
// base_url concatenation — steam/nyaa/sourcehut build result URLs from base_url, so overriding it
// corrupts every result — and (b) the request needs no custom headers (vimeo sends a JWT
// authorization header the relay does not forward). gitlab.com additionally 429s the worker's
// shared CF egress IP permanently (direct fetch works fine), so relay buys nothing there.
// See docs/22 for the full matrix.
export const BUILTIN_RELAY: Record<string, {attr: 'search_url' | 'base_url' | 'search_api' | 'api_url'; url: string}> = {
  github: {attr: 'search_url', url: 'https://api.github.com/search/repositories?sort=stars&order=desc&{query}'},
  youtube: {attr: 'search_url', url: 'https://www.youtube.com/results?search_query={query}&page={page}'},
  npm: {attr: 'search_api', url: 'https://api.npms.io/v2/search?'},
  dailymotion: {attr: 'search_url', url: 'https://api.dailymotion.com/videos?'},
  mwmbl: {attr: 'api_url', url: 'https://api.mwmbl.org/api/v1'},
};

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
  // A bare trailing "?" is meaningful: several stock engines (npm, dailymotion) build the request by
  // string concatenation, so the relayed template must keep the separator or the query glues onto the path.
  // A bare "/" is the opposite: engines append "/api/..." to base_url, and a trailing slash on the
  // relayed template would produce "//api/..." on the origin (gitlab answered 429/404 to that).
  // WHATWG URL percent-encodes "{" "}" in the path, so the {query} placeholder is restored afterwards.
  const path = (url.pathname === '/' ? '' : url.pathname).replace(/%7B/g, '{').replace(/%7D/g, '}');
  const tail = url.search.replace(/%7B/g, '{').replace(/%7D/g, '}') || (searchUrl.endsWith('?') ? '?' : '');
  return `https://${host}/proxy/${sig}/${Buffer.from(url.hostname).toString('base64url')}${path}${tail}`;
}
export function definitionsOf(records: RecipeRecord[], proxy: {host: string; key: string} | null = null, relayProxy?: string) {
  // SearXNG-side egress proxy for relayed engines only (env SEARXNG_RELAY_PROXY, e.g. a local
  // HTTP proxy the Worker relay host is reachable through). Never applied to direct engines.
  const mounts = relayProxy ? {proxies: {'all://': [relayProxy]}} : {};
  if (relayProxy) {try {const u=new URL(relayProxy); if (u.protocol!=='http:'&&u.protocol!=='https:') throw 0;} catch {throw new Error('SEARXNG_RELAY_PROXY must be an http(s) proxy URL');}}
  const definitions: any[] = records.filter(r => r.recipe?.kind === 'xpath').map(r => {
    const def = r.recipe!.definition!;
    const relayed = r.proxy === 'cf';
    // _abs=1 asks the worker to rewrite relative links to the origin (worker contract docs/22);
    // through the relay SearXNG would otherwise resolve them against the worker's own domain.
    const searchUrl = relayed ? proxiedSearchUrl(def.searchUrl, proxy!) + (proxiedSearchUrl(def.searchUrl, proxy!).includes('?') ? '&_abs=1' : '?_abs=1') : def.searchUrl;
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
      ...(relayed ? mounts : {}),
    };
  });
  // Relayed builtin engines become same-name override entries: SearXNG patches the stock engine
  // config attribute-by-attribute, so only the fetch URL and timeout change — everything else
  // (parsers, categories, shortcuts) stays whatever the image ships.
  for (const r of records.filter(r => r.recipe?.kind === 'builtin' && r.proxy === 'cf')) {
    const relay = BUILTIN_RELAY[r.recipe!.engineName];
    if (!relay) throw new Error('builtin engine cannot use the worker relay: ' + r.recipe!.engineName);
    definitions.push({sourceId: r.id, name: r.recipe!.engineName, disabled: false, timeout: 10, [relay.attr]: proxiedSearchUrl(relay.url, proxy!), ...mounts});
  }
  return definitions;
}
// The same generator the pack used: every definition is re-checked against its source's allowed hosts.
export function managedBlockOf(records: RecipeRecord[], proxy: {host: string; key: string} | null = null, relayProxy?: string): string {
  const definitions = definitionsOf(records, proxy, relayProxy);
  const sources = definitions.map(d => ({id: d.sourceId, name: d.sourceId, enabled: true, mediaTypes: [], forms: [], general: true, priority: 1000, access: 'searchable', engine: d.name, allowedHosts: records.find(r => r.id === d.sourceId)!.allowedHosts, note: ''} as unknown as PilotSource));
  return engineSettings(definitions, sources, proxy?.host, BUILTIN_RELAY);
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
