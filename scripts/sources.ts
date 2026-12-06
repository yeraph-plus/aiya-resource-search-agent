// Source maintenance commands. Business truth is SQLite; the recipe pack is versioned; nothing here edits secrets or touches Docker.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/storage.ts';
import { mergeSettings } from '../src/searxng-settings.ts';
import { createRuntime } from '../src/runtime.ts';
import { Budget } from '../src/budget.ts';
import { SearxngClient, safeQuery } from '../src/searxng.ts';
import { runtimeConfig } from '../src/settings.ts';
import { MEDIA, FORMS } from '../src/contracts.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const settings=new URL('../docker/searxng/settings.yml',import.meta.url),manifest=new URL('../docker/searxng/manifest.json',import.meta.url);
const [command,...argv]=process.argv.slice(2);
const flag=(name: string)=>argv.find(a=>a.startsWith(`--${name}=`))?.slice(name.length+3);
const has=(name: string)=>argv.includes(`--${name}`);
const positional=argv.filter(a=>!a.startsWith('--'));
const usage='usage: sources <list|export|import|build|check|probe> [--json] [--out=file] [--dry-run] [--apply] [--offline] [--query=text]';
if(argv.some(a=>!a.startsWith('--')&&!['import','probe'].includes(command!)))throw new Error(usage);

async function withStore<T>(fn: (store: Awaited<ReturnType<typeof openStore>>) => Promise<T>) {
  const store=await openStore();
  try {return await fn(store);} finally {store.close();}
}
async function liveInstance(store: Awaited<ReturnType<typeof openStore>>) {
  const search=runtimeConfig(store.view().settings,{modelKey:'',cloudflareAccount:'',searchToken:store.secret('searchToken'),siteServiceKey:''}).search;
  if(!search) return null;
  const backend=new SearxngClient({...search,engines:[]});
  const budget=new Budget({totalMs:15000});
  try {await backend.discover(budget);} finally {budget.close();}
  const instance={registered:[...backend.registered!],version:backend.version,checkedAt:Date.now(),url:search.base.href};
  store.sources.recordInstance(instance);
  return instance;
}

switch(command) {
  case 'list': {
    await withStore(async store => {
      const list=store.sources.list(has('live')?await liveInstance(store):store.sources.instance());
      const media=flag('media'),form=flag('form'),state=flag('state');
      if(media&&!MEDIA.includes(media)||form&&!FORMS.includes(form)) throw new Error('unknown media or form');
      const rows=list.filter(s=>(!media||s.mediaTypes.includes(media))&&(!form||s.forms.includes(form))&&(!state||s.assessment.state===state));
      if(has('json')) {console.log(JSON.stringify({sourcesVersion:store.sources.sourcesVersion(),instance:store.sources.instance(),sources:rows},null,2));return;}
      console.log(`sources ${store.sources.sourcesVersion()}  instance ${store.sources.instance()?.url??'unchecked'}  ${rows.length} sources`);
      for(const s of rows) console.log([s.id.padEnd(22),s.assessment.state.padEnd(20),(s.desiredEnabled?'on ':'off'),String(s.quality.score).padStart(3),s.quality.status.padEnd(8),(s.engine??'-').padEnd(12),s.name].join(' '));
    });
    break;
  }
  case 'export': {
    await withStore(async store => {
      const file=await store.sources.exportFile(),out=flag('out')??'data/sources-export.json';
      await writeFile(fileURLToPath(new URL('../'+out,import.meta.url)),JSON.stringify(file,null,2)+'\n');
      console.log(JSON.stringify({written:out,sources:file.sources.length,sourcesVersion:file.sourcesVersion,secretsIncluded:false}));
    });
    break;
  }
  case 'import': {
    const [file]=positional;
    if(!file) throw new Error(usage);
    const raw=JSON.parse(await readFile(file,'utf8'));
    await withStore(async store => {
      const report=store.sources.importFile(raw,has('dry-run')?'preview':'cli:import',has('dry-run'));
      console.log(JSON.stringify({dryRun:has('dry-run'),...report},null,2));
    });
    break;
  }
  case 'build': {
    // Deterministic: the same DB recipe set always yields the same manifest and managed section, without timestamps or secrets.
    await withStore(async store => {
      const version=store.sources.sourcesVersion(),manifestJson=store.sources.manifest(),text=JSON.stringify(manifestJson,null,2)+'\n';
      if(has('json')) {console.log(JSON.stringify({sourcesVersion:version,manifest:manifestJson,managedBlock:store.sources.managedBlock()}));return;}
      await writeFile(fileURLToPath(manifest),text);
      let applied=false;
      if(has('apply')) {
        // Only the managed section of an existing private settings file is replaced; secrets and proxies stay untouched.
        let current: string;
        try {current=await readFile(settings,'utf8');} catch {throw new Error('docker/searxng/settings.yml does not exist; start the bundled compose stack or write it from the admin Sources page');}
        const next=mergeSettings(current,store.sources.managedBlock());
        if(next!==current) await writeFile(settings,next);
        applied=next!==current;
      }
      console.log(JSON.stringify({sourcesVersion:version,manifest:fileURLToPath(manifest),engines:store.sources.recipesView().map(r=>r.engineName),settingsChanged:applied,restartRequired:applied}));
    });
    break;
  }
  case 'check': {
    await withStore(async store => {
      let manifestJson: {sourceBundleVersion: string} | null=null;
      try {manifestJson=JSON.parse(await readFile(manifest,'utf8'));} catch {manifestJson=null;}
      let instance=store.sources.instance();
      if(!has('offline')) {try {instance=await liveInstance(store);} catch {console.error('SearXNG /config unreachable; reporting with the last recorded instance');}}
      const report=store.sources.check(manifestJson,instance);
      console.log(JSON.stringify(report,null,2));
      if(!report.ok) process.exitCode=1;
    });
    break;
  }
  case 'probe': {
    const [id]=positional,query=flag('query');
    if(!id||!query) throw new Error(usage);
    safeQuery(query);
    await withStore(async store => {
      const runtime=await createRuntime({snapshot:()=>store.snapshot(),sources:store.sources});
      const probe=await runtime.probe(id,query) as {status: string;observedCount: number;reason: string|null;results: unknown[]};
      if(probe.status==='verified') store.sources.recordVerification(id,`受控探针：查询“${query}”返回 ${probe.observedCount} 条，均来自已核对域名`,'cli:probe');
      console.log(JSON.stringify({probe,source:store.sources.get(id,store.sources.instance())},null,2));
      if(probe.status!=='verified') process.exitCode=1;
    });
    break;
  }
  default: throw new Error(usage);
}
