import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateRatings, sourceQuality, rankCandidates, DIMENSIONS } from '../src/ranking.ts';
import type { RatingBook, RatingProfile } from '../src/ranking.ts';
import { selectSources } from '../src/core.ts';
import type { Source, Intent } from '../src/contracts.ts';
const baseline=JSON.parse(await readFile(new URL('../sources/ratings.json',import.meta.url),'utf8'));
const onDay='2026-11-30';
function profile(value:number|null,extra:Partial<RatingProfile>={}):RatingProfile{return {reviewedOn:value===null?null:onDay,reviewer:value===null?null:'fixture',basis:value===null?'unrated':'sample',evidence:value===null?[]:['fixture:three-observed-pages'],note:'synthetic, not a site rating',values:Object.fromEntries(DIMENSIONS.map(d=>[d,value])) as RatingProfile['values'],...extra};}
function book(profiles:Record<string,RatingProfile>={}):RatingBook {return validateRatings({...structuredClone(baseline),profiles},new Set(Object.keys(profiles)));}
const intent:Intent={subject:'Hades',mediaTypes:['game'],task:'resource',resourceKind:'unspecified',constraints:{season:null,year:null,platform:null,language:null,siteScope:'any',siteIds:[],excludedSiteIds:[],excludedDeliveries:[]},needsClarification:false,claims:[]};
const source=(id:string,priority:number,role='resource_candidates')=>({id,priority,role,enabled:true,access:'searchable',mediaTypes:['game'],tasks:['resource'],resourceKinds:['full_work'],deliveries:['page']});
const hit=(id:string,sourceId:string,title:string,taskIndex=0,sourcePosition=0)=>({id,title,sourceId,url:'https://example.org/'+id,level:'search_snippet',fields:{},delivery:'page',taskIndex,sourcePosition,observations:[{id,sourceId,level:'search_snippet'}]});
test('unrated and missing dimensions stay neutral; a single high mark is not promoted to 100',()=>{
 assert.equal(sourceQuality('unknown',book(),onDay).score,50);
 const p=profile(null,{reviewedOn:onDay,reviewer:'fixture',basis:'sample',evidence:['fixture:page'],values:{...profile(null).values,cleanliness:2}});
 const q=sourceQuality('partial',book({partial:p}),onDay);
 assert.equal(q.score,60);assert.equal(q.coverage,0.2);assert.equal(q.status,'partial');
 assert.equal(sourceQuality('best',book({best:profile(2)}),onDay).score,100);
 assert.equal(sourceQuality('poor',book({poor:profile(0)}),onDay).score,0);
});
test('expired and future ratings return to neutral without discarding the original measurement',()=>{
 const ratings=book({old:profile(2,{reviewedOn:'2026-10-31'}),future:profile(0,{reviewedOn:'2026-12-01'})});
 const old=sourceQuality('old',ratings,onDay);assert.equal(old.status,'stale');assert.equal(old.score,50);assert.equal(old.measuredScore,100);
 assert.equal(sourceQuality('future',ratings,onDay).status,'future');assert.equal(sourceQuality('future',ratings,onDay).score,50);
 assert.throws(()=>sourceQuality('old',ratings,'2026-02-30'));
});
test('rating validation rejects legacy scales, unsupported sources and evidence-free values',()=>{
 for(const value of [-1,3,0.5])assert.throws(()=>book({bad:profile(value)}));
 assert.throws(()=>book({bad:profile(2,{evidence:[]})}));
 assert.throws(()=>book({bad:profile(2,{reviewedOn:'2026-02-30'})}));
 assert.throws(()=>validateRatings({...structuredClone(baseline),profiles:{unknown:profile(2)}},new Set()));
 const invalid=structuredClone(baseline);invalid.dimensions.cleanliness.weight=0.8;assert.throws(()=>validateRatings(invalid,new Set(Object.keys(invalid.profiles))));
 assert.throws(()=>book({bad:profile(null,{reviewedOn:onDay})}));
});
test('eligible specialist sources use quality before priority, while prefer, only and exclusions remain binding',()=>{
 const sources=[source('first',10),source('second',20),source('web',100,'web_discovery')];
 const ratings=book({first:profile(0),second:profile(2),web:profile(2)});
 assert.deepEqual(selectSources(intent,sources,6,ratings,onDay).map(s=>s.id),['second','first','web']);
 const prefer={...intent,constraints:{...intent.constraints,siteScope:'prefer',siteIds:['first']}};
 assert.equal(selectSources(prefer,sources,6,ratings,onDay)[0].id,'first');
 assert.deepEqual(selectSources({...intent,constraints:{...intent.constraints,siteScope:'only',siteIds:['first']}},sources,6,ratings,onDay).map(s=>s.id),['first']);
 assert.deepEqual(selectSources({...intent,constraints:{...intent.constraints,excludedSiteIds:['second']}},sources,6,ratings,onDay).map(s=>s.id),['first','web']);
 assert.equal(selectSources({...intent,task:'official'},sources,6,ratings,onDay).length,0);
});
test('candidate relevance tiers precede source quality and no variant is filtered',()=>{
 const sources=[source('good',10),source('poor',20)];const ratings=book({good:profile(2),poor:profile(0)});
 const ranked=rankCandidates([hit('unrelated','good','Something else'),hit('soundtrack','good','Hades Soundtrack'),hit('sequel','poor','Hades II'),hit('exact','poor','Hades')],intent,sources,['unrelated'],ratings,onDay);
 assert.deepEqual(ranked.map(h=>h.id),['exact','soundtrack','sequel','unrelated']);assert.equal(ranked.length,4);assert.equal(ranked[0].ranking.titleMatch,'exact');
});
test('model relevance breaks title ties without deleting other cards; merged observations preserve nominations',()=>{
 const sources=[source('source',10)],a=hit('a','source','Hades II'),b=hit('b','source','Hades OST');
 b.observations.push({id:'original-review-id',sourceId:'source',level:'search_snippet'});
 const ranked=rankCandidates([a,b],intent,sources,['original-review-id'],book(),onDay);
 assert.deepEqual(ranked.map(h=>h.id),['b','a']);assert.equal(ranked[0].ranking.modelRelevant,true);
});
test('supplemental arrival cannot outrank the initial task; source positions and URL stabilize ties',()=>{
 const sources=[source('same',10)];
 const ranked=rankCandidates([hit('later','same','Hades OST',1,0),hit('initial-second','same','Hades OST',0,1),hit('initial-first','same','Hades II',0,0)],intent,sources,[],book(),onDay);
 assert.deepEqual(ranked.map(h=>h.id),['initial-first','initial-second','later']);
});

test('explicit source preference orders equally relevant candidates before quality',()=>{
 const sources=[source('preferred',20),source('other',10)],ratings=book({preferred:profile(0),other:profile(2)});
 const scoped={...intent,constraints:{...intent.constraints,siteScope:'prefer',siteIds:['preferred']}};
 const ranked=rankCandidates([hit('a','other','Hades II'),hit('b','preferred','Hades OST')],scoped,sources,[],ratings,onDay);
 assert.deepEqual(ranked.map(h=>h.id),['b','a']);assert.equal(ranked[0].ranking.sourcePreferred,true);
});
