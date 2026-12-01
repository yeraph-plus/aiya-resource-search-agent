import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {engineSettings,mergeSettings} from '../src/searxng-settings.ts';
const definitions=JSON.parse(await readFile(new URL('../sources/searxng-engines.json',import.meta.url),'utf8')).engines;
const sources=JSON.parse(await readFile(new URL('../sources/registry.json',import.meta.url),'utf8')).sources;
test('managed SearXNG recipes preserve private settings and are idempotent',()=>{
 const privateSettings='server:\n  secret_key: fixture-secret\noutgoing:\n  proxies: fixture-proxy\n';
 const block=engineSettings(definitions,sources),merged=mergeSettings(privateSettings,block);
 assert.ok(merged.startsWith(privateSettings));assert.equal(mergeSettings(merged,block),merged);
 const configs=merged.split('\n').filter(l=>l.startsWith('  - ')).map(l=>JSON.parse(l.slice(4)));
 assert.deepEqual(configs.map(c=>c.name),definitions.map((d:any)=>d.name));assert.ok(configs.every((c:any)=>c.engine==='xpath'&&!('sourceId'in c)));
});
test('recipe updates replace only the managed section',()=>{
 const first=engineSettings(definitions,sources),next=engineSettings(definitions.slice(0,1),sources);
 const merged=mergeSettings('before: true\n'+first+'\nafter: true\n',next);
 assert.equal(merged,'before: true\n'+next+'\nafter: true\n');assert.ok(!merged.includes('aiyaghxi'));
});
test('existing unmanaged or malformed engine configuration is never overwritten',()=>{
 const block=engineSettings(definitions,sources);
 assert.throws(()=>mergeSettings('engines:\n  - name: existing\n',block));
 assert.throws(()=>mergeSettings('# BEGIN RESOURCE-SEARCH-AGENT ENGINES',block));
});
test('custom recipes cannot change adapter code or leave the registered source origin',()=>{
 for(const change of [{engine:'arbitrary_python'},{search_url:'https://evil.example/?s={query}'},{search_url:'http://www.423down.com/?s={query}'},{search_url:'https://www.423down.com/?s=no-placeholder'},{headers:{authorization:'unapproved'}},{paging:true}])assert.throws(()=>engineSettings([{...definitions[0],...change}],sources));
 assert.throws(()=>engineSettings([definitions[0],definitions[0]],sources));
});
