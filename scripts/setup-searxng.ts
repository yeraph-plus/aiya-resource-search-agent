import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/storage.ts';
import { definitionsOf } from '../src/recipes.ts';
import { mergeSettings } from '../src/searxng-settings.ts';
const root=fileURLToPath(new URL('../',import.meta.url));
const settings=new URL('../docker/searxng/settings.yml',import.meta.url),manifest=new URL('../docker/searxng/manifest.json',import.meta.url);
try{await readFile(settings);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;const template=await readFile(new URL('../docker/searxng/settings.example.yml',import.meta.url),'utf8');await writeFile(settings,template.replace('REPLACE_WITH_RANDOM_SECRET',randomBytes(32).toString('hex')),{flag:'wx'});}
if((await readFile(settings,'utf8')).includes('REPLACE_WITH_RANDOM_SECRET'))throw new Error('replace the SearXNG placeholder secret before starting');
// The managed section and the manifest come from the DB recipe truth; the private settings file keeps its secret and proxy.
const store=await openStore();
try {
  const managed=store.sources.managedBlock(),records=store.sources.recipeRecords(),version=store.sources.sourcesVersion();
  const previous=await readFile(settings,'utf8'), next=mergeSettings(previous,managed);
  const changed=previous!==next;
  if(changed)await writeFile(settings,next);
  await writeFile(manifest,JSON.stringify(store.sources.manifest(),null,2)+'\n');
  const r=spawnSync('docker',['compose','-f','compose.searxng.yml','up','-d',...(changed?['--force-recreate']:[]),'searxng'],{cwd:root,stdio:'inherit'});if(r.status!==0)process.exitCode=r.status??1;
  else {
    const deadline=Date.now()+20000;let ready=false;
    while(Date.now()<deadline) {
      try {const reply=await fetch('http://127.0.0.1:8797/config',{signal:AbortSignal.timeout(1000)});const body:any=await reply.json();if(reply.ok&&definitionsOf(records).every((d:any)=>body.engines?.some((e:any)=>e.name===d.name))){ready=true;break;}}catch { /* Local startup may still be in progress. */ }
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    if(!ready)throw new Error('SearXNG startup or managed engine registration failed; inspect this project container logs');
    console.log('SearXNG ready: '+store.sources.recipesView().map(d=>d.engineName).join(', ')+' (sources '+version+')');
  }
} finally {store.close();}
