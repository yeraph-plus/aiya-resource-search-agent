// Recipe pack: versioned execution recipes a source may bind to. Developer-maintained; never edited from the admin UI.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { engineSettings } from './searxng-settings.ts';
import { validateRatings } from './ranking.ts';
import type { RatingBook, RatingProfile } from './ranking.ts';
import type { PilotSource } from './agent.ts';

export const GENERATOR = 'resource-search-agent/1';
export const MANIFEST_NAME = 'manifest.json';
export type RecipeKind = 'builtin' | 'xpath';
export type Recipe = {engineName: string; kind: RecipeKind; sourceHosts: string[]; recipeVersion: string};
export type Manifest = {sourceBundleVersion: string; generator: string; searxngImage: string; engines: {engineName: string; kind: RecipeKind; recipeVersion: string; sourceHosts: string[]}[]};
export type Bundle = {version: string; searxngImage: string; recipes: Recipe[]; byName: Map<string, Recipe>; definitions: any[]; policy: RatingBook; seedProfiles: Record<string, RatingProfile>};
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

// Key order never changes the meaning of a recipe, so digests are computed over sorted keys.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).filter(k => (value as Record<string, unknown>)[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}';
  return JSON.stringify(value);
}
export const digest = (value: unknown, length = 64) => createHash('sha256').update(canonical(value)).digest('hex').slice(0, length);

// Recipe validation reuses the generator: each XPath definition is checked against the hosts declared by its own recipe.
const pseudoSources = (definitions: any[], bundle: Pick<Bundle, 'byName'>) => definitions.map(d => ({id: d.sourceId, name: d.name, enabled: true, engine: d.name, allowedHosts: bundle.byName.get(d.name)!.sourceHosts} as unknown as PilotSource));

export function buildBundle(raw: any, engines: any, ratings: any): Bundle {
  if (!raw || raw.version !== 1 || raw.generator !== GENERATOR || typeof raw.searxngImage !== 'string' || !/^[a-z0-9./:@-]+$/.test(raw.searxngImage) || !Array.isArray(raw.recipes)) throw new Error('invalid recipe pack');
  const definitions: any[] = engines?.engines ?? [];
  const xpath = new Map(definitions.map(d => [d.name, d]));
  const byName = new Map<string, Recipe>();
  const recipes: Recipe[] = raw.recipes.map((r: any) => {
    if (!r || Object.keys(r).sort().join(',') !== 'engineName,kind,sourceHosts' || !/^[a-z][a-z0-9]{2,20}$/.test(r.engineName) || !['builtin', 'xpath'].includes(r.kind) || !Array.isArray(r.sourceHosts) || r.sourceHosts.some((h: unknown) => typeof h !== 'string' || !HOST.test(h)) || byName.has(r.engineName)) throw new Error('invalid or duplicate recipe: ' + r?.engineName);
    if ((r.kind === 'xpath') !== xpath.has(r.engineName)) throw new Error('recipe and XPath definition disagree: ' + r.engineName);
    const recipe = {engineName: r.engineName, kind: r.kind, sourceHosts: [...r.sourceHosts].sort()};
    return {...recipe, recipeVersion: digest(recipe, 16)};
  });
  if (xpath.size !== recipes.filter(r => r.kind === 'xpath').length) throw new Error('XPath definition without a recipe');
  for (const r of recipes) byName.set(r.engineName, r);
  // The same validation as the generator: a recipe may not leave its registered origin or change adapter code.
  engineSettings(definitions.filter(d => recipes.some(r => r.kind === 'xpath' && r.engineName === d.name)), pseudoSources(definitions, {byName}));
  const policy = validateRatings({...ratings, profiles: {}}, new Set());
  const version = digest({generator: GENERATOR, searxngImage: raw.searxngImage, recipes: recipes.map(r => [r.engineName, r.recipeVersion])}, 16);
  return {version, searxngImage: raw.searxngImage, recipes, byName: new Map(recipes.map(r => [r.engineName, r])), definitions, policy, seedProfiles: ratings.profiles};
}

export async function loadBundle(): Promise<Bundle> {
  const read = async (name: string) => JSON.parse(await readFile(new URL('../sources/' + name, import.meta.url), 'utf8'));
  return buildBundle(await read('recipes.json'), await read('searxng-engines.json'), await read('ratings.json'));
}

export function manifestOf(bundle: Bundle): Manifest {
  return {sourceBundleVersion: bundle.version, generator: GENERATOR, searxngImage: bundle.searxngImage, engines: bundle.recipes.map(r => ({engineName: r.engineName, kind: r.kind, recipeVersion: r.recipeVersion, sourceHosts: [...r.sourceHosts]}))};
}
// Deterministic managed SearXNG section. Instance secrets and proxies stay in the private settings file.
export function managedBlock(bundle: Bundle): string {
  return engineSettings(bundle.definitions, pseudoSources(bundle.definitions, bundle));
}
