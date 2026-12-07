import test from 'node:test';
import assert from 'node:assert/strict';
import {planSymbolBackfills,EXISTING_ARCHIVE_SYMBOLS} from '../lib/history-central-symbol-plan.mjs';
import {enrollSymbolBackfills} from '../lib/history-central-enrollment-postgres.mjs';
const from=Date.UTC(2000,0,1),to=Date.UTC(2026,0,1),first=Date.UTC(2003,0,1);
const series=EXISTING_ARCHIVE_SYMBOLS.map((instrument,i)=>({id:i+1,instrument,timeframe:'M1',rights_state:'approved',rights_evidence_ref:'fixture-only',origin:'native',source_timezone:'UTC',collection_provider:'fixture',upstream_source:'fixture',source_symbol:instrument,price_basis:'bid',calendar_id:'fixture'}));
const approvals=series.map(s=>({seriesId:s.id,rightsEvidence:'fixture-only',availabilityEvidence:'fixture-range',revision:'fixture',firstAvailable:first,lastAvailableEnd:to,batchUnit:'full'}));
const args={symbols:[...EXISTING_ARCHIVE_SYMBOLS,'GBPUSD'],series,approvals,from,to,clock:()=>to};
test('all nine existing symbols plan, additional unsupported symbol remains explicit',()=>{const p=planSymbolBackfills(args);assert.equal(p.jobs.length,9);assert.equal(p.jobs[0].symbol,'XAUUSD');assert.ok(p.jobs.every(j=>j.start===first&&j.end===to&&j.enabled===false));assert.equal(p.coverage.find(c=>c.symbol==='GBPUSD').state,'no-approved-range');});
test('unapproved rights, absent evidence and unsupported timeframe fail closed',()=>{const p=planSymbolBackfills({...args,series:[{...series[0],rights_state:'revoked'},{...series[1],timeframe:'W1'},...series.slice(2)]});assert.equal(p.jobs.length,7);assert.throws(()=>planSymbolBackfills({...args,approvals:[{...approvals[0],availabilityEvidence:''}]}));});
test('enrollment uses exact reviewed range and cannot enable jobs',async()=>{const plan=planSymbolBackfills(args);let n=0;const query=async(sql,params)=>{assert.match(sql,/enroll_backfill/);assert.equal(params[5],'fixture-only');n++;return {rows:[{result:{id:String(n),enabled:false}}]};};assert.equal((await enrollSymbolBackfills({query,plan})).length,9);await assert.rejects(enrollSymbolBackfills({query,plan:{jobs:[{...plan.jobs[0],enabled:true}]}}));assert.equal(n,9);});
test('year batches run recent first and stop at verified availability',()=>{
 const a={...approvals[0],firstAvailable:Date.UTC(2022,4,5),lastAvailableEnd:Date.UTC(2025,2,2),batchUnit:'year'};
 const p=planSymbolBackfills({...args,symbols:['XAUUSD','XAGUSD'],series:[series[0]],approvals:[a]});
 assert.deepEqual(p.jobs.map(j=>[j.start,j.end]),[
  [Date.UTC(2025,0,1),Date.UTC(2025,2,2)],
  [Date.UTC(2024,0,1),Date.UTC(2025,0,1)],
  [Date.UTC(2023,0,1),Date.UTC(2024,0,1)],
  [Date.UTC(2022,4,5),Date.UTC(2023,0,1)]
 ]);
 assert.equal(p.coverage.find(c=>c.symbol==='XAGUSD').state,'no-approved-range');
 assert.ok(p.jobs.every(j=>j.enabled===false&&j.batchUnit==='year'));
});
test('month, week and day windows are UTC aligned, disjoint and newest first',()=>{
 const begin=Date.UTC(2024,11,29),finish=Date.UTC(2025,0,3);
 for(const unit of ['month','week','day']){
  const p=planSymbolBackfills({...args,symbols:['XAUUSD'],series:[series[0]],approvals:[{...approvals[0],firstAvailable:begin,lastAvailableEnd:finish,batchUnit:unit}]});
  assert.equal(p.jobs[0].end,finish);assert.equal(p.jobs.at(-1).start,begin);
  for(let i=1;i<p.jobs.length;i++)assert.equal(p.jobs[i].end,p.jobs[i-1].start);
  assert.ok(p.jobs.every(j=>j.start<j.end));
 }
});
test('priority 02 order and native M1 before D1 are explicit',()=>{
 const extra=[{...series[0],id:50,instrument:'XAGUSD',timeframe:'D1'},{...series[0],id:51,instrument:'XAGUSD',timeframe:'M1'},{...series[0],id:52,instrument:'GBPUSD'}];
 const a=extra.map(s=>({...approvals[0],seriesId:s.id,firstAvailable:Date.UTC(2025,0,1),batchUnit:'full'}));
 const p=planSymbolBackfills({...args,symbols:['GBPUSD','XAGUSD','XAUUSD'],series:[series[0],...extra],approvals:[approvals[0],...a]});
 assert.deepEqual(p.jobs.map(j=>[j.symbol,j.timeframe]),[['XAUUSD','M1'],['XAGUSD','M1'],['XAGUSD','D1'],['GBPUSD','M1']]);
});
test('2000-01-01 opening is eligible, but earlier history and invalid batch units are rejected',()=>{
 const earliest=Date.UTC(2000,0,1),end=earliest+60000;
 const p=planSymbolBackfills({...args,symbols:['XAUUSD'],series:[series[0]],approvals:[{...approvals[0],firstAvailable:earliest,lastAvailableEnd:end,batchUnit:'day'}],to:end,clock:()=>end});
 assert.deepEqual([p.jobs[0].start,p.jobs[0].end],[earliest,end]);
 assert.throws(()=>planSymbolBackfills({...args,approvals:[{...approvals[0],batchUnit:'hour'}]}),/Invalid reviewed/);
});
