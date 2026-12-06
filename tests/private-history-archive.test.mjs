import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPrivateArchive, refreshPrivateArchive, readCompatibleArchivePage } from '../lib/private-history-archive.mjs';
const identity={provider:'biquote',symbol:'XAUUSD',interval:'1m',series:'fixture-approved',upstreamSource:'fixture'};
const clock=()=>Date.parse('2026-01-05T00:00:00Z');
const policy=k=>k.series==='fixture-approved';
const bar=(minute,close=2010)=>({openTime:new Date(Date.UTC(2026,0,1,0,minute)).toISOString(),open:2000,high:2020,low:1990,close,volume:0,tickVolume:10,isOpen:false,source:'fixture'});
const payload=bars=>({symbol:'XAUUSD',interval:'1m',bars});
test('private archive persists closed bars, deduplicates, corrects, pages and never fills gaps',()=>{const dir=mkdtempSync(join(tmpdir(),'psp-archive-'));let a;try{const path=join(dir,'private.sqlite');a=openPrivateArchive({path,authorize:policy,clock});assert.throws(()=>a.ingest({...identity,series:'unapproved'},payload([bar(0)])),/rights/);assert.equal(a.ingest(identity,payload([bar(0),bar(2),{...bar(3),isOpen:true}])).inserted,2);assert.equal(a.coverage(identity).count,2);assert.equal(a.ingest(identity,payload([bar(0)])).unchanged,1);assert.equal(a.ingest(identity,payload([bar(0,2012)])).revised,1);assert.throws(()=>a.ingest(identity,payload([bar(4),{...bar(0),source:'other'}])),/source changed/);assert.equal(a.coverage(identity).count,2);assert.throws(()=>a.ingest(identity,payload([{...bar(1),high:1}])),/OHLC/);assert.throws(()=>a.ingest(identity,{...payload([bar(1)]),symbol:'EURUSD'}),/identity/);const page=a.readBefore(identity,{before:Date.parse(bar(2).openTime),limit:10});assert.equal(page.length,1);assert.equal(page[0].close,2012);a.close();a=openPrivateArchive({path,authorize:policy,clock});assert.deepEqual(a.readBefore(identity).map(x=>x.openTime),[Date.parse(bar(0).openTime),Date.parse(bar(2).openTime)]);assert.equal(a.coverage(identity).continuityGuaranteed,false);}finally{a?.close();rmSync(dir,{recursive:true,force:true});}});
test('private collector is opt-in, bounded and cannot write an invalid response',async()=>{const a=openPrivateArchive({path:':memory:',authorize:policy,clock});let requests=0;const fetcher=async(url,opts)=>{requests++;assert.equal(new URL(url).searchParams.get('limit'),'1000');assert.equal(opts.credentials,'omit');return {ok:true,json:async()=>payload([bar(0)])};};try{await assert.rejects(refreshPrivateArchive({archive:a,identity,authorize:()=>false,fetcher}),/rights/);assert.equal(requests,0);const result=await refreshPrivateArchive({archive:a,identity,authorize:policy,fetcher});assert.equal(result.inserted,1);assert.equal(requests,1);await assert.rejects(refreshPrivateArchive({archive:a,identity,authorize:policy,fetcher:async()=>({ok:false,status:429})}),/429/);assert.equal(a.coverage(identity).count,1);}finally{a.close();}});

