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

test('read gateway is owner-only, separately display-gated and never mixes live data',async()=>{
 const {createGoldHistoryGateway}=await import('../lib/gold-history-gateway.mjs');
 let allowed=false,owner='owner',reads=0;
 const now=Date.parse('2026-01-01T06:00:00Z'),time=now-60000;
 const bar={time,closeTime:time+59999,provider:'histdata',symbol:'XAUUSD',series:identity.series,priceBasis:'bid',resolution:'1',open:2000,high:2002,low:1999,close:2001,volume:null,observedMinutes:1,expectedMinutes:1,complete:true};
 let rows=[bar];
 const gateway=createGoldHistoryGateway({clock:()=>now,verifyOwner:async token=>token==='test-owner'?owner:null,displayApproved:()=>allowed,archive:{readBefore(){reads++;return rows;}}});
 const request={credential:'test-owner',query:{symbol:'XAUUSD',resolution:'1',limit:1}};
 assert.equal((await gateway({query:request.query})).status,401);
 assert.equal((await gateway({...request,credential:'other'})).status,403);
 assert.equal((await gateway(request)).status,403);assert.equal(reads,0);
 allowed=true;assert.equal((await gateway({...request,query:{...request.query,limit:1001}})).status,400);assert.equal(reads,0);
 const r=await gateway(request);assert.equal(r.status,200);assert.equal(r.body.live,false);assert.equal(r.body.nextBefore,time);assert.equal(r.body.priceBasis,'bid');assert.equal(r.headers['Cache-Control'],'private, no-store');
 rows=[{...bar,provider:'biquote'}];assert.equal((await gateway(request)).status,503);
 rows=[];assert.equal((await gateway(request)).body.nextBefore,null);
 owner=null;assert.equal((await gateway(request)).status,403);
});

test('private history service refuses missing display approval and validates HTTP boundary',async()=>{
 const {createPrivateGoldServer,validateDisplayApproval}=await import('../scripts/gold-history-service.mjs');
 assert.throws(()=>validateDisplayApproval({version:1,...identity,storageApproved:true,rightsEvidence:'Fixture only storage permission'}),/display approval/);
 let calls=0;
 const server=createPrivateGoldServer({read:async({credential,query})=>{calls++;return {status:credential==='Bearer fixture'&&query.symbol==='XAUUSD'?200:403,body:{ok:true}};}});
 try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const base='http://127.0.0.1:'+server.address().port,headers={Authorization:'Bearer fixture','Content-Type':'application/json'};
  const post=(path,body,extra={})=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(body),...extra});
  assert.equal((await fetch(base+'/gold-history')).status,405);
  assert.equal((await post('/unknown',{})).status,404);
  assert.equal((await post('/gold-history',{}, {headers:{'Content-Type':'application/json'}})).status,401);
  assert.equal((await post('/gold-history',{}, {headers:{...headers,Origin:'https://example.com'}})).status,403);
  assert.equal((await post('/gold-history',{symbol:'X'.repeat(3000)})).status,413);
  assert.equal(calls,0);
  const response=await post('/gold-history',{symbol:'XAUUSD'});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');assert.equal(calls,1);
 }finally{await new Promise(r=>server.close(r));}
});
test('read-only archive can reopen imported data without allowing writes',()=>{
 const folder=mkdtempSync(join(tmpdir(),'psp-gold-read-')),path=join(folder,'archive.sqlite'),opts={path,identity,authorize:()=>true,clock};let db;
 try{db=openGoldHistory(opts);db.ingest([row('20260101 000000')]);db.close();db=openGoldHistory({...opts,readOnly:true});assert.equal(db.coverage().count,1);assert.throws(()=>db.ingest([row('20260101 000100')]),/read-only/);}finally{db?.close();rmSync(folder,{recursive:true,force:true});}
});

test('Gold API proxy is disabled by default and rejects corrupt or mixed price history',async()=>{
 const {createGoldHistoryProxy}=await import('../lib/gold-history-proxy.cjs');
 const now=Date.parse('2026-01-01T06:00:00Z'),time=now-60000;
 const env={},req={credential:'Bearer fixture',query:{symbol:'XAUUSD',resolution:'1',limit:1}};
 const bar={time,open:2000,high:2002,low:1999,close:2001,volume:null,observedMinutes:1,expectedMinutes:1,complete:true};
 const page={symbol:'XAUUSD',provider:'histdata',priceBasis:'bid',resolution:'1',mode:'historical-only',live:false,continuityGuaranteed:false,bars:[bar],nextBefore:time};
 let count=0,body=page;
 const proxy=createGoldHistoryProxy({env,clock:()=>now,fetcher:async(url,opts)=>{count++;assert.equal(url,'https://history.pipsepaisa.com/gold-history');assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,req.credential);return new Response(JSON.stringify(body),{status:200});}});
 assert.equal((await proxy(req)).status,503);assert.equal(count,0);
 Object.assign(env,{PSP_GOLD_HISTORY_ENABLED:'true',PSP_GOLD_HISTORY_ORIGIN:'https://untrusted.example',PSP_GOLD_HISTORY_DISPLAY_APPROVED:'true'});
 assert.equal((await proxy(req)).status,503);assert.equal(count,0);
 env.PSP_GOLD_HISTORY_ORIGIN='https://history.pipsepaisa.com';
 assert.equal((await proxy({...req,query:{...req.query,limit:1001}})).status,400);assert.equal(count,0);
 assert.deepEqual((await proxy(req)).body,page);
 body={...page,provider:'biquote'};assert.equal((await proxy(req)).status,503);
 body={...page,bars:[{...bar,high:1990}]};assert.equal((await proxy(req)).status,503);
 body={...page,nextBefore:now};assert.equal((await proxy(req)).status,503);
 body={...page,bars:[],nextBefore:null};assert.equal((await proxy(req)).status,200);
});


