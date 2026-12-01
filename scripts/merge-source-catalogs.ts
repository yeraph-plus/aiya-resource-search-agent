import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { mergeCatalog, catalogUrl } from '../src/catalog.ts';
import type { CatalogRecord, CatalogKind } from '../src/catalog.ts';
const root=new URL('../',import.meta.url),workspace=new URL('../../',import.meta.url);
const inputs:{catalog:string;file:string;sha256:string;records:number;role:string}[]=[],records:CatalogRecord[]=[];
async function input(catalog:string,file:string,role='catalog'){
  const bytes=await readFile(new URL(file,workspace));
  const descriptor={catalog,file,sha256:createHash('sha256').update(bytes).digest('hex'),records:0,role};inputs.push(descriptor);
  return {data:JSON.parse(bytes.toString('utf8')),descriptor};
}
const pick=(object:any,keys:string[])=>Object.fromEntries(keys.filter(key=>Object.hasOwn(object,key)).map(key=>[key,object[key]]));
function add(catalog:string,file:string,index:number,source:any,urls:string[],kind:CatalogKind,legacy:Record<string,any>,hostAliases:string[]=[],current?:CatalogRecord['current']){
  records.push({catalog,file,pointer:'/sources/'+index,originalId:source.id??'user-'+index,name:source.name,urls:urls.map(catalogUrl),hostAliases,kind,legacy,...(current?{current}:{})});
}
const publisherFile='publisher/skills/_shared/sources/catalog.json',publisher=await input('publisher',publisherFile);
publisher.descriptor.records=publisher.data.sources.length;
publisher.data.sources.forEach((s:any,i:number)=>add('publisher',publisherFile,i,s,[s.baseUrl],'site',pick(s,['enabled','roles','tier','tierNote','provides','access','egress','gate','idScheme','useFor','doNotUseFor','retrieval','abstract','enableAfter','blockedBy','searchVia','searchAlias','searchDomains','searchVerifiedAt','searchUnverified','searchNote'])));
const workerFile='resource-chat-for-worker/sources.json',worker=await input('worker',workerFile);
worker.descriptor.records=worker.data.sources.length;
worker.data.sources.forEach((s:any,i:number)=>add('worker',workerFile,i,s,[s.homepage??'https://'+s.domain],'site',pick(s,['enabled','kind','handler','categories','grade','adult','verifiedAt','note','label','promote']),s.aliases??[]));
const qualityFile='search-agent-probe/registry/quality.json',quality=await input('probe-quality',qualityFile,'historical_rating');
quality.descriptor.records=Object.keys(quality.data.sources).length;
const probeFiles=(await readdir(new URL('search-agent-probe/registry/sources/',workspace))).filter(f=>f.endsWith('.json')).sort();
for(const file of probeFiles){
  const path='search-agent-probe/registry/sources/'+file,probe=await input('probe',path),s=probe.data;probe.descriptor.records=1;
  const legacy=pick(s,['enabled','access','biz','deliver','program','entities','trust','weight','licensing','notes','role','kind','category','capabilities','adapter']);
  if(quality.data.sources[s.id])legacy.quality=quality.data.sources[s.id];
  if(s.proxy?.domains)legacy.proxyTargetDomains=s.proxy.domains;
  add('probe',path,0,s,[s.base_url],s.id==='prowlarr'?'local_service':s.id==='netdisk'?'search_aggregate':'site',legacy);
  records.at(-1)!.pointer='';
}
const userFile='resource-chat-for-worker/observations/user-list-2026-11-14.json',user=await input('worker-user-list',userFile);
user.descriptor.records=user.data.length;
user.data.forEach((s:any,i:number)=>{add('worker-user-list',userFile,i,s,s.urls,'site',{});records.at(-1)!.pointer='/'+i;});
const collectionFile='resource-chat-for-worker/scripts/zhuiju-resources.json',collection=await input('worker-collection',collectionFile);
collection.descriptor.records=collection.data.resources.length;
collection.data.resources.forEach((s:any,i:number)=>{
  const url=new URL(s.url);
  const kind:CatalogKind=url.hostname==='github.com'&&url.pathname.split('/').filter(Boolean).length>=2?'project':['tvbox_config','subscription'].includes(s.category)?'feed':['video_app','player','open_source'].includes(s.category)?'tool_page':'site';
  add('worker-collection',collectionFile,i,s,[s.url],kind,pick(s,['category','tags','summary','access','scores','risks','verification','platforms','featured','featured_order']));
  records.at(-1)!.pointer='/resources/'+i;
});
const currentFile='resource-search-agent/sources/registry.json',current=await input('current',currentFile,'current_integration');
current.descriptor.records=current.data.sources.length;
const homepages:Record<string,string>={nyaa:'https://nyaa.si/',steam:'https://store.steampowered.com/',mwmbl:'https://mwmbl.org/',down423:'https://www.423down.com/',ghxi:'https://www.ghxi.com/'};
current.data.sources.forEach((s:any,i:number)=>{
  if(!homepages[s.id])throw new Error('add a reviewed homepage for current source '+s.id);
  add('current',currentFile,i,s,[homepages[s.id]],'site',pick(s,['mediaTypes','tasks','resourceKinds','deliveries','role']),s.allowedHosts,{sourceId:s.id,enabled:s.enabled,priority:s.priority,verifiedOn:s.verifiedOn});
});
const {entries,idCollisions}=mergeCatalog(records);
const qualityIds=Object.keys(quality.data.sources).filter(id=>!records.some(r=>r.catalog==='probe'&&r.originalId===id));
if(qualityIds.length)throw new Error('historical quality records without a source');
const groups=Object.fromEntries([...new Set(entries.map(e=>e.kind))].sort().map(kind=>[kind,entries.filter(e=>e.kind===kind).length]));
const report={version:1,recordedOn:'2026-11-30',timezone:'Asia/Shanghai',purpose:'Merged source inventory; only registry.json controls live selection. No old configuration or score is executed.',mergePolicy:{siteIdentity:'same hostname ignoring www, or explicit Worker aliases / multi-URL user list; no match by name alone',subdomains:'kept distinct unless explicitly aliased',projects:'GitHub repositories keyed by owner/repo; never collapsed into the GitHub platform',endpoints:'feed and tool-page paths kept separate',urlPolicy:'HTTP(S) only; credentials rejected; query and fragments removed',ratings:'historical, not comparable and not used for current ordering',activation:'no automatic activation'},summary:{inputCatalogRecords:records.length,primaryLegacyRecords:publisher.descriptor.records+worker.descriptor.records+probeFiles.length,supplementalRecords:user.descriptor.records+collection.descriptor.records,currentRecords:current.descriptor.records,entries:entries.length,collapsedRecords:records.length-entries.length,kinds:groups,enabledCurrent:entries.filter(e=>e.integration.enabled).length,entriesWithConflicts:entries.filter(e=>e.conflicts.length).length,historicalQualityRecords:quality.descriptor.records},inputs,legacyRatingSystems:{publisher:{tier:publisher.data.schema.tier,retrieval:publisher.data.schema.retrieval,scope:'historical category grade/order; not current priority'},worker:{scope:'original grade and category values; no conversion to current priority'},probeQuality:pick(quality.data._doc,['scale','items','anchors','weights','formula','trust_rule']),probeSource:{scope:'trust/weight preserved separately from the quality table; not current ranking'},workerCollection:{scope:'original more/speed/clean/stable/ease scores and verification metadata; not independently revalidated here'}},idCollisions,entries};
await writeFile(new URL('sources/catalog.json',root),JSON.stringify(report,null,2)+'\n');
const cell=(s:unknown)=>String(s??'').replaceAll('|','／').replace(/[\r\n]/g,' ');
const kinds:Record<string,string>={site:'站点',project:'软件项目',tool_page:'工具／介绍页',feed:'订阅／配置接口',local_service:'本机服务',search_aggregate:'跨站搜索配置'};
const lines=['# 合并源站目录','','生成日期：2026-11-30，Asia/Shanghai。由 npm run sources:merge 从本机旧清单生成；机器数据在 [catalog.json](catalog.json)。此表不参与运行时选源。','','原三份主清单 '+report.summary.primaryLegacyRecords+' 条，补充收藏 '+report.summary.supplementalRecords+' 条，当前集成 '+report.summary.currentRecords+' 条；共 '+records.length+' 条记录，合并为 '+entries.length+' 个条目，其中站点 '+(groups.site??0)+' 个。当前启用仍为 '+report.summary.enabledCurrent+' 个。','','同域名仅去除 www 差异；其他域名仅在旧表显式列为别名或同一行多地址时合并。不同子域、GitHub 不同仓库、共享介绍平台的不同页面不会仅凭名称合并。所有旧评分均为历史资料；本次没有联网复测。','','| ID | 名称 | 类型 | 域名／位置 | 当前启用 | 旧清单出处 | 历史评分 |','| --- | --- | --- | --- | --- | --- | --- |'];
for(const entry of entries){const origins=[...new Set(entry.provenance.map(p=>p.catalog))].join('、');const ratings=[...new Set(entry.provenance.flatMap(p=>[...(p.legacy.retrieval?['publisher档位']:[]),...(p.legacy.grade!=null?['worker档位']:[]),...(p.legacy.quality?['probe质量']:[]),...(p.legacy.trust!=null?['probe权重']:[]),...(p.legacy.scores?['收藏评分']:[])]))].join('、')||'—';lines.push('| '+[entry.id,entry.name,kinds[entry.kind],entry.kind==='site'?entry.hosts.join('、'):entry.urls[0],entry.integration.enabled?'是':'否',origins,ratings].map(cell).join(' | ')+' |');}
lines.push('','## 需保留的差异','','不同旧清单的名称和 enabled 状态保存在每条 conflicts／provenance；名称差异包含正常别名，不代表站点故障。不同评分体系不换算为统一分数。旧 ID 碰撞：','');
for(const collision of idCollisions)lines.push('- '+collision.originalId+' → '+collision.catalogIds.join('、')+'；按身份分别保留。');
lines.push('','SKILLS_ME 是旧文章与导出数据，没有独立的源站注册表；本批不把文章中的全部外链转换为源站。搜索引擎执行通道、运维配置、探针输出和凭据不作为源站清单导入。','','输入文件指纹和记录数见 catalog.json 的 inputs。生成过程只读旧项目；应用只读取 registry.json，未登记为当前集成的条目保持未启用。','');
await writeFile(new URL('sources/CATALOG.md',root),lines.join('\n'));
console.log(JSON.stringify({catalog:'sources/catalog.json',readable:'sources/CATALOG.md',...report.summary,idCollisions:idCollisions.length,externalCalls:0}));
