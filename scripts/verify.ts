import { readFile, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve, relative, dirname, isAbsolute } from 'node:path';
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { catalogUrl } from '../src/catalog.ts';
import { validateRatings, sourceQuality } from '../src/ranking.ts';
import { validateIntent } from '../src/contracts.ts';
import { OFFLINE_COVERAGE, DEFERRED } from '../src/evaluation.ts';
import { engineSettings } from '../src/searxng-settings.ts';
const root = fileURLToPath(new URL('../', import.meta.url));
// Type checking runs only when the toolchain is installed (npm install); it never runs TypeScript at runtime.
let compilerTypecheck:'not_run'|'passed'='not_run';
if(existsSync(resolve(root,'node_modules/typescript/bin/tsc'))){execute([resolve(root,'node_modules/typescript/bin/tsc'),'-p','tsconfig.json']);execute([resolve(root,'node_modules/typescript/bin/tsc'),'-p','tsconfig.web.json']);compilerTypecheck='passed';}
async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, {withFileTypes:true});
  // dist/ (frontend build), data/ (runtime SQLite and keys) and package manager output are not source.
  return (await Promise.all(entries.filter(e=>!['.git','node_modules','runs','.secrets','.env','settings.yml','dist','data'].includes(e.name)&&(!e.name.startsWith('.env.')||e.name==='.env.example')).map(async e=>e.isDirectory()?walk(resolve(dir,e.name)):[resolve(dir,e.name)]))).flat();
}
function execute(args: string[]) {
  const result=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit'});
  if(result.error) throw result.error;
  if(result.status!==0) throw new Error(`verification subprocess failed (${result.status})`);
}
const files=await walk(root), json=new Map<string,any>();
for(const file of files){
  const text=await readFile(file,'utf8');
  assert.ok(!text.includes('\uFFFD'),`invalid UTF-8 replacement character: ${relative(root,file)}`);
  assert.ok([...text].every(ch=>ch.charCodeAt(0)>=32||[9,10,13].includes(ch.charCodeAt(0))),`unexpected control character: ${relative(root,file)}`);
  if(file.endsWith('.json'))json.set(relative(root,file).replaceAll('\\','/'),JSON.parse(text));
  if(file.endsWith('.ts')||file.endsWith('.js'))execute(['--check',file]);
}
const cases=json.get('eval/cases.json');
assert.equal(cases.cases.length,28);
assert.equal(new Set(cases.cases.map((c:any)=>c.id)).size,28);
assert.ok(Object.keys(DEFERRED).every(id=>!Object.hasOwn(OFFLINE_COVERAGE,id)),'coverage and deferred scenario categories overlap');
for(const c of cases.cases){assert.equal(c.status,'not_run');assert.ok(c.setup.length&&c.must.length&&c.mustNot.length);assert.ok(OFFLINE_COVERAGE[c.id as keyof typeof OFFLINE_COVERAGE]||DEFERRED[c.id as keyof typeof DEFERRED]);}
const gold=json.get('eval/model-cases.json').cases;
const samplePlan=json.get('eval/sample-plan.json');
assert.equal(gold.length,samplePlan.modelCount);assert.equal(new Set(gold.map((c:any)=>c.id)).size,gold.length);
assert.equal(new Set(gold.flatMap((c:any)=>c.expected.mediaTypes)).size,9);
// R3-H: expectations must use the forms layer only; the main resource forms stay covered by the gold set.
assert.ok(gold.every((c:any)=>!['task','resourceKind','constraints.excludedDeliveries'].some(k=>Object.hasOwn(c.expected,k))),'gold expectations must not carry retired task/resourceKind/delivery fields');
assert.ok(new Set(gold.flatMap((c:any)=>c.expected.forms??[])).size>=6,'gold set must cover the main resource forms');
const searchCases=json.get(samplePlan.searchCases).cases;
assert.equal(searchCases.length,samplePlan.searchCount);
assert.equal(new Set(searchCases.map((c:any)=>c.id)).size,searchCases.length);
assert.ok(searchCases.every((c:any)=>c.status==='not_run'&&c.query.length&&c.review.length&&c.checks.length));
assert.equal(samplePlan.modelCount*samplePlan.modelRepetitions,48);
assert.equal(samplePlan.searchCount*samplePlan.searchRepetitions,24);
const allowedSites=new Set(json.get('eval/fixtures/sources.json').map((s:any)=>s.id));
assert.equal(allowedSites.size,7);
for(const c of gold){
 assert.ok(c.messages.length&&c.messages.every((m:any)=>['user','assistant'].includes(m.role)&&typeof m.content==='string'));
 assert.ok(c.covers.every((id:string)=>cases.cases.some((x:any)=>x.id===id)));
 const obj:any={claims:[]};
 for(const [path,value] of Object.entries(c.expected)){
  const keys=path.split('.');assert.ok(keys.length<=2);
  if(keys.length===2){obj[keys[0]]??={};obj[keys[0]][keys[1]]=value;}else obj[keys[0]]=value;
 }
 validateIntent(obj);
 assert.ok([...obj.constraints.siteIds,...obj.constraints.excludedSiteIds].every(id=>allowedSites.has(id)));
}
const appCases=json.get('eval/r2-cases.json');
const registry=json.get('sources/registry.json').sources;
assert.equal(appCases.cases.length,8);
assert.equal(new Set(appCases.cases.map((c:any)=>c.id)).size,8);
assert.equal(appCases.cases.filter((c:any)=>c.mode==='keyword').length*appCases.keywordRepetitions,12);
assert.equal(appCases.cases.filter((c:any)=>c.mode==='model').length*appCases.modelRepetitions,2);
assert.equal(new Set(registry.map((s:any)=>s.id)).size,registry.length);
assert.ok(appCases.cases.every((c:any)=>c.status==='not_run'&&registry.some((s:any)=>s.enabled&&s.id===c.expectedFirstSource)));
const expandedCases=json.get('eval/r2b-cases.json');
assert.equal(expandedCases.cases.length,7);
assert.equal(new Set(expandedCases.cases.map((c:any)=>c.id)).size,7);
assert.equal(expandedCases.cases.filter((c:any)=>c.mode==='keyword').length*expandedCases.keywordRepetitions,4);
assert.equal(expandedCases.cases.filter((c:any)=>c.mode==='model').length*expandedCases.modelRepetitions,3);
for(const c of expandedCases.cases){
 assert.equal(c.status,'not_run');
 assert.ok(c.query.length&&c.titleTerms.length&&c.reviewScope.length);
 assert.ok(registry.some((s:any)=>s.enabled&&s.id===c.expectedFirstSource));
 if(c.sourceId)assert.ok(registry.some((s:any)=>s.enabled&&s.id===c.sourceId));
 if(c.mode==='model'){
  assert.ok(c.expectedIntent&&Object.keys(c.expectedIntent).length);
  // Expected fields are deliberately partial; defaults only complete the schema for validation.
  const expected:any={forms:[],claims:[],constraints:{season:null,year:null,platform:null,language:null}};
  for(const [path,value] of Object.entries(c.expectedIntent)){
   const keys=path.split('.');assert.ok(keys.length<=2);
   if(keys.length===2){expected[keys[0]]??={};expected[keys[0]][keys[1]]=value;}else expected[keys[0]]=value;
  }
  validateIntent(expected);
  assert.ok([...expected.constraints.siteIds,...expected.constraints.excludedSiteIds].every(id=>registry.some((s:any)=>s.enabled&&s.id===id)));
 }
}
const recipes=json.get('sources/searxng-engines.json');
assert.equal(recipes.version,1);
assert.equal(new Set(recipes.engines.map((e:any)=>e.sourceId)).size,recipes.engines.length);
engineSettings(recipes.engines,registry);
const catalog=json.get('sources/catalog.json');
assert.equal(catalog.version,1);
assert.equal(catalog.summary.primaryLegacyRecords,178);
assert.equal(catalog.summary.supplementalRecords,157);
assert.equal(catalog.summary.inputCatalogRecords,340);
assert.equal(catalog.entries.length,catalog.summary.entries);
assert.equal(new Set(catalog.entries.map((e:any)=>e.id)).size,catalog.entries.length);
assert.equal(new Set(catalog.entries.map((e:any)=>e.identityKey)).size,catalog.entries.length);
// builtin-batch entries (2026-12-07) are not part of the merge inputs: they are excluded from the
// legacy provenance/collapse invariants below.
const builtinSites=catalog.entries.filter((e:any)=>e.provenance?.[0]?.catalog==='builtin-batch');
assert.equal(builtinSites.length,catalog.summary.builtinBatchRecords);
const mergedEntries=catalog.entries.filter((e:any)=>e.provenance?.[0]?.catalog!=='builtin-batch');
assert.equal(catalog.summary.collapsedRecords,catalog.summary.inputCatalogRecords-mergedEntries.length);
const ratingSites=catalog.entries.filter((e:any)=>e.kind==='site');
const ratings=validateRatings(json.get('sources/ratings.json'),new Set(ratingSites.map((e:any)=>e.id)));
for(const source of registry)assert.ok(Object.hasOwn(ratings.profiles,source.id),'active source rating profile missing');
for(const site of ratingSites){const quality=sourceQuality(site.id,ratings);assert.ok(quality.score>=0&&quality.score<=100);}
const catalogProvenance=catalog.entries.flatMap((e:any)=>e.provenance).filter((p:any)=>p.catalog!=='builtin-batch');
assert.equal(catalogProvenance.length,catalog.summary.inputCatalogRecords);
assert.equal(new Set(catalogProvenance.map((p:any)=>p.catalog+':'+p.file+':'+p.pointer)).size,catalogProvenance.length);
assert.equal(new Set(builtinSites.map((e:any)=>'builtin-batch:'+e.provenance[0].file+':'+e.provenance[0].pointer)).size,builtinSites.length);
assert.equal(new Set(catalog.inputs.map((i:any)=>i.file)).size,catalog.inputs.length);
for(const input of catalog.inputs){
 assert.match(input.sha256,/^[a-f0-9]{64}$/);
 if(input.role!=='historical_rating')assert.equal(catalogProvenance.filter((p:any)=>p.file===input.file&&p.catalog===input.catalog).length,input.records);
}
assert.equal(catalogProvenance.filter((p:any)=>p.legacy.quality).length,catalog.summary.historicalQualityRecords);
const activeCatalog=catalog.entries.filter((e:any)=>e.integration.enabled);
assert.equal(activeCatalog.length,registry.filter((s:any)=>s.enabled).length);
for(const source of registry){
 const entry=catalog.entries.find((e:any)=>e.integration.sourceId===source.id);
 assert.ok(entry);assert.equal(entry.id,source.id);assert.equal(entry.integration.enabled,source.enabled);assert.equal(entry.integration.priority,source.priority);
}
const currentInput=catalog.inputs.find((i:any)=>i.catalog==='current');
assert.equal(currentInput.sha256,createHash('sha256').update(await readFile(resolve(root,'sources/registry.json'))).digest('hex'),'current catalog snapshot differs from runtime registry');
for(const entry of catalog.entries){
 assert.ok(entry.provenance.length&&entry.urls.length&&entry.hosts.length);
 assert.ok(entry.tagHints.labels.every((label:any)=>typeof label==='string'));
 for(const url of entry.urls)assert.equal(catalogUrl(url),url);
 if(entry.integration.sourceId===null){assert.equal(entry.integration.enabled,false);assert.equal(entry.integration.priority,null);assert.equal(entry.validation,'not_revalidated');}
}
function checkCatalogKeys(value:any){
 if(!value||typeof value!=='object')return;
 for(const [key,child] of Object.entries(value)){assert.ok(!['auth','apikey','api_key','authorization','cookie','token','secret_key','headers'].includes(key.toLowerCase()),'unexpected credential or execution field in catalog');checkCatalogKeys(child);}
}
checkCatalogKeys(catalog);
for(const [kind,count] of Object.entries(catalog.summary.kinds))assert.equal(catalog.entries.filter((e:any)=>e.kind===kind).length,count);
assert.equal(json.get('research/ai-search-evaluation.json').decision,'deferred_by_user');
const sources=json.get('research/source-register.json').sources;
assert.equal(new Set(sources.map((s:any)=>s.id)).size,sources.length);
const knownSources=new Set(sources.map((s:any)=>s.id));
let links=0,jsonBlocks=0;
for(const file of files.filter(p=>p.endsWith('.md'))){
 const text=await readFile(file,'utf8');
 for(const m of text.matchAll(/\[[^\]\n]+\]\(([^)]+)\)/g)){
  const target=m[1].replace(/^<|>$/g,'').split('#')[0];
  if(!target||/^[a-z]+:\/\//i.test(target)||target.startsWith('mailto:'))continue;
  const path=resolve(dirname(file),target);const rel=relative(root,path);
  assert.ok(!isAbsolute(rel)&&!rel.startsWith('..'),`link leaves project: ${target}`);
  await readFile(path);links++;
 }
 for(const m of text.matchAll(/```json\s*\n([\s\S]*?)\n```/g)){JSON.parse(m[1]);jsonBlocks++;}
 for(const m of text.matchAll(/\bS\d+\b/g))assert.ok(knownSources.has(m[0]),`unknown source ${m[0]}`);
}
console.log(JSON.stringify({syntaxFiles:files.filter(f=>f.endsWith('.ts')||f.endsWith('.js')).length,syntaxTypeScriptFiles:files.filter(f=>f.endsWith('.ts')).length,syntaxJavaScriptFiles:files.filter(f=>f.endsWith('.js')).length,jsonFiles:json.size,localLinks:links,jsonBlocks,acceptanceScenarios:28,modelGoldCases:gold.length,searchSampleCases:searchCases.length,expandedAppCases:expandedCases.cases.length,managedSearchEngines:recipes.engines.length,mergedCatalogEntries:catalog.entries.length,mergedCatalogRecords:catalogProvenance.length,sourceRatingSites:ratingSites.length,sourceRatingProfiles:Object.keys(ratings.profiles).length,compilerTypecheck,externalCalls:0}));
execute(['scripts/cli.ts','offline']);
console.log('Verification passed: syntax/data/offline boundaries only; live evidence is reported separately and full application acceptance remains incomplete.');
