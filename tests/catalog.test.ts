import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCatalog, catalogUrl } from '../src/catalog.ts';
import type { CatalogRecord } from '../src/catalog.ts';
const row=(catalog:string,id:string,url:string,extra:Partial<CatalogRecord>={}):CatalogRecord=>({catalog,file:catalog+'.json',pointer:'/sources/'+id,originalId:id,name:id,urls:[url],hostAliases:[],kind:'site',legacy:{},...extra});
test('catalog merges explicit host aliases transitively but keeps names and subdomains distinct',()=>{
  const rows=[row('worker','service','https://www.example.test',{hostAliases:['mirror.test']}),row('publisher','other-id','https://mirror.test',{name:'old label'}),row('worker-user-list','manual','https://last.test',{urls:['https://last.test','https://mirror.test']}),row('publisher','same-label','https://unrelated.test',{name:'old label'}),row('probe','subdomain','https://app.example.test')];
  const result=mergeCatalog(rows);assert.equal(result.entries.length,3);
  const merged=result.entries.find(e=>e.hosts.includes('mirror.test'))!;
  assert.equal(merged.provenance.length,3);assert.deepEqual(merged.hosts,['example.test','last.test','mirror.test']);
  assert.ok(merged.aliases.ids.includes('service'));assert.ok(merged.aliases.ids.includes('other-id'));
  assert.equal(result.entries.reduce((n,e)=>n+e.provenance.length,0),rows.length);
});
test('shared platforms preserve repositories, tool pages, feed paths and ports',()=>{
  const result=mergeCatalog([row('publisher','github','https://github.com'),row('worker-collection','project-a','https://github.com/owner/A/',{kind:'project'}),row('worker-collection','same-project','https://github.com/OWNER/a',{kind:'project'}),row('worker-collection','project-b','https://github.com/owner/B',{kind:'project'}),row('worker-collection','intro-a','https://pages.example.test/p/1',{kind:'tool_page'}),row('worker-collection','intro-b','https://pages.example.test/p/2',{kind:'tool_page'}),row('worker-collection','feed-a','http://feed.example.test:5188/config',{kind:'feed'}),row('worker-collection','feed-b','http://feed.example.test:8080/config',{kind:'feed'})]);
  assert.equal(result.entries.length,7);assert.equal(result.entries.filter(e=>e.kind==='project').length,2);
  assert.equal(result.entries.find(e=>e.aliases.ids.includes('project-a'))!.provenance.length,2);
});
test('legacy ratings and disabled states remain historical and cannot enable a source',()=>{
  const rows=[row('publisher','legacy','https://example.test',{legacy:{enabled:true,retrieval:{grade:1,order:{anime:1},categories:['anime']}}}),row('probe','other','https://www.example.test',{legacy:{enabled:false,trust:0.9,weight:2,quality:{ads:2},entities:['movie'],category:['download','pt']}})];
  const [merged]=mergeCatalog(rows).entries;
  assert.equal(merged.integration.enabled,false);assert.equal(merged.integration.priority,null);
  assert.ok(merged.conflicts.some(c=>c.field==='legacy.enabled'));
  assert.equal(merged.provenance.find(p=>p.catalog==='probe')!.legacy.quality.ads,2);
  assert.deepEqual(merged.tagHints.mediaTypes,['anime','film']);assert.ok(merged.tagHints.labels.every(label=>typeof label==='string'));
  const live=mergeCatalog([...rows,row('current','active','https://example.test',{current:{sourceId:'active',enabled:true,priority:10,verifiedOn:'2026-11-30'}})]).entries[0];
  assert.equal(live.id,'active');assert.equal(live.integration.priority,10);assert.equal(live.integration.enabled,true);
});
test('ID collisions preserve separate identities with reproducible namespaced provenance',()=>{
  const rows=[row('worker','pansou','https://pansou.example.test'),row('worker-collection','pansou','https://github.com/owner/pansou',{kind:'project'})];
  const normal=mergeCatalog(rows),reverse=mergeCatalog([...rows].reverse());
  assert.deepEqual(normal,reverse);assert.deepEqual(normal.entries.map(e=>e.id),['pansou','pansou-project']);assert.equal(normal.idCollisions.length,1);
  assert.throws(()=>mergeCatalog([rows[0],rows[0]]),/duplicate/);
});
test('catalog addresses reject embedded credentials and strip referral parameters',()=>{
  assert.equal(catalogUrl('https://example.test/search?code=invite&r=referral#top'),'https://example.test/search');
  assert.throws(()=>catalogUrl('https://user:password@example.test/'),/credentials/);
  assert.throws(()=>catalogUrl('file:///etc/passwd'));
});