test('multi-file import preflights private inputs, resumes idempotently and stops on conflict',async()=>{
 const {writeFileSync,chmodSync,linkSync}=await import('node:fs');
 const {validateGoldInputFiles,importGoldFiles}=await import('../scripts/import-gold-history.mjs');
 const folder=mkdtempSync(join(tmpdir(),'psp-gold-batch-')),opts={path:join(folder,'archive.sqlite'),identity,authorize:()=>true,clock};let db;
 const a=join(folder,'a.csv'),b=join(folder,'b.csv'),bad=join(folder,'conflict.csv'),alias=join(folder,'alias.csv');
 try{
  writeFileSync(a,[row('20260101 000000'),row('20260101 000100')].join('\n'),{mode:0o600});
  writeFileSync(b,[row('20260101 000100'),row('20260101 000200')].join('\n'),{mode:0o600});
  writeFileSync(bad,row('20260101 000100',2000,2010,1999,2001),{mode:0o600});linkSync(a,alias);
  assert.throws(()=>validateGoldInputFiles([a,alias]),/Duplicate/);
  chmodSync(b,0o644);assert.throws(()=>validateGoldInputFiles([a,b]),/Owner-only/);chmodSync(b,0o600);
  db=openGoldHistory(opts);const reports=[];
  let r=await importGoldFiles({files:[a,b],archive:db,clock,onFile:x=>reports.push(x)});
  assert.equal(r.files,2);assert.equal(r.inserted,3);assert.equal(r.duplicates,1);assert.equal(r.coverage.count,3);assert.equal(reports.length,2);
  r=await importGoldFiles({files:[a,b],archive:db,clock});assert.equal(r.inserted,0);assert.equal(r.duplicates,4);
  await assert.rejects(importGoldFiles({files:[bad],archive:db,clock}),/rolled back/);assert.equal(db.coverage().count,3);
  const ac=new AbortController();ac.abort();await assert.rejects(importGoldFiles({files:[a],archive:db,clock,signal:ac.signal}),/cancelled/);
 }finally{db?.close();rmSync(folder,{recursive:true,force:true});}
});


test('100000 fixture minutes survive bulk import, restart and all 100 exclusive gateway pages',async()=>{
 const {writeFileSync}=await import('node:fs');
 const {importGoldFiles}=await import('../scripts/import-gold-history.mjs');
 const {createGoldHistoryGateway}=await import('../lib/gold-history-gateway.mjs');
 const folder=mkdtempSync(join(tmpdir(),'psp-gold-100k-fixture-')),path=join(folder,'archive.sqlite'),opts={path,identity,authorize:()=>true,clock};
 let db;const base=Date.UTC(2025,0,1),files=[];
 // Synthetic capacity fixture only: deliberately not a real market calendar or production feed.
 const started=performance.now();
 try{
  for(let part=0;part<10;part++){
   const file=join(folder,'fixture-'+part+'.csv');const lines=Array.from({length:10000},(_,i)=>{
    const t=new Date(base+(part*10000+i)*60000).toISOString();
    return row(t.slice(0,10).replaceAll('-','')+' '+t.slice(11,19).replaceAll(':',''));
   });writeFileSync(file,lines.join('\n'),{mode:0o600});files.push(file);
  }
  db=openGoldHistory(opts);
  const result=await importGoldFiles({files,archive:db,clock});
  assert.equal(result.inserted,100000);assert.equal(result.duplicates,0);assert.equal(result.coverage.count,100000);
  const repeat=await importGoldFiles({files,archive:db,clock});
  assert.equal(repeat.inserted,0);assert.equal(repeat.duplicates,100000);
  db.close();db=openGoldHistory({...opts,readOnly:true});
  const gateway=createGoldHistoryGateway({clock,verifyOwner:async token=>token==='fixture'?'owner':null,displayApproved:()=>true,archive:db});
  let before,seen=0,previous=Infinity;
  for(let i=0;i<100;i++){
   const page=await gateway({credential:'fixture',query:{symbol:'XAUUSD',resolution:'1',limit:1000,...(before==null?{}:{before})}});
   assert.equal(page.status,200);assert.equal(page.body.live,false);assert.equal(page.body.bars.length,1000);
   const bars=page.body.bars;assert.ok(bars.at(-1).time<previous);assert.ok(bars.every((b,j)=>j===0||b.time===bars[j-1].time+60000));
   assert.equal(page.body.nextBefore,bars[0].time);before=page.body.nextBefore;previous=before;seen+=bars.length;
  }
  assert.equal(seen,100000);assert.equal(before,result.coverage.first);
  const end=await gateway({credential:'fixture',query:{symbol:'XAUUSD',resolution:'1',limit:1000,before}});
  assert.equal(end.status,200);assert.equal(end.body.bars.length,0);assert.equal(end.body.nextBefore,null);
  console.log('GOLD_100K_SYNTHETIC_ACCEPTANCE '+JSON.stringify({imported:result.inserted,duplicatesOnRetry:repeat.duplicates,paged:seen,elapsedMs:Math.round(performance.now()-started),productionRows:0}));
 }finally{db?.close();rmSync(folder,{recursive:true,force:true});}
});
