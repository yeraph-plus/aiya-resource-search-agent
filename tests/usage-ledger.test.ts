import test from 'node:test';
import assert from 'node:assert/strict';
import { sumLocalUsage } from '../src/usage-ledger.ts';
const base={recordedAt:'2026-11-30T08:00:00.000Z',provider:'cloudflare',model:'fixture'};
test('local daily ledger sums actual usage and unknown-call reservations without double counting batch priors',()=>{
 const r=sumLocalUsage([{...base,calls:[{usage:{neurons:20}},{usage:null,neuronReserveUpperBound:850}]},{...base,kind:'live_model_batch',priorRecordedNeurons:870,additionalNeurons:100,calls:[{usage:{neurons:100}}]},{...base,recordedAt:'2026-11-29T23:00:00.000Z',calls:[{usage:{neurons:999}}]}],'2026-11-30','fixture');
 assert.deepEqual(r,{used:970,conservativeCalls:1,unboundedCalls:0});
});
test('a timeout or successful response without usage/bound prevents silently treating it as free',()=>{
 const r=sumLocalUsage([{...base,results:[{calls:[{transportOk:false,httpStatus:null,usage:null},{transportOk:true,usage:null}]}]}],'2026-11-30','fixture');assert.equal(r.unboundedCalls,2);assert.equal(r.used,0);
});