test('series source cannot change across new timestamps or through a reconfigured identity',()=>{const a=openPrivateArchive({path:':memory:',authorize:()=>true,clock});try{a.ingest(identity,payload([bar(0)]));assert.throws(()=>a.ingest(identity,payload([{...bar(1),source:'other'}])),/source changed/);assert.throws(()=>a.ingest({...identity,upstreamSource:'other'},payload([{...bar(1),source:'other'}])),/source mismatch/);assert.throws(()=>a.readBefore({...identity,upstreamSource:'other'}),/source mismatch/);assert.equal(a.coverage(identity).count,1);}finally{a.close();}});
test('chart archive read adapter validates live source, chronological boundary and volume provenance',()=>{const a=openPrivateArchive({path:':memory:',authorize:policy,clock});try{a.ingest(identity,payload([bar(0),bar(2)]));const before=Date.parse(bar(3).openTime),anchor={provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',symbol:'XAUUSD',resolution:'1',priceBasis:'provider-ohlc',source:'fixture',openTime:before};const rows=readCompatibleArchivePage({archive:a,identity,anchor,before});assert.equal(rows.length,2);assert.equal(rows[1].openTime-rows[0].openTime,120000);assert.equal(rows[0].volume,10);assert.equal(rows[0].timeframe,'M1');assert.equal(rows[0].volumeType,'tick');assert.equal(rows[0].actualVolume,null);assert.equal(rows[0].sourceProvenance,'private-provider-archive');for(const changes of [{source:'other'},{source:null},{instrument:'OTHER'},{resolution:'5'},{priceBasis:'midpoint-derived'},{partial:true}])assert.throws(()=>readCompatibleArchivePage({archive:a,identity,anchor:{...anchor,...changes},before}),/incompatible/);assert.throws(()=>readCompatibleArchivePage({archive:{readBefore:()=>[...a.readBefore(identity)].reverse()},identity,anchor,before}),/archive row/);}finally{a.close();}});

test('archive retention and exclusive pages preserve exact newest 12000 bars across restart',()=>{
 const dir=mkdtempSync(join(tmpdir(),'psp-retention-'));let a;
 try{
  const path=join(dir,'private.sqlite'),settings={path,authorize:policy,clock:()=>Date.parse('2026-02-01T00:00:00Z')};
  a=openPrivateArchive(settings);
  for(let i=0;i<13000;i+=1000)a.ingest(identity,payload(Array.from({length:1000},(_,j)=>bar(i+j))));
  const c=a.coverage(identity);
  assert.equal(c.count,12000);assert.equal(c.earliest,Date.parse(bar(1000).openTime));assert.equal(c.latest,Date.parse(bar(12999).openTime));
  assert.equal(a.ingest(identity,payload([bar(0)])).retained,12000);
  a.close();a=openPrivateArchive(settings);
  let before=Number.MAX_SAFE_INTEGER,seen=[];
  for(let i=0;i<12;i++){const page=a.readBefore(identity,{before,limit:1000});assert.equal(page.length,1000);before=page[0].openTime;seen.unshift(...page.map(r=>r.openTime));}
  assert.deepEqual(seen,Array.from({length:12000},(_,i)=>Date.parse(bar(i+1000).openTime)));
  assert.deepEqual(a.readBefore(identity,{before}),[]);
  assert.throws(()=>a.readBefore(identity,{limit:1001}),/Invalid archive page/);
 }finally{a?.close();rmSync(dir,{recursive:true,force:true});}
});
test('archive rejects conflicting batches and rolls back when authorization changes before writing',()=>{
 let permit=true,checks=0,revoke=false;
 const a=openPrivateArchive({path:':memory:',clock,authorize:()=>permit&&(!revoke||++checks===1)});
 try{
  a.ingest(identity,payload([bar(0)]));
  assert.throws(()=>a.ingest(identity,payload([bar(1),bar(1,2012)])),/Conflicting duplicate/);
  assert.equal(a.coverage(identity).count,1);
  revoke=true;assert.throws(()=>a.ingest(identity,payload([bar(2)])),/rights/);
  revoke=false;assert.equal(a.coverage(identity).count,1);
  permit=false;assert.throws(()=>a.readBefore(identity),/rights/);
  permit=true;assert.equal(a.ingest(identity,payload([bar(3)])).inserted,1);
  assert.deepEqual(a.readBefore(identity).map(r=>r.openTime),[Date.parse(bar(0).openTime),Date.parse(bar(3).openTime)]);
 }finally{a.close();}
});

test('archive rejects calendar rollover and invalid clocks instead of normalizing timestamps',()=>{
 const a=openPrivateArchive({path:':memory:',authorize:policy,clock});
 try{
  for(const openTime of ['2025-02-30T00:00:00Z','2026-01-01T24:00:00Z'])assert.throws(()=>a.ingest(identity,payload([{...bar(0),openTime}])),/Invalid or unclosed/);
  for(const openTime of ['2026-01-01T00:00:00Z','2026-01-01T00:01:00.0Z','2026-01-01T00:02:00.00Z'])assert.equal(a.ingest(identity,payload([{...bar(0),openTime}])).inserted,1);
  assert.equal(a.coverage(identity).count,3);
 }finally{a.close();}
 const invalid=openPrivateArchive({path:':memory:',authorize:policy,clock:()=>NaN});
 try{assert.throws(()=>invalid.ingest(identity,payload([bar(0)])),/Invalid or unclosed/);}finally{invalid.close();}
});
test('refresh rechecks permission after provider response before any ingestion',async()=>{
 let permitted=true,writes=0;
 const archive={ingest(){writes++;}};
 await assert.rejects(refreshPrivateArchive({archive,identity,authorize:()=>permitted,fetcher:async()=>({ok:true,json:async()=>{permitted=false;return payload([bar(0)]);}})}),/rights/);
 assert.equal(writes,0);
});
