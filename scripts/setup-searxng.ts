import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { engineSettings, mergeSettings } from '../src/searxng-settings.ts';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const settings=new URL('../docker/searxng/settings.yml',import.meta.url);
try{await readFile(settings);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;const template=await readFile(new URL('../docker/searxng/settings.example.yml',import.meta.url),'utf8');await writeFile(settings,template.replace('REPLACE_WITH_RANDOM_SECRET',randomBytes(32).toString('hex')),{flag:'wx'});}
if((await readFile(settings,'utf8')).includes('REPLACE_WITH_RANDOM_SECRET'))throw new Error('replace the SearXNG placeholder secret before starting');
const definitions=JSON.parse(await readFile(new URL('../sources/searxng-engines.json',import.meta.url),'utf8')).engines;
const sources=JSON.parse(await readFile(new URL('../sources/registry.json',import.meta.url),'utf8')).sources;
const previous=await readFile(settings,'utf8'), next=mergeSettings(previous,engineSettings(definitions,sources));
const changed=previous!==next;
if(changed)await writeFile(settings,next);
const r=spawnSync('docker',['compose','-f','compose.searxng.yml','up','-d',...(changed?['--force-recreate']:[]),'searxng'],{cwd:root,stdio:'inherit'});if(r.status!==0)process.exitCode=r.status??1;
else {
  const deadline=Date.now()+20000;let ready=false;
  while(Date.now()<deadline) {
    try {const reply=await fetch('http://127.0.0.1:8797/config',{signal:AbortSignal.timeout(1000)});const body:any=await reply.json();if(reply.ok&&definitions.every((d:any)=>body.engines?.some((e:any)=>e.name===d.name))){ready=true;break;}}catch { /* Local startup may still be in progress. */ }
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  if(!ready)throw new Error('SearXNG startup or managed engine registration failed; inspect this project container logs');
  console.log('SearXNG ready: '+definitions.map((d:any)=>d.name).join(', '));
}
