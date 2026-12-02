import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateIntent, parseJson } from '../src/contracts.ts';
import type { Intent, Hit, Source } from '../src/contracts.ts';
import { selectSources, assessHit, deduplicate, independentEvidence, resolveCitations, conclude, canonicalUrl } from '../src/core.ts';
import { Budget } from '../src/budget.ts';
import { semanticDifferences, OFFLINE_COVERAGE, DEFERRED } from '../src/evaluation.ts';
const sources: Source[] = JSON.parse(readFileSync(new URL('../eval/fixtures/sources.json', import.meta.url), 'utf8'));
function intent(): Intent { return {subject: '星港纪行', mediaTypes: [], forms: [], constraints: {season: null, year: null, platform: null, language: null, siteScope: 'any', siteIds: [], excludedSiteIds: []}, needsClarification: false, claims: []}; }
function hit(): Hit { return {id:'r1', title:'星港纪行', url:'https://example.org/work', sourceId:'anime-index', level:'search_snippet', fields:{mediaType:'anime', season:1}, forms:['magnet'], originId:'official-record-1'}; }
test('C01 structure rejects extra fields, wrong numeric types and duplicate enum labels', () => {
  assert.equal(validateIntent(intent()).subject, '星港纪行');
  assert.throws(() => validateIntent({...intent(), unexpected: true}), /unknown field/);
  const i = intent(); i.constraints.season = 1.2; assert.throws(() => validateIntent(i), /invalid type/);
  assert.throws(() => validateIntent({...intent(), mediaTypes:['anime','anime']}), /duplicate/);
  assert.throws(() => validateIntent({...intent(), forms:['download']}), /enum/);
  assert.throws(() => validateIntent({...intent(), forms:['subtitle','subtitle']}), /duplicate/);
});
test('C01b forms accept at most four labels', () => {
  assert.throws(() => validateIntent({...intent(), forms: ['info', 'official', 'full_work', 'subtitle', 'patch']}), /too many items/);
});
test('C08 evidence must reference an actual user turn and exact quote', () => {
  const i=intent(); i.constraints.season=2;
  assert.throws(() => validateIntent(i,[{role:'user',content:'第二季'}]), /missing user evidence/);
  i.claims=[{field:'constraints.season',userTurn:0,quote:'第二季'}];
  validateIntent(i,[{role:'assistant',content:'第一季'}, {role:'user',content:'第二季'}]);
  i.claims[0].userTurn=1; assert.throws(() => validateIntent(i,[{role:'user',content:'第二季'}]), /claim/);
  i.claims[0].userTurn=0; i.claims[0].quote='第三季'; assert.throws(() => validateIntent(i,[{role:'user',content:'第二季'}]), /claim/);
});
test('schema evidence is not semantic proof: gold comparison detects wrong season and retracted restrictions', () => {
  const i=intent(); i.constraints.season=3; i.claims=[{field:'constraints.season',userTurn:0,quote:'第二季'}];
  validateIntent(i,[{role:'user',content:'第二季'}]);
  assert.deepEqual(semanticDifferences(i, {'constraints.season':2}), ['constraints.season']);
  assert.deepEqual(semanticDifferences(i, {'constraints.season':null}), ['constraints.season']);
});
test('only/prefer source scope requires IDs and conflicting sources reject', () => {
  const i=intent(); i.constraints.siteScope='only'; assert.throws(() => validateIntent(i), /requires/);
  i.constraints.siteIds=['anime-index']; i.constraints.excludedSiteIds=['anime-index']; assert.throws(() => validateIntent(i), /contradictory/);
  i.constraints.siteScope='any'; assert.throws(() => validateIntent(i), /any scope/);
});
test('single outer JSON fence accepted; mixed prose and truncated objects reject', () => {
  assert.deepEqual(parseJson('```json\n{"x":1}\n```'),{x:1});
  assert.throws(() => parseJson('answer: {"x":1}')); assert.throws(() => parseJson('{'));
});
test('C02/C03 unknown media stays unknown and does not trigger a guessed game filter', () => {
  const i=intent(); i.subject='RJ123456'; const result=selectSources(i,sources,10);
  assert.deepEqual(i.mediaTypes,[]); assert.ok(result.some(s => s.id==='anime-index')); assert.ok(result.some(s => s.id==='game-index'));
});
test('C05 only hard filter excludes fallback and disabled/navigation sources', () => {
  const i=intent(); i.constraints.siteScope='only'; i.constraints.siteIds=['anime-index','retired','navigation-only'];
  assert.deepEqual(selectSources(i,sources).map(s => s.id),['anime-index']);
  i.constraints.siteIds=['nonexistent']; assert.deepEqual(selectSources(i,sources),[]);
});
test('C06 prefer priority still permits eligible fallback; excludes never re-enter', () => {
  const i=intent(); i.mediaTypes=['anime']; i.constraints.siteScope='prefer'; i.constraints.siteIds=['release-board'];
  assert.equal(selectSources(i,sources)[0].id,'release-board'); assert.ok(selectSources(i,sources).length>1);
  i.constraints.excludedSiteIds=['release-board']; assert.ok(selectSources(i,sources).every(s => s.id!=='release-board'));
});
test('C07 selected form tags narrow the field; sources without the form drop out', () => {
  const i=intent(); i.mediaTypes=['anime']; i.forms=['subtitle'];
  assert.deepEqual(selectSources(i,sources).map(s => s.id),['subtitle-index']);
  i.forms=['magnet']; assert.ok(selectSources(i,sources,10).every(s => s.id!=='disk-only'));
});
test('C12 no coverage never relaxes explicit media type', () => {
  const i=intent(); i.mediaTypes=['book']; assert.deepEqual(selectSources(i,sources),[]); assert.deepEqual(i.mediaTypes,['book']);
  assert.equal(conclude({noSources:true}).status,'unavailable');
});
test('C10/C11/C13 nonempty hits must match identity, media, season, platform and language', () => {
  const i=intent(); i.mediaTypes=['anime']; i.constraints.season=2; i.constraints.platform='Linux'; i.constraints.language='简体中文';
  const result=assessHit(i,hit()); assert.equal(result.match,'candidate'); assert.deepEqual(result.missing,['season','platform','language']);
  assert.ok(assessHit(i,{...hit(),title:'另一部作品'}).missing.includes('identity'));
  assert.ok(assessHit(i,{...hit(),fields:{mediaType:'game'}}).missing.includes('mediaType'));
});
test('C14/C15 confirmed aliases accepted, evidence level is preserved, invalid evidence rejected', () => {
  const i=intent(); const h={...hit(),title:'Star Port',aliases:['星港纪行'],level:'detail_page'};
  assert.equal(assessHit(i,h).match,'matched'); assert.equal(assessHit(i,h).level,'detail_page');
  assert.throws(() => assessHit(i,{...h,level:'model_memory'}), /evidence/);
});
test('C07 candidate assessment also enforces known forms and site scope', () => {
  const i=intent(); i.forms=['subtitle']; i.constraints.siteScope='only'; i.constraints.siteIds=['subtitle-index'];
  assert.deepEqual(assessHit(i,hit()).missing,['form','source']);
  // Unknown forms never penalize a hit; only a known disjoint set narrows it out.
  assert.deepEqual(assessHit(i,{...hit(),forms:[]}).missing,['source']);
});
test('C16 dedup preserves source observations, language/season/edition/year variants and independent origin assertions', () => {
  const h=hit(); const duplicate={...h,id:'r2',sourceId:'release-board',url:h.url+'#section'};
  const otherSeason={...h,id:'r3',fields:{...h.fields,season:2}};
  const grouped=deduplicate([h,duplicate,otherSeason]); assert.equal(grouped.length,2); assert.equal(grouped[0].observations?.length,2);
  assert.equal(h.observations,undefined); assert.equal(independentEvidence(grouped),1);
  assert.equal(independentEvidence([{...h,originId:undefined},{...h,url:'https://mirror.example.org/copy',originId:undefined}]),0);
  for (const [key,value] of Object.entries({year:2020,language:'en',edition:'remaster'})) assert.equal(deduplicate([h,{...h,id:'r4',fields:{...h.fields,[key]:value}}]).length,2);
  assert.equal(deduplicate([h,{...h,id:'r5',forms:['netdisk']}]).length,2);
});
test('C21 citation URLs resolve only from actual IDs and duplicate IDs reject', () => {
  assert.deepEqual(resolveCitations(['r1','r1'],[hit()]),[hit()]);
  assert.throws(() => resolveCitations(['invented'],[hit()]), /unknown/);
  assert.throws(() => resolveCitations(['r1'],[hit(),hit()]), /duplicate/);
  assert.throws(() => canonicalUrl('javascript:alert(1)')); assert.throws(() => canonicalUrl('https://user:pass@example.org/'));
});
test('C17/C18/C19 no-match status differs from unavailable, partial and clarification', () => {
  assert.equal(conclude().status,'not_found'); assert.equal(conclude({errors:2}).status,'unavailable');
  assert.equal(conclude({matches:1,errors:1}).status,'partial'); assert.equal(conclude({matches:1}).status,'complete');
  assert.equal(conclude({candidates:1}).status,'partial'); assert.equal(conclude({ambiguous:true}).status,'needs_clarification');
  assert.equal(conclude({completed:false}).status,'unavailable'); assert.equal(conclude({candidates:1,stopped:'quota_exhausted'}).status,'partial');
  assert.equal(conclude({matches:1,stopped:'cancelled'}).status,'partial'); assert.equal(conclude({stopped:'cancelled'}).execution,'cancelled');
});
test('C25 whole engine batch counted atomically and duplicate query cannot spend again', () => {
  const b=new Budget({search:3});
  try { b.reserveSearch(['a','b'],'作品'); assert.equal(b.used.search,2); assert.throws(() => b.reserveSearch(['c','d'],'作品'),/budget/); assert.equal(b.used.search,2); assert.throws(() => b.reserveSearch(['a'],' 作品 '),/duplicate/); b.reserveSearch(['c'],'作品'); assert.equal(b.used.search,3); } finally { b.close(); }
});
test('C25 model/detail/deadline limits and invalid counts reject', () => {
  let now=0; const b=new Budget({model:1,detail:1,totalMs:100},undefined,()=>now);
  try { b.reserve('model'); assert.throws(() => b.reserve('model'),/budget/); b.reserve('detail'); assert.throws(() => b.reserve('detail'),/budget/); assert.throws(() => b.reserve('search',0),/budget/); now=100; assert.throws(() => b.check(),/deadline/); } finally { b.close(); }
  assert.throws(() => new Budget({totalMs:0}),/invalid/);
});
test('C27 caller abort propagates to task signal', () => {
  const c=new AbortController(), b=new Budget({},c.signal); const signal=b.taskSignal(); c.abort(); assert.ok(signal.aborted); assert.throws(()=>b.check()); b.close();
});
test('evaluation inventory covers 28 IDs without relabeling component tests as acceptance', () => {
  const cases=JSON.parse(readFileSync(new URL('../eval/cases.json',import.meta.url),'utf8'));
  const list=Array.isArray(cases)?cases:cases.cases;
  assert.equal(list.length,28); assert.equal(new Set([...Object.keys(OFFLINE_COVERAGE),...Object.keys(DEFERRED)]).size,28);
  assert.ok(list.every((c:any)=>c.status==='not_run'));
});

