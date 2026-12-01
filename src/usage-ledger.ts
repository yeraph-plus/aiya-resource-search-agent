import { readdir, readFile } from 'node:fs/promises';
export function sumLocalUsage(reports: any[], day: string, model: string) {
  let used=0, conservativeCalls=0, unboundedCalls=0;
  for (const r of reports) {
    if (!r.recordedAt?.startsWith(day) || r.provider!=='cloudflare' || r.model!==model) continue;
    if (r.kind==='live_model_batch' && Number.isFinite(r.additionalNeurons) && r.additionalNeurons>=0) {used+=r.additionalNeurons;continue;}
    const calls=r.calls??r.results?.flatMap((x: any) => x.calls??[])??[];
    for (const c of calls) {
      if (Number.isFinite(c.usage?.neurons) && c.usage.neurons>=0) used+=c.usage.neurons;
      else if (Number.isFinite(c.neuronReserveUpperBound) && c.neuronReserveUpperBound>0) {used+=c.neuronReserveUpperBound;conservativeCalls++;}
      else unboundedCalls++;
    }
  }
  return {used,conservativeCalls,unboundedCalls};
}
export async function readLocalUsage(dir: URL, day: string, model: string) {
  let names: string[]=[];
  try {names=await readdir(dir);} catch (e) {if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;}
  const reports=[];
  for (const name of names.filter(n => n.endsWith('.json'))) reports.push(JSON.parse(await readFile(new URL(name,dir),'utf8')));
  return sumLocalUsage(reports,day,model);
}
