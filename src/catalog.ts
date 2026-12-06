import { createHash } from 'node:crypto';
export type CatalogKind = 'site' | 'project' | 'tool_page' | 'feed' | 'local_service' | 'search_aggregate';
export type CatalogRecord = {catalog:string; file:string; pointer:string; originalId:string; name:string; urls:string[]; hostAliases:string[]; kind:CatalogKind; legacy:Record<string,any>; current?:{sourceId:string; enabled:boolean; priority:number; verifiedOn:string}};
export function catalogUrl(raw: string): string {
  const url=new URL(raw);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('catalog URL must be an HTTP address without credentials');
  // Homepages and public endpoints do not need referral, invitation or fragment parameters.
  url.search='';url.hash='';return url.href;
}
export function catalogHost(raw: string): string {
  return new URL(raw.includes('://')?raw:'https://'+raw).hostname.toLowerCase().replace(/^www\./,'').replace(/\.$/,'');
}
const ordered=(values:string[])=>[...new Set(values)].sort();
const originOrder=['current','publisher','worker','probe','worker-collection','worker-user-list'];
const compare=(a:CatalogRecord,b:CatalogRecord)=>originOrder.indexOf(a.catalog)-originOrder.indexOf(b.catalog)||a.file.localeCompare(b.file,'en')||a.pointer.localeCompare(b.pointer,'en');
function identity(record:CatalogRecord) {
  const url=new URL(catalogUrl(record.urls[0]));
  if(record.kind==='site')return 'site:'+catalogHost(url.href);
  if(record.kind==='project')return 'project:'+catalogHost(url.href)+url.pathname.replace(/\/$/,'').toLowerCase();
  if(['local_service','search_aggregate'].includes(record.kind))return record.kind+':'+record.originalId;
  return record.kind+':'+catalogHost(url.href)+(url.port?':'+url.port:'')+url.pathname.replace(/\/$/,'');
}
function hints(records:CatalogRecord[]) {
  const labels=ordered(records.flatMap(r=>[...(r.legacy.categories??[]),...(r.legacy.entities??[]),...(r.legacy.retrieval?.categories??[]),...(r.legacy.mediaTypes??[]),...(r.legacy.category?(Array.isArray(r.legacy.category)?r.legacy.category:[r.legacy.category]):[])]));
  const map:Record<string,string[]>={anime:['anime'],movie:['film'],tv:['series'],'film-tv':['film','series'],film:['film'],series:['series'],game:['game'],manga:['comic'],comic:['comic'],novel:['book'],book:['book'],music:['audio'],audio:['audio'],photograph:['gallery'],gallery:['gallery'],software:['software'],doujin:['doujin'],iptv:['live'],live:['live']};
  // Delivery-form hints: a magnet/torrent lead offers magnet links, an online-video lead offers playback, and so on.
  const formMap:Record<string,string[]>={magnet:['magnet'],magnet_search:['magnet'],torrent:['magnet'],online_video:['play'],cloud_search:['netdisk'],download:['netdisk'],subtitles:['subtitle'],subtitle:['subtitle'],buy:['store']};
  const forms=ordered(labels.flatMap(l=>formMap[l]??[]));
  return {status:'imported_hints_only',mediaTypes:ordered(labels.flatMap(l=>map[l]??[])),forms:forms.length?forms:['info'],labels,unmappedLabels:labels.filter(l=>!map[l]&&!formMap[l]),roles:ordered(records.flatMap(r=>[...(r.legacy.roles??[]),...(r.legacy.kind?[r.legacy.kind]:[]),...(r.legacy.role?[r.legacy.role]:[]),...(r.legacy.biz?[r.legacy.biz]:[])]))};
}
export function mergeCatalog(records:CatalogRecord[]) {
  const parent=new Map<string,string>();
  const find=(key:string):string=>{const value=parent.get(key);if(!value){parent.set(key,key);return key;}if(value===key)return key;const root=find(value);parent.set(key,root);return root;};
  const join=(a:string,b:string)=>{const x=find(a),y=find(b);if(x!==y)parent.set(y,x);};
  const provenanceKeys=new Set<string>();
  for(const record of records){
    const provenanceKey=record.catalog+':'+record.file+':'+record.pointer;
    if(provenanceKeys.has(provenanceKey)||!record.originalId||!record.name||!record.urls.length)throw new Error('duplicate or incomplete catalog record');
    provenanceKeys.add(provenanceKey);
    const key=identity(record);find(key);
    record.urls.forEach(catalogUrl);
    if(record.kind==='site')for(const host of [...record.urls.map(catalogHost),...record.hostAliases.map(catalogHost)])join(key,'site:'+host);
  }
  const grouped=new Map<string,CatalogRecord[]>();
  for(const record of records){const key=find(identity(record));const group=grouped.get(key)??[];group.push(record);grouped.set(key,group);}
  const groups=[...grouped.values()].map(group=>group.sort(compare));
  // Assign current source IDs first, so old ID collisions cannot displace live references.
  groups.sort((a,b)=>compare(a[0],b[0])||identity(a[0]).localeCompare(identity(b[0]),'en'));
  const used=new Set<string>();
  const entries=groups.map(group=>{
    const current=group.filter(r=>r.current).map(r=>r.current!);
    if(current.length>1)throw new Error('multiple current sources map to one catalog identity');
    const preferred=group[0],key=identity(preferred);
    const override:Record<string,string>={'site:x.com':'x','site:bgm.tv':'bangumi'};
    const proposed=(current[0]?.sourceId??override[key]??preferred.originalId).toLowerCase().replace(/[^a-z0-9-]/g,'-');
    let id=proposed;if(used.has(id))id=proposed+'-'+preferred.kind;
    if(used.has(id))id+='-'+createHash('sha256').update(key).digest('hex').slice(0,8);
    if(used.has(id))throw new Error('unresolved catalog ID collision');used.add(id);
    const conflicts:{field:string; values:unknown[]; resolution:string}[]=[];
    const names=ordered(group.map(r=>r.name));
    if(names.length>1)conflicts.push({field:'name',values:names,resolution:'all names retained; preferred display label does not establish an official name'});
    const enabled=[...new Set(group.filter(r=>typeof r.legacy.enabled==='boolean').map(r=>r.legacy.enabled))];
    if(enabled.length>1)conflicts.push({field:'legacy.enabled',values:enabled,resolution:'historical states retained; current integration is separate'});
    return {id,name:preferred.name,kind:preferred.kind,identityKey:key,hosts:ordered(group.flatMap(r=>[...r.urls.map(catalogHost),...r.hostAliases.map(catalogHost)])),urls:ordered(group.flatMap(r=>r.urls.map(catalogUrl))),aliases:{ids:ordered(group.map(r=>r.originalId)),names},tagHints:hints(group),integration:current[0]??{sourceId:null,enabled:false,priority:null,verifiedOn:null},validation:current.length?'existing_pilot_only':'not_revalidated',conflicts,provenance:group.map(r=>({catalog:r.catalog,file:r.file,pointer:r.pointer,originalId:r.originalId,name:r.name,urls:r.urls.map(catalogUrl),hostAliases:ordered(r.hostAliases.map(catalogHost)),legacy:r.legacy}))};
  }).sort((a,b)=>a.id.localeCompare(b.id,'en'));
  const oldIds=new Map<string,Set<string>>();
  for(const entry of entries)for(const id of entry.aliases.ids){const targets=oldIds.get(id)??new Set<string>();targets.add(entry.id);oldIds.set(id,targets);}
  const idCollisions=[...oldIds].filter(([,targets])=>targets.size>1).map(([originalId,targets])=>({originalId,catalogIds:[...targets].sort(),resolution:'different identities kept; old IDs require their catalog namespace'})).sort((a,b)=>a.originalId.localeCompare(b.originalId,'en'));
  return {entries,idCollisions};
}
