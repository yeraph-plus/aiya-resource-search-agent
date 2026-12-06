import type { PilotSource } from './agent.ts';
const start='# BEGIN RESOURCE-SEARCH-AGENT ENGINES',end='# END RESOURCE-SEARCH-AGENT ENGINES';
export function engineSettings(definitions: any[], sources: PilotSource[]) {
  if (!Array.isArray(definitions) || new Set(definitions.map(d=>d.name)).size!==definitions.length) throw new Error('duplicate or invalid engines');
  const allowed=new Set(['sourceId','name','shortcut','engine','categories','search_url','results_xpath','url_xpath','title_xpath','content_xpath','paging','disabled','timeout']);
  const engines=definitions.map(d=>{
    const source=sources.find(s=>s.id===d.sourceId);
    if (!/^[a-z][a-z0-9]{2,20}$/.test(d.shortcut) || definitions.filter(x=>x.shortcut===d.shortcut).length!==1) throw new Error('invalid or duplicate shortcut');
    if (!source || !/^[a-z][a-z0-9-]{0,40}$/.test(d.name) || d.name!==source.engine || d.engine!=='xpath' || Object.keys(d).some(k=>!allowed.has(k)) || d.paging!==false || d.disabled!==false || (d.timeout!==5 && d.timeout!==10) || JSON.stringify(d.categories)!=='["general"]') throw new Error('invalid managed engine');
    for(const key of ['search_url','results_xpath','url_xpath','title_xpath','content_xpath']) if(typeof d[key]!=='string'||!d[key]||d[key].length>500)throw new Error('invalid engine selector');
    const url=new URL(d.search_url.replace('{query}','probe'));
    if ((d.search_url.match(/\{query\}/g)??[]).length!==1 || url.protocol!=='https:' || url.username || url.password || url.port) throw new Error('invalid engine url');
    // timeout 10 marks a relayed search_url (docs/22): the visible host is the worker, the origin sits in the /proxy path.
    const relayed = d.timeout===10;
    if (relayed) {
      if (!/^\/proxy\/[0-9a-f]{24}\/[A-Za-z0-9_-]+/.test(url.pathname) || url.protocol!=='https:' || url.username || url.password || url.port) throw new Error('invalid relayed engine url');
      if (!process.env.CF_PROXY_HOST || url.hostname!==process.env.CF_PROXY_HOST.replace(/^https?:\/\//,'')) throw new Error('relayed host does not match CF_PROXY_HOST');
      const seg=url.pathname.split('/')[3], originHost=Buffer.from(seg.replace(/-/g,'+').replace(/_/g,'/'), 'base64').toString();
      if (!source.allowedHosts.includes(originHost)) throw new Error('engine origin outside source');
    } else {
      if (!source.allowedHosts.includes(url.hostname)) throw new Error('engine origin outside source');
    }
    const {sourceId,...config}=d;
    return '  - '+JSON.stringify(config);
  });
  return start+'\nengines:\n'+engines.join('\n')+'\n'+end;
}
export function mergeSettings(current: string, managed: string) {
  const a=current.indexOf(start),b=current.indexOf(end);
  if (a>=0 || b>=0) {
    if (a<0 || b<a || current.indexOf(start,a+1)>=0 || current.indexOf(end,b+1)>=0) throw new Error('invalid managed settings markers');
    return current.slice(0,a)+managed+current.slice(b+end.length);
  }
  if (/^engines\s*:/m.test(current)) throw new Error('unmanaged engines section exists; refusing to replace it');
  return current.trimEnd()+'\n\n'+managed+'\n';
}
