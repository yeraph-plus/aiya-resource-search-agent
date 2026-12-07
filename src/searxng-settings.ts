import type { PilotSource } from './agent.ts';
const start='# BEGIN RESOURCE-SEARCH-AGENT ENGINES',end='# END RESOURCE-SEARCH-AGENT ENGINES';
const URL_ATTRS=['search_url','base_url','search_api','api_url'];
export function engineSettings(definitions: any[], sources: PilotSource[], proxyHost?: string, builtinRelay?: Record<string,{attr:string;url:string}>) {
  if (!Array.isArray(definitions) || new Set(definitions.map(d=>d.name)).size!==definitions.length) throw new Error('duplicate or invalid engines');
  const allowed=new Set(['sourceId','name','shortcut','engine','categories','search_url','results_xpath','url_xpath','title_xpath','content_xpath','paging','disabled','timeout','proxies']);
  // httpx-style per-engine proxy mounts (SearXNG native engine attribute); only relayed entries may carry one.
  const validProxies=(p:any)=>!!p && typeof p==='object' && !Array.isArray(p) && Object.entries(p).every(([k,v])=>typeof k==='string'&&k.length<=16&&Array.isArray(v)&&v.length===1&&typeof v[0]==='string'&&(()=>{try{return new URL(v[0]).protocol==='http:'||new URL(v[0]).protocol==='https:'}catch{return false}})());
  const engines=definitions.map(d=>{
    const source=sources.find(s=>s.id===d.sourceId);
    if (!source) throw new Error('invalid managed engine');
    if (d.engine===undefined) {
      // Builtin relay override: a same-name entry SearXNG merges into the stock engine config.
      const relay=builtinRelay?.[d.name];
      const urlAttrs=Object.keys(d).filter(k=>URL_ATTRS.includes(k));
      if (!relay || urlAttrs.length!==1 || urlAttrs[0]!==relay.attr || Object.keys(d).some(k=>!['sourceId','name','timeout','disabled',relay.attr,'proxies'].includes(k)) || d.name!==source.engine || d.timeout!==10 || d.disabled!==false) throw new Error('invalid builtin relay override');
      if (d.proxies!==undefined && !validProxies(d.proxies)) throw new Error('invalid engine proxies');
      const url=new URL(d[relay.attr]);
      if (!/^\/proxy\/[0-9a-f]{24}\/[A-Za-z0-9_-]+/.test(url.pathname) || url.protocol!=='https:' || url.username || url.password || url.port || url.hostname!==proxyHost) throw new Error('invalid relayed engine url');
      const originHost=Buffer.from(url.pathname.split('/')[3].replace(/-/g,'+').replace(/_/g,'/'),'base64').toString();
      if (originHost!==new URL(relay.url).hostname) throw new Error('builtin relay origin mismatch');
      const {sourceId,...config}=d;
      return '  - '+JSON.stringify(config);
    }
    if (!/^[a-z][a-z0-9]{2,20}$/.test(d.shortcut) || definitions.filter(x=>x.shortcut===d.shortcut).length!==1) throw new Error('invalid or duplicate shortcut');
    if (!/^[a-z][a-z0-9-]{0,40}$/.test(d.name) || d.name!==source.engine || d.engine!=='xpath' || Object.keys(d).some(k=>!allowed.has(k)) || d.paging!==false || d.disabled!==false || (d.timeout!==5 && d.timeout!==10) || JSON.stringify(d.categories)!=='["general"]') throw new Error('invalid managed engine');
    for(const key of ['search_url','results_xpath','url_xpath','title_xpath','content_xpath']) if(typeof d[key]!=='string'||!d[key]||d[key].length>500)throw new Error('invalid engine selector');
    const url=new URL(d.search_url.replace('{query}','probe'));
    if ((d.search_url.match(/\{query\}/g)??[]).length!==1 || url.protocol!=='https:' || url.username || url.password || url.port) throw new Error('invalid engine url');
    // timeout 10 marks a relayed search_url (docs/22): the visible host is the worker, the origin sits in the /proxy path.
    const relayed = d.timeout===10;
    if (d.proxies!==undefined && (!relayed || !validProxies(d.proxies))) throw new Error('invalid engine proxies');
    if (relayed) {
      if (!/^\/proxy\/[0-9a-f]{24}\/[A-Za-z0-9_-]+/.test(url.pathname) || url.protocol!=='https:' || url.username || url.password || url.port) throw new Error('invalid relayed engine url');
      if (!proxyHost || url.hostname!==proxyHost) throw new Error('relayed host does not match the configured Worker relay');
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
