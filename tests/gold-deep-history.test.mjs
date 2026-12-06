import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseHistDataGoldMinute,openGoldHistory} from '../lib/gold-deep-history.mjs';
const identity={provider:'histdata',symbol:'XAUUSD',basis:'bid',series:'histdata-xauusd-bid-m1'};
const clock=()=>Date.parse('2026-12-01T00:00:00Z');
const row=(t,o=2000,h=2002,l=1999,c=2001)=>t+';'+[o,h,l,c,0].join(';');
test('HistData fixed EST maps to UTC in summer and winter; missing volume stays null',()=>{
 assert.equal(parseHistDataGoldMinute(row('20260701 235900'),clock()).time,Date.parse('2026-07-02T04:59:00Z'));
 assert.equal(parseHistDataGoldMinute(row('20260101 000000'),clock()).time,Date.parse('2026-01-01T05:00:00Z'));
 assert.equal(parseHistDataGoldMinute(row('20260101 000000'),clock()).volume,null);
 for(const x of [row('20260230 000000'),row('20261201 000000'),row('20260101 000100',2000,1990,1980,2001),row('20260101 000001'),row('20260101 000000').replace(/;0$/,';1')])assert.throws(()=>parseHistDataGoldMinute(x,clock()));
});
test('explicit rights required; deep archive survives reopen, pages exclusively and aggregates genuine bars only',()=>{
 const folder=mkdtempSync(join(tmpdir(),'psp-gold-')),path=join(folder,'archive.sqlite');let approved=true,db;
 const authorize=k=>approved&&k.series===identity.series;
 const opts={path,identity,authorize,clock};
 try{
  assert.throws(()=>openGoldHistory({...opts,authorize:()=>false}),/rights/);
  db=openGoldHistory(opts);
  const rows=[row('20260101 000000',2000,2003,1999,2002),row('20260101 000100',2002,2005,2001,2004),row('20260101 000400',2004,2006,2003,2005),row('20260101 001000',2008,2010,2007,2009)];
  assert.deepEqual(db.ingest(rows),{inserted:4,duplicates:0});assert.deepEqual(db.ingest(rows),{inserted:0,duplicates:4});
  assert.throws(()=>db.ingest([row('20260101 001100'),row('20260101 000000',2000,2010,1999,2002)]),/rolled back/);
  assert.equal(db.coverage().count,4);db.close();db=openGoldHistory(opts);
  const before=Date.parse('2026-01-01T05:15:00Z');
  const page=db.readBefore({resolution:'1',before,limit:2});assert.equal(page.length,2);
  const older=db.readBefore({resolution:'1',before:page[0].time,limit:2});assert.equal(older.length,2);assert.ok(older.at(-1).time<page[0].time);
  const buckets=db.readBefore({resolution:'5',before,limit:100});assert.equal(buckets.length,2);
  assert.equal(buckets[0].open,2000);assert.equal(buckets[0].high,2006);assert.equal(buckets[0].low,1999);assert.equal(buckets[0].close,2005);assert.equal(buckets[0].observedMinutes,3);assert.equal(buckets[0].complete,false);assert.equal(buckets[0].volume,null);
  assert.equal(buckets[1].time,Date.parse('2026-01-01T05:10:00Z'));assert.equal(buckets[0].priceBasis,'bid');
  assert.throws(()=>db.readBefore({resolution:'5',before:before+1}),/page/);
  approved=false;assert.throws(()=>db.coverage(),/rights/);assert.throws(()=>db.ingest(rows),/rights/);
 }finally{db?.close();rmSync(folder,{recursive:true,force:true});}
});

test('offline importer requires explicit rights and keeps bounded batches',async()=>{
 const {validateGoldImportApproval,importGoldLines}=await import('../scripts/import-gold-history.mjs');
 assert.throws(()=>validateGoldImportApproval({version:1,...identity}),/approval/);
 assert.equal(validateGoldImportApproval({version:1,...identity,storageApproved:true,rightsEvidence:'Fixture only — not a real license'}).symbol,'XAUUSD');
 const line=row('20260101 000000'),sizes=[];
 const result=await importGoldLines({lines:Array(5001).fill(line),clock,archive:{ingest(lines){sizes.push(lines.length);return {inserted:0,duplicates:lines.length};},coverage:()=>({count:1})}});
 assert.deepEqual(sizes,[5000,1]);assert.equal(result.duplicates,5001);
 const ac=new AbortController();ac.abort();await assert.rejects(importGoldLines({lines:[line],archive:{},signal:ac.signal,clock}),/cancelled/);
});