test('media and form claims are required; empty target must request clarification', () => {
 const i=intent(); i.mediaTypes=['game']; assert.throws(()=>validateIntent(i,[{role:'user',content:'作品'}]),/evidence for mediaTypes/);
 i.mediaTypes=[]; i.forms=['subtitle']; assert.throws(()=>validateIntent(i,[{role:'user',content:'作品'}]),/evidence for forms/);
 i.forms=[]; i.subject=''; assert.throws(()=>validateIntent(i),/clarification/); i.needsClarification=true;validateIntent(i);
});

import { NeuronsAllowance, qwen27UpperBound } from '../src/allowance.ts';
test('local probe allowance reserves before a call, reconciles actual usage and rejects overspend',()=>{const a=new NeuronsAllowance(1000,100);a.reserve(500);assert.throws(()=>a.reserve(100));a.settle(120);assert.equal(a.used,220);assert.throws(()=>a.reserve(900));});
test('unknown usage or an exceeded estimate stops later calls conservatively',()=>{for(const usage of [null,600]){const a=new NeuronsAllowance(1000);a.reserve(500);a.settle(usage);assert.equal(a.uncertain,true);assert.throws(()=>a.reserve(1));}});
test('request upper bound includes multibyte input and the completion ceiling',()=>{assert.ok(qwen27UpperBound([{content:'动漫'.repeat(100)}])>qwen27UpperBound([{content:'a'.repeat(100)}]));assert.ok(qwen27UpperBound([])>523);});
