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
test('relayed entries may carry a per-engine proxy mount; direct entries may not',()=>{
 const relay={sourceId:'x',name:'aiyabtsj6',shortcut:'rsabtsj6',engine:'xpath',categories:['general'],search_url:'https://rsa-edge.yeraphplus.workers.dev/proxy/076fa2c347f31cf1393e33c1/d3d3LmJ0c2o2LmNvbQ/?s={query}',results_xpath:'//a',url_xpath:'./@href',title_xpath:'.',content_xpath:'.',paging:false,disabled:false,timeout:10,proxies:{'all://':['http://host.docker.internal:10808']}};
 const src={id:'x',engine:'aiyabtsj6',allowedHosts:['btsj6.com','www.btsj6.com']};
 assert.doesNotThrow(()=>engineSettings([relay],[src as any],'rsa-edge.yeraphplus.workers.dev'));
 assert.throws(()=>engineSettings([{...relay,proxies:{'all://':['ftp://x']}}],[src as any],'rsa-edge.yeraphplus.workers.dev'));
 assert.throws(()=>engineSettings([{...relay,timeout:5,search_url:'https://www.btsj6.com/?s={query}'}],[src as any]));
 const builtin={sourceId:'x',name:'github',disabled:false,timeout:10,search_url:'https://rsa-edge.yeraphplus.workers.dev/proxy/4be5550a0358f2e6ba9f79c4/YXBpLmdpdGh1Yi5jb20/search/repositories?sort=stars&order=desc&{query}',proxies:{'all://':['http://host.docker.internal:10808']}};
 const gh={id:'x',engine:'github',allowedHosts:['api.github.com']};
 assert.doesNotThrow(()=>engineSettings([builtin],[gh as any],'rsa-edge.yeraphplus.workers.dev',{github:{attr:'search_url',url:'https://api.github.com/search/repositories?sort=stars&order=desc&{query}'}}));
 assert.throws(()=>engineSettings([{...builtin,proxies:{bad:[1]}}],[gh as any],'rsa-edge.yeraphplus.workers.dev',{github:{attr:'search_url',url:'https://api.github.com/search/repositories?sort=stars&order=desc&{query}'}}));
});
test('proxiedSearchUrl keeps the {query} placeholder in the path and the trailing ?/slash semantics',async()=>{
 const {proxiedSearchUrl}=await import('../src/recipes.ts');
 const p={host:'edge.yeraph.com',key:'k'.repeat(32)};
 const crypto=await import('node:crypto');
 const sig=(name:string)=>crypto.createHmac('sha256','k'.repeat(32)).update(name).digest('hex').slice(0,24);
 const b64=(name:string)=>Buffer.from(name).toString('base64url');
 assert.equal(proxiedSearchUrl('https://www.btbtla.com/search/{query}',p),`https://edge.yeraph.com/proxy/${sig('www.btbtla.com')}/${b64('www.btbtla.com')}/search/{query}`);
 assert.equal(proxiedSearchUrl('https://api.npms.io/v2/search?',p).endsWith('/v2/search?'),true);
 assert.equal(proxiedSearchUrl('https://gitlab.com',p),`https://edge.yeraph.com/proxy/${sig('gitlab.com')}/${b64('gitlab.com')}`);
});
